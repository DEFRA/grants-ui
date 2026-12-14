import { notFound } from '@hapi/boom'
import { getAuthenticatedCrn, getAuthenticatedSbi } from '../../helpers/auth/get-auth-identifiers.js'
import { getGrantCode } from '../../helpers/grant-code.js'
import {
  getPhaseApplication,
  getReferenceNumber,
  setReferenceNumber
} from '../../helpers/state/get-cache-key-helper.js'
import { getStateWithDefinition } from '../../helpers/state/state-with-definition-context.js'
import { tryRoutingDefinition, isUnscopedGrantRoot } from '../../helpers/definition/routing-definition.js'
import { listApplicationsFromApi } from '../../helpers/state/fetch-saved-state-helper.js'
import { applicationsSelectorPath } from '../../constants/applications-path.js'
import {
  recallPhaseApplication,
  rememberPhaseApplication,
  resolvePhaseApplication
} from '../../helpers/phases/phase-application.js'

const UNKNOWN_REFERENCE = 'Unknown application reference'

/**
 * `?ref=` routing (onPostAuth, before the plugin loads state). A grant is
 * multi-application when its definition is flagged or the backend already
 * stores the SBI's documents keyed by ref (`allowMultipleApplications` on the doc). With a ref it must resolve, or be
 * the previous reference of a reopened application (redirected to the current one); 404 otherwise, and a
 * single-application grant just drops it. Without one: 0 continue, 1 attach its ref, 2+ selector.
 *
 * A ref naming a phase application scopes the request to its phase, so its state and definition are read from
 * that phase: the session remembers the phase of a ref it has resolved, and a ref it has not is looked up.
 *
 * @param {import('@defra/forms-engine-plugin/engine/types.js').AnyRequest} request
 * @param {import('@hapi/hapi').ResponseToolkit} h
 * @returns {Promise<symbol | import('@hapi/hapi').ResponseObject>}
 */
export async function multiApplicationRedirect(request, h) {
  // The selector and the routes below it (starting a phase) resolve the application themselves.
  const selectorPath = applicationsSelectorPath(request.params.slug)
  if (request.path === selectorPath || request.path.startsWith(`${selectorPath}/`)) {
    return h.continue
  }

  const ref = getReferenceNumber(request)
  scopeToRememberedPhase(request, ref)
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

  if (!ref && request.query?.ref) {
    // Present but not a reference number: unknown on a multi-application grant, ignored on a
    // single-application one like any other stray parameter.
    if (isMultiApplication(stateWithDef)) {
      auditUnknownReference(request)
      throw notFound(UNKNOWN_REFERENCE)
    }
    return ignoreReference(request, h)
  }

  return ref ? resolveWithRef(request, h, stateWithDef, ref) : resolveWithoutRef(request, h, stateWithDef)
}

/**
 * Publishes an `unauthorised` audit event for a `?ref=` this business cannot open.
 * @param {AnyRequest} request
 * @param {string} [referenceNumber]
 */
export function auditUnknownReference(request, referenceNumber) {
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
    return envelope?.state ? h.continue : resolveRefWithoutState(request, h, ref)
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
 * A ref the phase read so far holds no state for: a phase application's ref (read in the default phase) opens it
 * in its own phase, and the previous reference of a reopened application redirects to its current one; any other
 * ref is unknown.
 *
 * @param {AnyRequest} request
 * @param {ResponseToolkit} h
 * @param {string} ref
 */
async function resolveRefWithoutState(request, h, ref) {
  const applications = await listApplications(request)
  const phaseApplication = resolvePhaseApplication(
    applications.find((application) => application.applicationRef === ref)
  )
  if (phaseApplication && !getPhaseApplication(request)) {
    scopeToReference(request, ref, phaseApplication)
    return h.continue
  }
  // A reopened application carries a new reference; its previous one still opens it.
  const replacement = applications.find((application) => application.previousReferenceNumber === ref)
  if (replacement) {
    return scopeToApplication(request, h, replacement)
  }
  auditUnknownReference(request, ref)
  throw notFound(UNKNOWN_REFERENCE)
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
    return scopeToApplication(request, h, applications[0])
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
 * @param {ApplicationSummary} application
 */
function scopeToApplication(request, h, application) {
  const { applicationRef } = application
  scopeToReference(request, applicationRef, resolvePhaseApplication(application))

  return request.method === 'get' ? h.redirect(currentUrl(request, applicationRef)).takeover() : h.continue
}

/**
 * Scopes the request to an application, for the rest of this request too (later redirect producers read the ref
 * from it). The session remembers the phase of a phase application's reference, so later requests naming it read
 * that phase straight away.
 *
 * @param {AnyRequest} request
 * @param {string} applicationRef
 * @param {PhaseApplication | null} phaseApplication
 */
function scopeToReference(request, applicationRef, phaseApplication) {
  if (phaseApplication) {
    rememberPhaseApplication(request, applicationRef, phaseApplication)
  }
  setReferenceNumber(request, applicationRef, phaseApplication)
}

/**
 * Scopes a request whose ref the session knows to name a phase application to that phase before anything reads
 * its state, which the default phase does not hold.
 *
 * @param {AnyRequest} request
 * @param {string | undefined} ref
 */
function scopeToRememberedPhase(request, ref) {
  const phaseApplication = ref ? recallPhaseApplication(request, ref) : null
  if (phaseApplication) {
    setReferenceNumber(request, ref, phaseApplication)
  }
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
 * @import { ApplicationSummary, StateWithDefinitionEnvelope } from '../../helpers/state/fetch-saved-state-helper.js'
 * @import { PhaseApplication } from '../../helpers/phases/phase-application.js'
 */
