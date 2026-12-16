import { notFound } from '@hapi/boom'
import { getAuthenticatedCrn, getAuthenticatedSbi } from '../../helpers/auth/get-auth-identifiers.js'
import { getGrantCode } from '../../helpers/grant-code.js'
import {
  getReferenceNumber,
  getRequestedStageReference,
  setReferenceNumber
} from '../../helpers/state/get-cache-key-helper.js'
import { getStateWithDefinition } from '../../helpers/state/state-with-definition-context.js'
import { tryRoutingDefinition, isUnscopedGrantRoot } from '../../helpers/definition/routing-definition.js'
import { listApplicationsFromApi } from '../../helpers/state/fetch-saved-state-helper.js'
import { applicationsSelectorPath } from '../../constants/applications-path.js'
import { ApplicationStageError } from '../../utils/errors/ApplicationStageError.js'
import { statusCodes } from '../../constants/status-codes.js'

const UNKNOWN_REFERENCE = 'Unknown application reference'

/**
 * `?ref=` routing (onPostAuth, before the plugin loads state). A grant is
 * multi-application when its definition is flagged or the backend already
 * stores the SBI's documents keyed by ref (`allowMultipleApplications` on the doc). With a ref it must resolve, or be
 * the previous reference of a reopened application (redirected to the current one); 404 otherwise, and a
 * single-application grant just drops it. Without one: 0 continue, 1 attach its ref, 2+ selector.
 *
 * @param {import('@defra/forms-engine-plugin/engine/types.js').AnyRequest} request
 * @param {import('@hapi/hapi').ResponseToolkit} h
 * @param {boolean} [isFormsEngineRoute]
 * @returns {Promise<symbol | import('@hapi/hapi').ResponseObject>}
 */
export async function multiApplicationRedirect(request, h, isFormsEngineRoute = true) {
  if (request.query?.stageRef !== undefined) {
    return resumeStage(request, h, isFormsEngineRoute)
  }

  const ref = getReferenceNumber(request)
  if (request.query?.stage !== undefined) {
    assertStageJourneyRoute(request, isFormsEngineRoute)
    return enterStage(request, h, ref)
  }

  if (request.path === applicationsSelectorPath(request.params.slug)) {
    return h.continue
  }

  if (isUnscopedGrantRoot(request)) {
    const definition = await tryRoutingDefinition(request)
    if (allowsMultipleApplications(definition)) {
      return resolveWithoutRef(request, h, definition)
    }
    // Standard grants retain their existing state resolution and locking behaviour.
  }
  let stateWithDef
  try {
    stateWithDef = await getStateWithDefinition(request)
  } catch {
    // Surfaced later by getState / the definition loader with full context, as the priming hook does.
    return h.continue
  }

  return resolveApplicationRoute(request, h, stateWithDef, ref)
}

/**
 * @param {AnyRequest} request
 * @param {ResponseToolkit} h
 * @param {StateWithDefinitionEnvelope | null} envelope
 * @param {string | undefined} ref
 */
function resolveApplicationRoute(request, h, envelope, ref) {
  const routeApp = /** @type {{ allowStageReference?: boolean } | undefined} */ (request.route?.settings?.app)
  if (routeApp?.allowStageReference === true && isUnknownReference(request, envelope, ref)) {
    auditUnknownReference(request, ref)
    throw notFound(UNKNOWN_REFERENCE)
  }

  if (!ref && request.query?.ref) {
    // Present but not a reference number: unknown on a multi-application grant, ignored on a
    // single-application one like any other stray parameter.
    if (isMultiApplication(envelope)) {
      auditUnknownReference(request)
      throw notFound(UNKNOWN_REFERENCE)
    }
    return ignoreReference(request, h)
  }

  return ref ? resolveWithRef(request, h, envelope, ref) : resolveWithoutRef(request, h, envelope)
}

/**
 * @param {AnyRequest} request
 * @param {StateWithDefinitionEnvelope | null} envelope
 * @param {string} [ref]
 */
function isUnknownReference(request, envelope, ref) {
  return request.query?.ref !== undefined && (!ref || (!envelope?.state && !isMultiApplication(envelope)))
}

/**
 * @param {AnyRequest} request
 * @param {boolean} isFormsEngineRoute
 */
function assertStageJourneyRoute(request, isFormsEngineRoute) {
  if (!isFormsEngineRoute) {
    throw new ApplicationStageError(
      {
        message: 'Application stage page not found',
        source: 'multiApplicationRedirect',
        reason: 'Application stage links must target a grant journey page',
        status: statusCodes.notFound
      },
      request
    )
  }
}

/**
 * @param {AnyRequest} request
 * @param {ResponseToolkit} h
 * @param {boolean} isFormsEngineRoute
 */
async function resumeStage(request, h, isFormsEngineRoute) {
  const routeApp = /** @type {{ allowStageReference?: boolean } | undefined} */ (request.route?.settings?.app)
  assertStageJourneyRoute(request, isFormsEngineRoute || routeApp?.allowStageReference === true)

  const stageRef = getRequestedStageReference(request)
  if (!stageRef || request.query?.ref !== undefined || request.query?.stage !== undefined) {
    throw new ApplicationStageError(
      {
        message: 'Invalid application stage link',
        source: 'resumeStage',
        reason: 'Stage resumption requires a single valid stage reference',
        status: statusCodes.badRequest
      },
      request
    )
  }

  const envelope = await getStateWithDefinition(request)
  if (envelope?.state?.stageRef !== stageRef) {
    throw unavailableStage(request, stageRef)
  }
  return h.continue
}

/**
 * Resolves stage entry before the ordinary application selector can inspect the reference.
 * @param {AnyRequest} request
 * @param {ResponseToolkit} h
 * @param {string} [ref]
 */
async function enterStage(request, h, ref) {
  const stageCode = request.query?.stage
  if (
    !ref ||
    request.method !== 'get' ||
    typeof stageCode !== 'string' ||
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(stageCode)
  ) {
    throw new ApplicationStageError(
      {
        message: 'Invalid application stage link',
        source: 'enterStage',
        reason: 'Stage entry requires an original application reference and a valid stage code',
        status: statusCodes.badRequest
      },
      request
    )
  }

  const stage = (await getStateWithDefinition(request))?.state
  if (!stage?.stageRef) {
    throw unavailableStage(request, ref)
  }

  const params = new URLSearchParams(request.url.search)
  params.delete('stage')
  params.delete('ref')
  params.set('stageRef', stage.stageRef)
  // Let the forms engine choose the stage's start page at the grant root.
  return h.redirect(`/${request.params.slug}?${params}`).takeover()
}

/**
 * @param {AnyRequest} request
 * @param {string} ref
 */
function unavailableStage(request, ref) {
  auditUnknownReference(request, ref)
  return new ApplicationStageError(
    {
      message: 'Application stage not found',
      source: 'multiApplicationRedirect',
      reason: 'No application stage matches this link for the authenticated business',
      status: statusCodes.notFound
    },
    request
  )
}

/**
 * Publishes an `unauthorised` audit event for a `?ref=` this business cannot open.
 * @param {AnyRequest} request
 * @param {string} [referenceNumber]
 */
function auditUnknownReference(request, referenceNumber) {
  request.sendAuditEventInBackground({
    action: 'unauthorised',
    status: 'denied',
    details: {
      reason: 'unknown-reference',
      grant: request.params.slug,
      ...(referenceNumber && { referenceNumber: referenceNumber.toUpperCase() })
    }
  })
}

/**
 * Single-application scheme: drop the ref and carry on (a POST keeps its payload).
 *
 * @param {AnyRequest} request
 * @param {ResponseToolkit} h
 */
function ignoreReference(request, h) {
  setReferenceNumber(request, undefined)
  return request.method === 'get' ? h.redirect(currentUrl(request)).takeover() : h.continue
}

/**
 * Flag on, or documents the backend keys by reference (it marks them: flagged grant, or an SBI
 * already holding several). A grant that just turned the flag off stays multi-application until
 * its documents are next saved, when the backend re-keys and re-marks them - that is the accurate view.
 *
 * @param {StateWithDefinitionEnvelope | null} envelope
 * @returns {boolean}
 */
function isMultiApplication(envelope) {
  return allowsMultipleApplications(envelope) || envelope?.state?.allowMultipleApplications === true
}

/**
 * @param {AnyRequest} request
 * @param {ResponseToolkit} h
 * @param {StateWithDefinitionEnvelope | null} envelope
 * @param {string} ref
 */
async function resolveWithRef(request, h, envelope, ref) {
  if (isMultiApplication(envelope)) {
    if (envelope?.state) {
      return h.continue
    }
    // A reopened application carries a new reference; its previous one still opens it.
    const replacement = (await listApplications(request)).find(
      (application) => application.previousReferenceNumber === ref
    )
    if (replacement) {
      return scopeToApplication(request, h, replacement.applicationRef)
    }
    auditUnknownReference(request, ref)
    throw notFound(UNKNOWN_REFERENCE)
  }

  // Not flagged and no ref-keyed document for this ref: single-application scheme, unless
  // the SBI already holds several (keyed by ref by the backend), in which case the ref is simply unknown.
  if (!envelope?.state && (await listApplications(request)).length > 1) {
    auditUnknownReference(request, ref)
    throw notFound(UNKNOWN_REFERENCE)
  }

  // Single-application scheme: a stray ref is ignored, even one matching its only document.
  return ignoreReference(request, h)
}

/**
 * @param {AnyRequest} request
 * @param {ResponseToolkit} h
 * @param {StateWithDefinitionEnvelope | null} envelope - the backend's unscoped pick
 */
async function resolveWithoutRef(request, h, envelope) {
  // Single-application scheme: exactly as before, no applications lookup.
  if (!isMultiApplication(envelope)) {
    return h.continue
  }

  const applications = await listApplications(request)

  if (applications.length > 1) {
    return h.redirect(applicationsSelectorPath(request.params.slug)).takeover()
  }

  // Documents are keyed by reference, so even the sole application must be named on every request.
  if (applications.length === 1) {
    return scopeToApplication(request, h, applications[0].applicationRef)
  }

  // No live application: the forms engine creates one on this request and the next request picks up
  // its ref. The unscoped read may still have found a purged document (the list hides those); forget it.
  if (envelope && (envelope.state || isUnscopedGrantRoot(request))) {
    const app = /** @type {{ stateWithDefinition?: Promise<StateWithDefinitionEnvelope | null> }} */ (request.app)
    app.stateWithDefinition = Promise.resolve({ ...envelope, state: null })
  }
  return h.continue
}

/**
 * @param {AnyRequest} request
 * @param {ResponseToolkit} h
 * @param {string} applicationRef
 */
function scopeToApplication(request, h, applicationRef) {
  // Scoped for the rest of this request too (later redirect producers read the ref from it).
  setReferenceNumber(request, applicationRef)

  return request.method === 'get' ? h.redirect(currentUrl(request, applicationRef)).takeover() : h.continue
}

/**
 * @param {StateWithDefinitionEnvelope | null | undefined} envelope
 * @returns {boolean}
 */
function allowsMultipleApplications(envelope) {
  const definition = envelope?.definition

  return (
    definition?.allowMultipleApplications === true ||
    definition?.definition?.metadata?.allowMultipleApplications === true
  )
}

/**
 * @param {AnyRequest} request
 */
function listApplications(request) {
  return listApplicationsFromApi({
    crn: getAuthenticatedCrn(request),
    sbi: getAuthenticatedSbi(request),
    grantCode: getGrantCode(request)
  })
}

/**
 * The request's own URL, with the ref replaced (or removed).
 *
 * @param {AnyRequest} request
 * @param {string} [ref]
 * @returns {string}
 */
function currentUrl(request, ref) {
  const params = new URLSearchParams(request.url.search)
  params.delete('ref')

  if (ref) {
    params.set('ref', ref)
  }

  const query = params.toString()

  return query ? `${request.path}?${query}` : request.path
}

/**
 * @import { AnyRequest } from '@defra/forms-engine-plugin/engine/types.js'
 * @import { ResponseToolkit } from '@hapi/hapi'
 * @import { StateWithDefinitionEnvelope } from '../../helpers/state/fetch-saved-state-helper.js'
 */
