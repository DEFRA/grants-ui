import { generateUniqueReference } from '@defra/forms-engine-plugin/engine/referenceNumbers.js'
import { ApplicationStatus } from '../../common/constants/application-status.js'
import { applicationsSelectorPath } from '../../common/constants/applications-path.js'
import { YarKeys } from '../../common/constants/session-keys.js'
import { statusCodes } from '../../common/constants/status-codes.js'
import { validatePhaseConfig } from '../../common/forms/validate-phase-config.js'
import { getAuthenticatedCrn, getAuthenticatedSbi } from '../../common/helpers/auth/get-auth-identifiers.js'
import { getFormsCacheService } from '../../common/helpers/forms-cache/forms-cache.js'
import { getGrantCode } from '../../common/helpers/grant-code.js'
import { mintLockToken } from '../../common/helpers/lock/lock-token.js'
import { log, LogCodes } from '../../common/helpers/logging/log.js'
import { requiredPermissionFor, permissionResourceFor } from '../../common/helpers/permissions/page-permissions.js'
import { DEFAULT_PHASE, rememberPhaseApplication } from '../../common/helpers/phases/phase-application.js'
import {
  fetchLatestDefinitionFromApi,
  fetchStateWithDefinitionFromApi,
  listApplicationsFromApi
} from '../../common/helpers/state/fetch-saved-state-helper.js'
import {
  buildSessionKey,
  REFERENCE_NUMBER_PATTERN,
  setReferenceNumber
} from '../../common/helpers/state/get-cache-key-helper.js'
import { resolveVersion } from '../../common/helpers/state/state-with-definition-context.js'
import {
  findRedirectRule,
  readGasApplicationStatus
} from '../../common/request-pipeline/redirects/forms-status-redirect.js'
import { auditUnknownReference } from '../../common/request-pipeline/redirects/multi-application-redirect.js'
import { PermissionError } from '../../common/utils/errors/PermissionError.js'
import { SystemError } from '../../common/utils/errors/SystemError.js'
import { loadDefinition } from '../applications.controller.js'
import {
  choosePhaseDestination,
  isDefaultPhaseApplication,
  isInProgress,
  findLatestSubmitted,
  listPhaseApplications
} from '../phase-destination.js'
import { buildPhaseInitialState, listSourcePhases } from '../phase-initial-state.js'
import { readPostSubmissionRules } from './post-submission-rules.service.js'

const SOURCE = 'startPhase'

/**
 * `POST /{slug}/applications/{referenceNumber}/phase`: starts the phase the submitted default-phase application's
 * post-submission rule names, as the applications selector offers it. The phase always comes from the rule, never
 * from the request. A phase application already in progress is continued instead, and a stale selector (no rule
 * starts a phase any more) is sent back to the selector, creating nothing.
 *
 * @param {Request} request
 * @param {ResponseToolkit} h
 * @returns {Promise<ResponseObject>}
 */
export async function startPhase(request, h) {
  const latest = await loadDefinition(request)
  const { slug, referenceNumber } = request.params
  const applications = await listApplications(request)
  const application = findDefaultPhaseApplication(request, applications, referenceNumber)
  const phaseApplications = listPhaseApplications(applications, referenceNumber)
  const rule = await readMatchedRule(request, latest, application)
  const destination = choosePhaseDestination(application, phaseApplications, rule)

  if (destination.kind === 'continue') {
    return redirectToApplication(h, slug, destination.application.applicationRef)
  }
  if (destination.kind !== 'start') {
    return h.redirect(applicationsSelectorPath(slug)).code(statusCodes.seeOther)
  }

  const phaseApplication = { phaseCode: destination.phaseCode, originalApplicationRef: referenceNumber }
  return redirectToApplication(h, slug, await createPhaseApplication(request, phaseApplication, phaseApplications))
}

/**
 * Creates the phase application, its state initialised from the phases its definition maps, and returns its
 * reference.
 *
 * @param {Request} request
 * @param {PhaseApplication} phaseApplication - The phase to start, from the default-phase application named
 * @param {ApplicationSummary[]} phaseApplications - The phase applications already started from it
 * @returns {Promise<string>} The reference of the phase application to open
 */
async function createPhaseApplication(request, phaseApplication, phaseApplications) {
  const document = await readPhaseDefinition(request, phaseApplication.phaseCode)
  const { definition } = document
  validatePhaseConfig(definition, phaseApplication.phaseCode)
  enforceStartPagePermission(request, definition)

  const metadata = /** @type {Record<string, any>} */ (definition.metadata ?? {})
  const mappings = /** @type {PhaseInitialisationMapping[]} */ (metadata.phaseInitialisation?.mappings ?? [])
  const sourceStates = await readSourceStates(request, mappings, phaseApplication, phaseApplications)
  const referenceNumber = generateUniqueReference(String(metadata.referenceNumberPrefix ?? ''))

  // The new document, and the lock token saving it, carry the phase's own version.
  const app = /** @type {{ grantVersion?: string }} */ (request.app)
  app.grantVersion = resolveVersion({ definition: document, state: null, upgraded: false })
  return savePhaseApplication(
    request,
    buildPhaseInitialState(mappings, sourceStates, referenceNumber),
    phaseApplication
  )
}

/**
 * @param {Request} request
 * @param {string} phaseCode
 * @returns {Promise<DefinitionDocument & { definition: FormDefinition }>}
 */
async function readPhaseDefinition(request, phaseCode) {
  const grantCode = getGrantCode(request)
  const document = await fetchLatestDefinitionFromApi(grantCode, { phaseCode })
  if (!document?.definition) {
    throw new SystemError({
      message: `Grant ${grantCode} has no definition for phase ${phaseCode}`,
      source: SOURCE,
      reason: 'Phase definition missing'
    })
  }
  return /** @type {DefinitionDocument & { definition: FormDefinition }} */ (document)
}

/**
 * Saves the new phase application and opens it, returning its reference. When the backend refuses the save because
 * another tab started a phase application first, that one's reference instead.
 *
 * @param {Request} request
 * @param {Record<string, any>} state - The new phase application's initial state
 * @param {PhaseApplication} phaseApplication
 * @returns {Promise<string>}
 */
async function savePhaseApplication(request, state, phaseApplication) {
  try {
    await getFormsCacheService(request.server).setState(
      request,
      /** @type {FormSubmissionState} */ (/** @type {unknown} */ (state)),
      { failOnError: true, allowMultipleApplications: true, phaseApplication }
    )
  } catch (error) {
    return findPhaseApplicationStartedMeanwhile(request, phaseApplication, error)
  }

  const referenceNumber = String(state.$$__referenceNumber)
  openPhaseApplication(request, referenceNumber, phaseApplication)
  return referenceNumber
}

/**
 * The reference of the phase application another tab started while this one was being saved, which is why the
 * backend refused the save; rethrows the refusal when there is none.
 *
 * @param {Request} request
 * @param {PhaseApplication} phaseApplication
 * @param {unknown} refusal - The error the save failed with
 * @returns {Promise<string>}
 */
async function findPhaseApplicationStartedMeanwhile(request, phaseApplication, refusal) {
  const applications = await listApplications(request)
  const started = listPhaseApplications(applications, phaseApplication.originalApplicationRef).find(isInProgress)
  if (started) {
    return started.applicationRef
  }
  throw refusal
}

/**
 * Scopes the request, and the session's later requests naming it, to the new phase application, which starts
 * without the journey session state of the application it continues.
 *
 * @param {Request} request
 * @param {string} referenceNumber
 * @param {PhaseApplication} phaseApplication
 */
function openPhaseApplication(request, referenceNumber, phaseApplication) {
  rememberPhaseApplication(request, referenceNumber, phaseApplication)
  setReferenceNumber(request, referenceNumber, phaseApplication)
  for (const key of [YarKeys.VISITED_SUB_SECTIONS, YarKeys.STATUS_CHANGE_REDIRECT, YarKeys.GRANT_APPLICATION_CONTEXT]) {
    request.yar.clear(key)
  }
  log(
    LogCodes.APPLICATIONS.PHASE_STARTED,
    { grantCode: getGrantCode(request), ...phaseApplication, referenceNumber },
    request
  )
}

/**
 * @param {Request} request
 * @returns {Promise<ApplicationSummary[]>}
 */
function listApplications(request) {
  return listApplicationsFromApi({
    crn: getAuthenticatedCrn(request),
    sbi: getAuthenticatedSbi(request),
    grantCode: getGrantCode(request)
  })
}

/**
 * The business's default-phase application with this reference number; 404 (audited) otherwise.
 *
 * @param {Request} request
 * @param {ApplicationSummary[]} applications
 * @param {string} referenceNumber
 * @returns {ApplicationSummary}
 */
function findDefaultPhaseApplication(request, applications, referenceNumber) {
  const application = REFERENCE_NUMBER_PATTERN.test(referenceNumber)
    ? applications.find(
        (candidate) => candidate.applicationRef === referenceNumber && isDefaultPhaseApplication(candidate)
      )
    : undefined
  if (!application) {
    auditUnknownReference(/** @type {AnyRequest} */ (/** @type {unknown} */ (request)), referenceNumber)
    throw new PermissionError({
      message: 'Page not found',
      source: SOURCE,
      reason: 'Unknown application reference',
      status: statusCodes.notFound
    })
  }
  return application
}

/**
 * The post-submission rule a submitted application's GAS status matches under its own major's rules, as the
 * applications selector works it out; undefined when GAS does not answer or the rules are not its own major's.
 *
 * @param {Request} request
 * @param {LatestDefinition} latest
 * @param {ApplicationSummary} application
 * @returns {Promise<RedirectRule | undefined>}
 */
async function readMatchedRule(request, latest, application) {
  if (application.applicationStatus !== ApplicationStatus.SUBMITTED) {
    return undefined
  }
  const grantCode = getGrantCode(request)
  const anyRequest = /** @type {AnyRequest} */ (/** @type {unknown} */ (request))
  const [gasStatus, rulesByRef] = await Promise.all([
    readGasApplicationStatus(anyRequest, grantCode, application.applicationRef),
    readPostSubmissionRules(anyRequest, grantCode, latest, [application])
  ])
  const applicationRules = rulesByRef.get(application.applicationRef)
  if (!gasStatus || !applicationRules?.ownMajor) {
    return undefined
  }
  return findRedirectRule(ApplicationStatus.SUBMITTED, gasStatus, applicationRules.rules)
}

/**
 * Requires what the forms engine would require on the phase's start page, which it only checks once the
 * application is open.
 *
 * @param {Request} request
 * @param {FormDefinition} definition - The phase's form definition
 * @throws {PermissionError} 403 when the user lacks the permission
 */
function enforceStartPagePermission(request, definition) {
  const config = /** @type {PermissionConfig | undefined} */ (
    /** @type {Record<string, any>} */ (definition.metadata ?? {}).permissions
  )
  if (config?.enforce === false) {
    return
  }
  const startPage = (definition.startPage ?? definition.pages[0]?.path ?? '').replace(/^\//, '')
  const resource = permissionResourceFor(config, startPage, request.params.slug)
  // As the pipeline: enforcement runs only with permission config present, so a permission is configured.
  const permission = /** @type {string} */ (requiredPermissionFor(config, startPage))
  if (!(/** @type {PipelineRequest} */ (/** @type {unknown} */ (request)).can(permission, resource))) {
    throw new PermissionError({
      message: 'Insufficient permissions',
      status: statusCodes.forbidden,
      source: SOURCE,
      reason: 'insufficient_permissions',
      resource,
      permission,
      path: request.path,
      userId: request.auth?.credentials?.crn
    })
  }
}

/**
 * The form state of each phase the mappings read: the default-phase application itself, or the most recently
 * submitted phase application of another phase started from it. A phase with none is left out.
 *
 * @param {Request} request
 * @param {PhaseInitialisationMapping[]} mappings
 * @param {PhaseApplication} phaseApplication - The phase being started
 * @param {ApplicationSummary[]} phaseApplications - The phase applications already started from its default phase
 * @returns {Promise<Map<string, Record<string, any>>>}
 */
async function readSourceStates(request, mappings, phaseApplication, phaseApplications) {
  const sources = listSourcePhases(mappings).flatMap((phase) => {
    const sourceRef =
      phase === DEFAULT_PHASE
        ? phaseApplication.originalApplicationRef
        : findLatestSubmitted(phaseApplications.filter((candidate) => candidate.phaseCode === phase))?.applicationRef
    return sourceRef ? [{ phase, sourceRef }] : []
  })
  const states = await Promise.all(
    sources.map(async ({ phase, sourceRef }) => [phase, await readSavedState(request, sourceRef, phase)])
  )
  return new Map(/** @type {[string, Record<string, any>][]} */ (states.filter(([, state]) => state)))
}

/**
 * The saved form state of another of the business's applications, in its own phase, without its definition.
 *
 * @param {Request} request
 * @param {string} referenceNumber
 * @param {string} phase - The phase it belongs to: a phase code, or `DEFAULT_PHASE`
 * @returns {Promise<Record<string, any> | undefined>}
 */
async function readSavedState(request, referenceNumber, phase) {
  const sbi = getAuthenticatedSbi(request)
  const grantCode = getGrantCode(request)
  const envelope = await fetchStateWithDefinitionFromApi(
    buildSessionKey({ sbi, grantCode, referenceNumber }),
    /** @type {AnyRequest} */ (/** @type {unknown} */ (request)),
    {
      lockToken: mintLockToken({ userId: String(request.auth.credentials.contactId), sbi, grantCode }),
      includeDefinition: false,
      ...(phase !== DEFAULT_PHASE && { phaseCode: phase })
    }
  )
  return envelope?.state?.state ?? undefined
}

/**
 * @param {ResponseToolkit} h
 * @param {string} slug
 * @param {string} applicationRef
 */
function redirectToApplication(h, slug, applicationRef) {
  return h.redirect(`/${slug}?ref=${encodeURIComponent(applicationRef)}`).code(statusCodes.seeOther)
}

/**
 * @import { Request, ResponseObject, ResponseToolkit } from '@hapi/hapi'
 * @import { FormDefinition } from '@defra/forms-model'
 * @import { AnyRequest, FormSubmissionState } from '@defra/forms-engine-plugin/engine/types.js'
 * @import { ApplicationSummary, DefinitionDocument } from '../../common/helpers/state/fetch-saved-state-helper.js'
 * @import { PhaseApplication } from '../../common/helpers/phases/phase-application.js'
 * @import { RedirectRule } from '../../common/request-pipeline/redirects/forms-status-redirect.js'
 * @import { PermissionConfig } from '../../common/helpers/permissions/page-permissions.js'
 * @import { PipelineRequest } from '../../common/request-pipeline/types.js'
 * @import { LatestDefinition } from '../applications.controller.js'
 * @import { PhaseInitialisationMapping } from '../phase-initial-state.js'
 */
