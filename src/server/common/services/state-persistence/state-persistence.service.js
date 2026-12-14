import {
  getCacheKey,
  buildSessionKey,
  getPhaseApplication,
  getReferenceNumber,
  setReferenceNumber
} from '~/src/server/common/helpers/state/get-cache-key-helper.js'
import { getGrantVersion } from '~/src/server/common/helpers/grant-version.js'
import { clearSavedStateFromApi } from '../../helpers/state/fetch-saved-state-helper.js'
import { getStateWithDefinition, resolveVersion } from '../../helpers/state/state-with-definition-context.js'
import { persistStateToApi } from '../../helpers/state/persist-state-helper.js'
import { ADDITIONAL_IDENTIFIER, CacheService } from '@defra/forms-engine-plugin/cache-service.js'
import { debug, LogCodes } from '../../helpers/logging/log.js'
import { mintLockToken } from '../../helpers/lock/lock-token.js'

/**
 * Service responsible for persisting form/session state to the backend API.
 * Can be used in place of a traditional Hapi cache in Forms Engine Plugin.
 */
export class StatePersistenceService extends CacheService {
  /**
   * @param {object} options
   * @param {Server} options.server - Hapi server (used for logging)
   */
  constructor({ server }) {
    super({ server })
    this.logger = server.logger
  }

  UNKNOWN_SESSION = 'unknown session'

  /**
   * Get form state from backend persistence.
   *
   * Reads the combined `{ definition, state, upgraded, ... }` envelope from the
   * per-request stash (priming it via the single-flight accessor if absent), so
   * the form-definition path and this read share a single backend call. The
   * backend resolves the active grant version, which is recorded on
   * `request.app.grantVersion` for downstream save/clear flows.
   *
   * Each call returns a deep copy of the stashed state. The forms engine merges
   * the submitted payload into the object it is given (`Hoek.merge` mutates its
   * target), so handing out the shared stashed object would leak unsaved answers
   * into every later read in the same request, e.g. a controller comparing the
   * new answer with the previously saved one would only ever see the new one.
   *
   * @param {AnyRequest} request
   * @returns {Promise<object>} resolved state or empty object
   */
  async getState(request) {
    const key = (() => {
      try {
        return this._Key(request)
      } catch (err) {
        debug(
          LogCodes.SYSTEM.SESSION_STATE_KEY_PARSE_FAILED,
          {
            errorMessage: /** @type {Error} */ (err).message,
            stack: /** @type {Error} */ (err).stack,
            requestPath: request.path
          },
          request
        )

        throw err // rethrow — controller will fail cleanly
      }
    })()
    try {
      const body = await getStateWithDefinition(request)
      const app = /** @type {{ grantVersion?: unknown }} */ (request.app)
      app.grantVersion = resolveVersion(body)
      const state = /** @type {Record<string, unknown> | undefined} */ (body?.state?.state)
      return state ? structuredClone(state) : {}
    } catch (err) {
      debug(
        LogCodes.SYSTEM.SESSION_STATE_FETCH_FAILED,
        {
          sessionKey: key,
          errorMessage: /** @type {Error} */ (err).message,
          requestPath: request.path
        },
        request
      )

      throw err
    }
  }

  /**
   * Persist form state to backend.
   *
   * The state MUST be saved under the same grant version the backend resolved
   * for the read (`getState` records it on `request.app.grantVersion`). After a
   * backend version migration (e.g. 1.0.0 → 1.0.1) the form definition's
   * authored `metadata.version` can lag behind the active version, so writing
   * under it would persist to the *old* version document and the migrated read
   * would return the answer blanked. Prefer the resolved active version.
   * Only a confirmed save refreshes the stash or scopes a new reference;
   * handled persistence failures leave the last saved snapshot intact.
   * A phase application's state is saved in its phase: the one the request is
   * scoped to, unless `phaseApplication` names the one a save creates.
   *
   * @param {AnyRequest} request
   * @param {FormSubmissionState} state
   * @param {{failOnError?: boolean, allowMultipleApplications?: boolean, createdAt?: string, phaseApplication?: PhaseApplication | null}} [options] - Require a successful backend save before continuing; `createdAt` is recorded if the save creates the document.
   * @returns {Promise<FormSubmissionState>} the supplied state, including after a handled persistence failure
   */
  async setState(request, state, { allowMultipleApplications, phaseApplication, ...options } = {}) {
    const key = this._Key(request)
    const grantVersion = await this._resolveActiveGrantVersion(request)
    const lockToken = this._buildLockToken(request, grantVersion)
    const savedPhaseApplication = phaseApplication ?? getPhaseApplication(request)
    const persisted = await persistStateToApi(state, key, {
      lockToken,
      grantVersion,
      ...options,
      ...(savedPhaseApplication && { phaseApplication: savedPhaseApplication })
    })
    if (persisted) {
      await this._refreshStashedState(request, state)
      await this._scopeToNewApplication(request, state, {
        allowMultipleApplications,
        phaseApplication: savedPhaseApplication
      })
    }

    return state
  }

  /**
   * A brand-new application of a multi-application grant: scopes the creating request to the reference the forms
   * engine just minted (in the phase it was saved in), so this very response's links and redirects carry it.
   *
   * @param {AnyRequest} request
   * @param {FormSubmissionState} state - The state just saved
   * @param {{ allowMultipleApplications?: boolean, phaseApplication: PhaseApplication | null }} options
   */
  async _scopeToNewApplication(request, state, { allowMultipleApplications, phaseApplication }) {
    const referenceNumber = /** @type {string | undefined} */ (state?.$$__referenceNumber)
    if (
      referenceNumber &&
      !getReferenceNumber(request) &&
      (allowMultipleApplications ?? (await this._allowsMultipleApplications(request)))
    ) {
      setReferenceNumber(request, String(referenceNumber), phaseApplication)
    }
  }

  /**
   * Keeps the per-request stash in step with what was just saved, so later
   * {@link getState} calls in the same request see the persisted answers.
   * Stores a detached JSON copy (the shape the backend would return) so the
   * caller's object, which the forms engine may keep mutating, is not shared.
   *
   * @param {AnyRequest} request
   * @param {FormSubmissionState} state
   * @returns {Promise<void>}
   */
  async _refreshStashedState(request, state) {
    const stash = /** @type {{ stateWithDefinition?: Promise<StateWithDefinitionEnvelope | null> }} */ (request.app)
      .stateWithDefinition
    const body = await stash?.catch(() => null)
    if (body?.state && state) {
      body.state.state = JSON.parse(JSON.stringify(state))
    }
  }

  /**
   * @param {AnyRequest} request
   * @returns {Promise<boolean>}
   */
  async _allowsMultipleApplications(request) {
    const model = /** @type {{ model?: { def?: { metadata?: { allowMultipleApplications?: boolean } } } }} */ (
      request.app
    ).model
    if (model?.def?.metadata?.allowMultipleApplications === true) {
      return true
    }
    return (await getStateWithDefinition(request))?.definition?.allowMultipleApplications === true
  }

  /**
   * Resolves the grant version state should be persisted under, matching the
   * version the backend resolved for the read:
   * 1. `request.app.grantVersion` recorded by {@link getState}
   * 2. otherwise re-resolved from the combined envelope
   * 3. otherwise the version stamped on the form model's metadata
   *
   * Throws when no version can be resolved: every definition is served by
   * grants-ui-backend with a version, so a missing version is a bug, not a
   * legacy grant.
   *
   * @param {AnyRequest} request
   * @returns {Promise<string | number>}
   */
  async _resolveActiveGrantVersion(request) {
    const fromContext = /** @type {{ grantVersion?: string | number }} */ (request.app).grantVersion
    if (fromContext) {
      return fromContext
    }

    const resolved = resolveVersion(await getStateWithDefinition(request))
    return resolved ?? getGrantVersion(request)
  }

  /**
   * Retrieves the confirmation state for a given request.
   * This typically tracks whether the user has confirmed submission or similar actions.
   * The state is persisted via the backend API rather than in-memory cache.
   *
   * @param {Request} request
   * @returns {Promise<{ confirmed?: true }>} Confirmation state
   */
  async getConfirmationState(request) {
    // NO-OP because you want to keep state even after submission
    const key = this._ConfirmationKey(request)
    this.logger?.debug(`getConfirmationState called for ${key || this.UNKNOWN_SESSION}, but no action taken.`)
    return {}
  }

  /**
   * Persists the confirmation state for a given request.
   * This allows tracking of actions such as submission confirmation across sessions.
   * The state is saved to the backend API rather than in-memory cache.
   *
   * @param {Request} request
   * @param {{ confirmed?: true }} _confirmationState
   */
  async setConfirmationState(request, _confirmationState) {
    // NO-OP because you want to keep state even after submission
    const key = this._ConfirmationKey(request)
    this.logger?.debug(`setConfirmationState called for ${key || this.UNKNOWN_SESSION}, but no action taken.`)
  }

  /**
   * Clear state in backend (no-op if you don’t want to clear on submission).
   * @param {AnyRequest} request
   * @param force
   */
  async clearState(request, force = false) {
    // NO-OP because you want to keep state even after submission
    const key = this._Key(request)
    this.logger?.debug(`clearState called for ${key || this.UNKNOWN_SESSION}, but no action taken.`)

    if (force) {
      // State is persisted under the backend-resolved active version (see
      // setState), which for config-broker grants is a semver (e.g. 1.0.1) that
      // can differ from the form definition's authored metadata version. Resolve
      // the same active version here so the DELETE targets the correct version
      // document and the lock token matches; otherwise the backend 404s, the
      // clear is silently treated as "no state found", and nothing is removed.
      const grantVersion = await this._resolveActiveGrantVersion(request)
      const lockToken = this._buildLockToken(request, grantVersion)
      await clearSavedStateFromApi(key, request, { lockToken, grantVersion, phaseCode: this._phaseCode(request) })
    }
  }

  /**
   * Deletes one application's document, scoped by its reference (unlike
   * {@link clearState}, which is keyed from the request), in the phase the
   * request is scoped to.
   *
   * @param {AnyRequest} request
   * @param {string} referenceNumber
   * @returns {Promise<void>}
   */
  async clearApplicationState(request, referenceNumber) {
    const { sbi, grantCode } = getCacheKey(request)
    const key = buildSessionKey({ sbi, grantCode, referenceNumber })
    const grantVersion = await this._resolveActiveGrantVersion(request)
    const lockToken = this._buildLockToken(request, grantVersion)
    await clearSavedStateFromApi(key, request, { lockToken, grantVersion, phaseCode: this._phaseCode(request) })
  }

  /**
   * The phase whose state the request addresses; undefined for the default phase.
   *
   * @param {AnyRequest} request
   * @returns {string | undefined}
   */
  _phaseCode(request) {
    return getPhaseApplication(request)?.phaseCode
  }

  /**
   * Generate a unique key for this request.
   * @param {AnyRequest} request
   * @returns string
   */
  _Key(request) {
    return buildSessionKey(getCacheKey(request))
  }

  /**
   * Generate a unique confirmation key for this request.
   * @param {AnyRequest} request
   * @returns string
   */
  _ConfirmationKey(request) {
    const key = this._Key(request)
    return `${key}${ADDITIONAL_IDENTIFIER.Confirmation}`
  }

  /**
   * Builds an application lock token for the current request.
   *
   * The lock token is used by the backend API to enforce exclusive
   * access to application state (read/write/clear operations).
   *
   * The token scopes the lock to:
   * - the authenticated user
   * - the SBI (organisation)
   * - the grant (code + version)
   *
   * @param {AnyRequest} request
   * @param {string | number} [grantVersion] - The grant version to scope the
   * lock to. Defaults to the version resolved for the current request.
   * Callers that have resolved the active backend version (e.g.
   * {@link setState}) should pass it so the lock matches the version the
   * state is written under.
   * @returns {string} A signed JWT lock token
   */
  _buildLockToken(request, grantVersion = getGrantVersion(request)) {
    const { sbi, grantCode } = getCacheKey(request)
    const contactId = request.auth?.credentials?.contactId

    if (!contactId) {
      throw new Error('Missing user identity for lock token')
    }

    return mintLockToken({
      userId: String(contactId),
      sbi,
      grantCode,
      grantVersion: /** @type {string | number} */ (grantVersion)
    })
  }
}

/**
 * @import { AnyRequest, AnyFormRequest, FormSubmissionState } from '@defra/forms-engine-plugin/engine/types.js'
 * @import { Request, Server } from '@hapi/hapi'
 * @import { StateWithDefinitionEnvelope } from '../../helpers/state/fetch-saved-state-helper.js'
 * @import { PhaseApplication } from '../../helpers/phases/phase-application.js'
 */
