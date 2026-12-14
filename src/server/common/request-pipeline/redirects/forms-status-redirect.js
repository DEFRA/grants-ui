import { forbidden } from '@hapi/boom'
import { ApplicationStatus } from '../../constants/application-status.js'
import { statusCodes } from '../../constants/status-codes.js'
import { getApplicationStatus } from '../../services/grant-application/grant-application.service.js'
import { log, LogCodes } from '../../helpers/logging/log.js'
import {
  getPhaseApplication,
  getReferenceNumber,
  getCacheKey,
  setReferenceNumber,
  withReferenceNumber
} from '../../helpers/state/get-cache-key-helper.js'
import agreements from '~/src/config/agreements.js'
import { getGrantCode } from '../../helpers/grant-code.js'
import { getGrantVersion } from '../../helpers/grant-version.js'
import { YarKeys } from '../../constants/session-keys.js'
import { persistStatus } from '../../helpers/status/persist-application-status.js'
import { hasAnyItemWithNonEmptyKey } from '../../utils/objects.js'
import { applicationsSelectorPath } from '../../constants/applications-path.js'

const APPLICATION_NOT_SUBMITTED_MESSAGE = 'Application not submitted'

/** @type {StateGuard[]} */
const POST_SUBMISSION_PAGE_STATE_GUARDS = [
  {
    stateKey: 'applicationStatus',
    expectedValue: ApplicationStatus.SUBMITTED,
    paths: ['confirmation', 'print-submitted-application'],
    redirectTo: '/start',
    failure: 'forbidden',
    message: APPLICATION_NOT_SUBMITTED_MESSAGE
  }
]

/**
 * @typedef {Object} PreSubmissionRequirement
 * @property {string} collection - Dot-delimited state key holding the collection to inspect (e.g. 'landParcels'). The collection may be an array of items or an object keyed by id.
 * @property {string} key - Property each item must populate with a non-empty object/array to count as complete (e.g. 'actionsObj').
 */

/**
 * @typedef {Object} RedirectRule
 * @property {string} fromGrantsStatus - Grants UI status or comma-separated statuses or 'default'
 * @property {string} gasStatus - GAS status or 'default'
 * @property {string} [toGrantsStatus] - Grants UI status to update to; a `toPhase` rule has none
 * @property {string} [toPath] - URL path to redirect the user to
 * @property {string} [toPhase] - Instead of `toPath`, in the default phase's post-submission rules only: the phase a submitted application moves on to. The user is sent to the applications selector, which starts it (or continues the one in progress); the application's status is left unchanged.
 * @property {PreSubmissionRequirement} [requiresAnyItemWithNonEmptyKey] - Pre-submission gate: only redirect to `toPath` when at least one item in the configured collection has a non-empty value at the configured key; otherwise use `incompleteToPath`.
 * @property {string} [incompleteToPath] - Pre-submission fallback destination used when `requiresAnyItemWithNonEmptyKey` is not satisfied. When omitted the pipeline continues without redirecting.
 */

/**
 * Whether a rule's status field covers a status. The field lists one or more statuses,
 * comma-separated; 'default', or no value, covers every status.
 *
 * @param {string | undefined} ruleStatuses
 * @param {string} status
 * @returns {boolean}
 */
function ruleCovers(ruleStatuses, status) {
  const statuses = new Set((ruleStatuses || 'default').split(',').map((value) => value.trim()))
  return statuses.has(status) || statuses.has('default')
}

/**
 * Finds the first redirect rule matching a Grants UI status and a GAS status.
 *
 * @param {string} fromGrantsStatus - Current Grants UI status (previous state)
 * @param {string} gasStatus - Current status returned from GAS
 * @param {RedirectRule[]} redirectRules - Rules to match against, in order
 * @returns {RedirectRule | undefined} `undefined` when no rule matches
 */
export function findRedirectRule(fromGrantsStatus, gasStatus, redirectRules = []) {
  return redirectRules.find(
    (rule) => ruleCovers(rule.fromGrantsStatus, fromGrantsStatus) && ruleCovers(rule.gasStatus, gasStatus)
  )
}

/**
 * As {@link findRedirectRule}, for the pipeline, where a status pair no rule covers is a
 * configuration error.
 *
 * @param {string} fromGrantsStatus
 * @param {string} gasStatus
 * @param {RedirectRule[]} redirectRules
 * @returns {RedirectRule}
 * @throws {Error} If no matching rule is found
 */
function mapStatusToUrl(fromGrantsStatus, gasStatus, redirectRules = []) {
  const match = findRedirectRule(fromGrantsStatus, gasStatus, redirectRules)

  if (!match) {
    throw new Error(`No redirect rule found for fromGrantsStatus=${fromGrantsStatus} gasStatus=${gasStatus}`)
  }

  return match
}

/**
 * Determines if the state contains any meaningful values other than the base keys.
 *
 * This is a generic, grant-agnostic check. Callers that need to ignore
 * additional keys (for example the land-grants residual-state workaround used
 * by the pre-submission redirect) can pass them via `additionalBaseKeys`.
 *
 * @param {FormSubmissionState} state - The state object to check
 * @param {Set<string>} [additionalBaseKeys] - Extra keys to treat as non-meaningful
 * @returns {boolean} - True if state contains meaningful values, otherwise false
 */
export function hasMeaningfulState(state, additionalBaseKeys = new Set()) {
  const baseStateKeys = new Set([
    '$$__referenceNumber',
    'applicationStatus',
    'additionalAnswers',
    ...additionalBaseKeys
  ])

  return Object.keys(state).some((k) => !baseStateKeys.has(k))
}

/**
 * Pre-submission variant of {@link hasMeaningfulState}.
 *
 * Applies the land-grants residual-state workaround that previously lived
 * inside `hasMeaningfulState`: a leftover farm-payments `selectedLandParcel`
 * and an empty `landParcels` object are not, on their own, enough to treat an
 * application as in progress. This keeps the existing behaviour of grants that
 * do not configure a pre-submission gate (e.g. farm-payments, woodland) while
 * letting gated grants (e.g. grasslands) reach `resolvePreSubmissionDestination`
 * whenever a genuine parcel selection exists.
 *
 * @param {FormSubmissionState} state - The state object to check
 * @returns {boolean} - True if state contains meaningful pre-submission values
 */
export function hasMeaningfulPreSubmissionState(state) {
  // TODO remove workaround for state clearing bug when SFIR-647 are complete
  const residualLandGrantsKeys = new Set(['selectedLandParcel'])
  if (!Object.keys(state.landParcels || {}).length) {
    residualLandGrantsKeys.add('landParcels')
  }
  // end workaround

  return hasMeaningfulState(state, residualLandGrantsKeys)
}

/**
 * Determines if the current request is for the start page of a grant.
 * @param {AnyRequest} request - The Hapi request object
 * @param {FormContext} context - The context object containing paths and state
 * @returns {boolean} - True if the current request is for the start page of a grant, otherwise false
 */
function isFormsStartPage(request, context) {
  const slug = request.params?.slug
  const startPath = context.paths?.[0]
  const currentPath = request.path

  if (!slug || !startPath) {
    return false
  }

  return currentPath === `/${slug}${startPath}`
}

/**
 * Determines if a pre-submission request should redirect to the "check answers" page.
 *
 * If there is any meaningful state and the user has navigated to the "start" page, redirect to the "check answers" page
 * Otherwise just continue
 *
 * @param {AnyRequest} request - Hapi request object
 * @param {ResponseToolkit} h - Hapi response toolkit
 * @param {FormContext} context - { paths: ['/start'], state: { applicationStatus: 'CLEARED' } }
 * @returns {symbol | import('@hapi/hapi').ResponseObject} - h.continue if no redirect is required, otherwise a redirect response
 */
function preSubmissionRedirect(request, h, context) {
  const grantId = request.params?.slug
  const grantRedirectRules = /** @type {GrantRedirectRules | undefined} */ (
    request.app.model?.def?.metadata?.grantRedirectRules
  )

  const guardRedirect = checkStateGuards(request, h, context, grantRedirectRules)
  // checkStateGuards returns either h.continue (symbol) or a takeover ResponseObject; the !== distinguishes them and is intentional.
  const guardProducedRedirect = guardRedirect !== h.continue // NOSONAR S2159
  if (guardProducedRedirect) {
    return guardRedirect
  }

  const preSubmissionRedirectRule = grantRedirectRules?.preSubmission?.[0]
  if (!preSubmissionRedirectRule) {
    return h.continue
  }

  if (!(hasMeaningfulPreSubmissionState(context.state) && isFormsStartPage(request, context))) {
    return h.continue
  }

  const destinationPath = resolvePreSubmissionDestination(preSubmissionRedirectRule, context.state)
  if (destinationPath === null) {
    return h.continue
  }

  const redirectUrl = buildRedirectUrl(grantId, destinationPath)
  if (request.path === redirectUrl) {
    return h.continue
  }

  return h.redirect(redirectUrl).takeover()
}

/**
 * Resolves the destination path for a pre-submission redirect.
 *
 * By default a returning applicant with meaningful state is sent to the rule's
 * `toPath` (typically the check-answers page). When the rule declares a
 * `requiresAnyItemWithNonEmptyKey` gate, the check-answers page is only a valid
 * destination once at least one item in the configured collection has a
 * non-empty value at the configured key (for land grants: at least one selected
 * land parcel that has actions). If the gate is not satisfied the applicant is
 * sent to `incompleteToPath` instead (e.g. the select-land-parcel page), or the
 * pipeline continues when no such path is configured.
 *
 * @param {RedirectRule} rule - The pre-submission redirect rule.
 * @param {FormSubmissionState} state - The current form state.
 * @returns {string | null} The path to redirect to, or `null` to continue without redirecting.
 */
export function resolvePreSubmissionDestination(rule, state) {
  const requirement = rule.requiresAnyItemWithNonEmptyKey
  if (requirement && !hasAnyItemWithNonEmptyKey(getStateValue(state, requirement.collection), requirement.key)) {
    return rule.incompleteToPath ?? null
  }
  // Pre-submission rules never start a phase, so they always name a path.
  return /** @type {string} */ (rule.toPath)
}

/**
 * Reads a dot-delimited value from form state.
 *
 * @param {FormSubmissionState} state
 * @param {string} stateKey
 * @returns {unknown}
 */
function getStateValue(state, stateKey) {
  return stateKey.split('.').reduce((value, key) => {
    if (value === undefined || value === null || typeof value !== 'object') {
      return undefined
    }

    return /** @type {Record<string, unknown>} */ (value)[key]
  }, /** @type {unknown} */ (state))
}

/**
 * Determines whether a guard applies to the current request path.
 *
 * @param {StateGuard} guard
 * @param {string | undefined} currentPath
 * @returns {boolean}
 */
function doesGuardApplyToPath(guard, currentPath) {
  if (!guard.paths?.length) {
    return true
  }

  return typeof currentPath === 'string' && guard.paths.includes(currentPath)
}

/**
 * Determines whether the current state satisfies a guard.
 *
 * @param {unknown} value
 * @param {StateGuard} guard
 * @returns {boolean}
 */
function doesStateMatchGuard(value, guard) {
  const hasRequiredState = value !== undefined && value !== null

  if (!hasRequiredState) {
    return false
  }

  if ('expectedValue' in guard) {
    return value === guard.expectedValue
  }

  return true
}

/**
 * Produces the configured state guard failure response.
 *
 * @param {AnyRequest} request
 * @param {ResponseToolkit} h
 * @param {StateGuard} guard
 * @returns {import('@hapi/hapi').ResponseObject}
 */
function failStateGuard(request, h, guard) {
  if (guard.failure === 'forbidden') {
    throw forbidden(guard.message ?? APPLICATION_NOT_SUBMITTED_MESSAGE)
  }

  const grantId = request.params?.slug
  const redirectUrl = buildRedirectUrl(grantId, guard.redirectTo)
  return h.redirect(redirectUrl).takeover()
}

/**
 * Checks state guards defined in grantRedirectRules.stateGuards.
 * If a guard's required state is missing or does not match the expected value
 * and the current path is not in the guard's allowedPaths, it applies the guard failure response.
 *
 * @param {AnyRequest} request
 * @param {ResponseToolkit} h
 * @param {FormContext} context
 * @param {GrantRedirectRules} [grantRedirectRules]
 * @param {StateGuardOptions} [options]
 * @returns {symbol|import('@hapi/hapi').ResponseObject} h.continue or a redirect
 */
function checkStateGuards(request, h, context, grantRedirectRules, options = {}) {
  const stateGuards = grantRedirectRules?.stateGuards
  if (!stateGuards?.length) {
    return h.continue
  }

  const currentPath = request.params?.path

  for (const guard of stateGuards) {
    const appliesToCurrentRequest =
      (!options.pathScopedOnly || Boolean(guard.paths?.length)) && doesGuardApplyToPath(guard, currentPath)

    if (appliesToCurrentRequest) {
      const value = getStateValue(context.state, guard.stateKey)
      const isAllowedPath = typeof currentPath === 'string' && guard.allowedPaths?.includes(currentPath)

      if (!doesStateMatchGuard(value, guard) && !isAllowedPath) {
        return failStateGuard(request, h, guard)
      }
    }
  }

  return h.continue
}

/**
 * Determines whether the pre-submission redirect logic should run.
 *
 * @param {string | undefined} previousStatus - The previous application status stored in the session or state.
 * @returns {boolean} `true` if the application has no previous status or was cleared/reopened, otherwise `false`.
 */
export function shouldHandlePreSubmission(previousStatus) {
  return !previousStatus || previousStatus === ApplicationStatus.CLEARED
}

/**
 * Determines whether a submitted or reopened application should be checked against GAS.
 *
 * Claim journeys (CLAIM_STARTED, CLAIM_SUBMITTED) are handled separately by
 * {@link claimJourneyRedirect} and therefore do not go through the GAS-backed
 * post-submission flow.
 *
 * @param {string | undefined} previousStatus - The previous application status stored in the session or state.
 * @returns {previousStatus is string} `true` when post-submission redirect handling should run.
 */
function shouldHandlePostSubmission(previousStatus) {
  return previousStatus === ApplicationStatus.SUBMITTED || previousStatus === ApplicationStatus.REOPENED
}

/**
 * Determines whether the previous application status represents an in-progress
 * claim journey whose configured start page (e.g. `/claim`) should behave as the
 * journey's start page.
 *
 * @param {string | undefined} previousStatus - The previous application status stored in the session or state.
 * @returns {previousStatus is string} `true` when claim journey start-page handling should run.
 */
function isClaimJourneyStatus(previousStatus) {
  return previousStatus === ApplicationStatus.CLAIM_STARTED || previousStatus === ApplicationStatus.CLAIM_SUBMITTED
}

/**
 * Determines whether redirect handling should be skipped for the current request.
 *
 * @param {AnyFormRequest} request - The Hapi forms request object.
 * @param {FormContext} context - The request context containing state and reference data.
 * @param {GrantRedirectRules} [grantRedirectRules] - The redirect rules configuration from metadata.
 * @returns {boolean} `true` when the pipeline should continue without redirect handling.
 */
function shouldSkipFormsStatusRedirect(request, context, grantRedirectRules) {
  const applicationStatus = context.state.applicationStatus
  const isPostSubmission = applicationStatus === ApplicationStatus.SUBMITTED
  const isWithinGrantPages = request.headers['sec-fetch-site'] === 'same-origin'
  const isCheckDetailsStartPage = request.app.model?.def?.startPage === '/check-details'
  const currentPath = request.params?.path
  const currentPathIsExcluded = Boolean(currentPath && grantRedirectRules?.excludedPaths?.includes(currentPath))
  const hasCheckDetailsChangesPending = context.state.checkDetailsChangesPending === true

  return (
    currentPathIsExcluded ||
    (isWithinGrantPages && !isPostSubmission) ||
    (hasCheckDetailsChangesPending && isCheckDetailsStartPage)
  )
}

/**
 * Builds a redirect URL for a given grant ID and path.
 *
 * @param {string} grantId - The unique identifier (slug) of the grant.
 * @param {string} path - The redirect path defined in the grant redirect rules.
 * @returns {string} A formatted URL combining the grant ID and path.
 *
 * @example
 * buildRedirectUrl('grant-a', '/summary') // "/grant-a/summary"
 * buildRedirectUrl('grant-a', 'summary')  // "/grant-a/summary"
 */
export function buildRedirectUrl(grantId, path) {
  return path.startsWith('/') ? `/${grantId}${path}` : `/${grantId}/${path}`
}

/**
 * Context the agreements service (and the clear-state tool) act on after the
 * user leaves the journey; `applicationRef`, with a phase application's
 * `phaseCode`, scopes a later clear.
 *
 * @param {AnyFormRequest} request
 * @param {string} grantCode
 * @param {string | number | undefined} grantVersion
 * @param {string} clientRef
 * @returns {{ grantCode: string, grantVersion: string | number | undefined, clientRef: string, sbi: string, applicationRef?: string, phaseCode?: string }}
 */
function buildGrantApplicationContext(request, grantCode, grantVersion, clientRef) {
  const { sbi } = getCacheKey(request)
  const applicationRef = getReferenceNumber(request)
  const phaseCode = getPhaseApplication(request)?.phaseCode

  return {
    grantCode,
    grantVersion,
    clientRef: clientRef.toLowerCase(),
    sbi,
    ...(applicationRef && { applicationRef }),
    ...(phaseCode && { phaseCode })
  }
}

/**
 * Whether GAS has withdrawn a submitted application: the rule its GAS status matches clears it. The applications
 * selector and the status redirect both decide a withdrawal through this, so they agree on every application.
 *
 * @param {string | undefined} applicationStatus - The application's Grants UI status
 * @param {{ toGrantsStatus?: string } | undefined} rule - The post-submission rule matched for its GAS status
 * @returns {boolean}
 */
export function isWithdrawal(applicationStatus, rule) {
  return applicationStatus === ApplicationStatus.SUBMITTED && rule?.toGrantsStatus === ApplicationStatus.CLEARED
}

/**
 * Sends the business to its applications, persisting nothing and dropping the ref from the URL: a withdrawn
 * application of a grant allowing multiple applications is kept and listed as withdrawn, never opened, and the
 * selector starts (or continues) the phase a submitted application's rule moves it on to.
 *
 * @param {AnyFormRequest} request
 * @param {ResponseToolkit} h
 * @param {string} grantId
 * @returns {import('@hapi/hapi').ResponseObject}
 */
function redirectToApplications(request, h, grantId) {
  setReferenceNumber(request, undefined)
  return h.redirect(applicationsSelectorPath(grantId)).takeover()
}

/**
 * A page the redirect leaves alone, such as the print view, still never opens a withdrawn application of a
 * grant allowing multiple applications: GAS is read for that alone. Any other outcome, or a GAS that cannot
 * be read, shows the page.
 *
 * @param {AnyFormRequest} request
 * @param {ResponseToolkit} h
 * @param {FormContext} context
 * @param {FormsStatusRedirectContext} redirectContext
 * @returns {Promise<import('@hapi/hapi').ResponseObject | symbol>}
 */
async function excludedPageWithdrawalRedirect(request, h, context, redirectContext) {
  const { grantId, grantCode, grantRedirectRules, previousStatus, allowMultipleApplications } = redirectContext
  if (!allowMultipleApplications || previousStatus !== ApplicationStatus.SUBMITTED) {
    return h.continue
  }

  const clientRef = resolveGasClientReference(request, previousStatus, context)
  const gasStatus = await readGasApplicationStatus(request, grantCode, clientRef)
  const rule =
    gasStatus === undefined
      ? undefined
      : findRedirectRule(previousStatus, gasStatus, grantRedirectRules?.postSubmission)

  return isWithdrawal(previousStatus, rule) ? redirectToApplications(request, h, grantId) : h.continue
}

/**
 * @typedef {{ clientRef: string, rule: RedirectRule }} ResolvedPostSubmissionRule
 */

/**
 * Reads the application's GAS status and matches it against the post-submission rules.
 * A failure here (GAS unreachable or unexpected, no matching rule) is a routing problem that
 * the caller answers with the fallback rule; nothing has been changed yet.
 *
 * @param {AnyFormRequest} request
 * @param {FormContext} context
 * @param {string} previousStatus
 * @param {string} grantCode
 * @param {GrantRedirectRules} [grantRedirectRules]
 * @returns {Promise<ResolvedPostSubmissionRule>}
 * @throws {Error} If GAS returns an unexpected response or no redirect rule matches.
 */
async function resolvePostSubmissionRule(request, context, previousStatus, grantCode, grantRedirectRules) {
  const clientRef = resolveGasClientReference(request, previousStatus, context)
  const response = await getApplicationStatus(grantCode, clientRef.toLowerCase(), request)
  const { status: gasStatus } = await response.json()
  const postSubmissionRules = grantRedirectRules?.postSubmission ?? []

  return { clientRef, rule: mapStatusToUrl(previousStatus, gasStatus, postSubmissionRules) }
}

/**
 * Handles post-submission redirects and status updates after a form has been submitted.
 *
 * ARCHITECTURAL NOTE
 *
 * This function currently performs both:
 *
 * 1. Redirect/state transition resolution
 *    - calls GAS
 *    - evaluates redirect rules
 *    - determines destination
 *
 * 2. Side effects
 *    - persists Grants UI application status
 *    - updates session (YAR) context
 *
 * As a result, state changes may occur before downstream
 * permission enforcement executes.
 *
 * This behaviour is currently accepted as a tactical compromise.
 *
 * Future work (https://eaflood.atlassian.net/browse/TGC-1412)
 * is expected to move application state transitions
 * to an event-driven model (SNS/SQS) where transition decisions
 * are separated from side-effect execution.
 *
 * Until that work is completed:
 * - avoid adding additional state mutations here
 * - avoid introducing new external side effects
 * - keep this function limited to existing persistence behaviour
 *
 * Any new state-changing behaviour should be considered carefully
 * and discussed with the team before being added.
 *
 * @async
 * @param {AnyFormRequest} request - The Hapi forms request object.
 * @param {ResponseToolkit} h - The Hapi response toolkit.
 * @param {FormContext} context - The request context containing state and reference data.
 * @param {FormsStatusRedirectContext & { previousStatus: string }} redirectContext - Redirect context with a submitted or reopened status.
 * @param {ResolvedPostSubmissionRule} resolved - The GAS client reference used and the rule matched for it.
 * @returns {Promise<import('@hapi/hapi').ResponseObject | symbol>} A redirect or `h.continue`.
 */
async function handlePostSubmission(request, h, context, redirectContext, { clientRef, rule }) {
  const { grantId, grantCode, previousStatus, allowMultipleApplications } = redirectContext

  // A withdrawn application the business keeps seeing listed is sent to its applications instead of the
  // rule's destination, and nothing is persisted.
  if (allowMultipleApplications && isWithdrawal(previousStatus, rule)) {
    return redirectToApplications(request, h, grantId)
  }

  // A rule moving a submitted application on to a phase changes nothing here: the selector starts the phase, or
  // continues the one in progress.
  if (rule.toPhase) {
    return redirectToApplications(request, h, grantId)
  }

  // Every other post-submission rule names a status and a path.
  const { toGrantsStatus, toPath } = /** @type {{ toGrantsStatus: string, toPath: string }} */ (rule)
  const refBefore = getReferenceNumber(request)
  await persistStatus(request, toGrantsStatus, previousStatus, context.state)
  // A reopen or withdrawal changes the ref; the URL must change with it even if the path does not.
  const refChanged = getReferenceNumber(request) !== refBefore

  const isAgreementsRedirect = toPath === agreements.get('baseUrl')
  const redirectUrl = isAgreementsRedirect ? toPath : buildRedirectUrl(grantId, toPath)

  request.yar.set(
    YarKeys.GRANT_APPLICATION_CONTEXT,
    buildGrantApplicationContext(request, grantCode, getGrantVersion(request), clientRef)
  )

  if (request.path === redirectUrl && !refChanged) {
    return h.continue
  }

  // A grants-side status change (e.g. SUBMITTED -> REOPENED when GAS is APPLICATION_AMEND) redirects
  // the user to the transition's destination (e.g. /summary). Record this one-shot navigation so the
  // immediately-following request does not re-evaluate the now-current status against the steady-state
  // rules (e.g. REOPENED -> REOPENED) and bounce the user off the page the status change sent them to.
  // The marker is consumed on the next request; a later return to the service (a fresh evaluation with
  // no marker) then correctly applies the steady-state rule.
  const isStatusChange = toGrantsStatus !== previousStatus
  if (isStatusChange) {
    request.yar.set(YarKeys.STATUS_CHANGE_REDIRECT, statusChangeMarker(request, redirectUrl))
  }

  // Off-journey (agreements), multi-application only: the session context is shared by every tab,
  // so the URL names this tab's grant and application. A single-application grant redirects as on main.
  const referenceNumber = getReferenceNumber(request)
  const target =
    isAgreementsRedirect && referenceNumber ? `${redirectUrl}?grant=${encodeURIComponent(grantCode)}` : redirectUrl
  return h.redirect(withReferenceNumber(request, target)).takeover()
}

/**
 * Handles a failure to resolve the post-submission rule (GAS unreachable or unexpected, no
 * matching rule): a GAS 404 continues, anything else falls back to the default redirect rule.
 *
 * @param {Error & { status?: number }} err - The error thrown during post-submission handling.
 * @param {AnyRequest} request - The Hapi request object.
 * @param {ResponseToolkit} h - The Hapi response toolkit.
 * @param {FormContext} context - The request context containing state and reference data.
 * @param {string} grantId - The grant slug identifying the grant type.
 * @param {string} grantCode - The grant code used in GAS lookups.
 * @param {GrantRedirectRules} [grantRedirectRules] - The redirect rules configuration from metadata.
 * @returns {import('@hapi/hapi').ResponseObject | symbol} A fallback redirect or `h.continue`.
 */
function handlePostSubmissionError(err, request, h, context, grantId, grantCode, grantRedirectRules) {
  if (err.status === statusCodes.notFound) {
    return h.continue
  }

  log(
    LogCodes.SUBMISSION.SUBMISSION_REDIRECT_FAILURE,
    {
      grantType: grantCode,
      referenceNumber: context.referenceNumber,
      errorMessage: err.message
    },
    request
  )

  // Only a SUBMITTED application's rule may start a phase, so the default fallback always names a path.
  const fallbackRule = mapStatusToUrl('default', 'default', grantRedirectRules?.postSubmission ?? [])
  const fallbackUrl = buildRedirectUrl(grantId, /** @type {string} */ (fallbackRule.toPath))

  return request.path === fallbackUrl ? h.continue : h.redirect(fallbackUrl).takeover()
}

/**
 * Builds the values needed for forms status redirect handling.
 *
 * @param {AnyFormRequest} request - The Hapi forms request object.
 * @param {FormContext} context - The request context containing state and reference data.
 * @returns {FormsStatusRedirectContext | undefined} Redirect context when a grant slug is present.
 */
function getFormsStatusRedirectContext(request, context) {
  const grantId = request.params?.slug
  if (!grantId) {
    return undefined
  }

  const metadata =
    /** @type {{ grantRedirectRules?: GrantRedirectRules, allowMultipleApplications?: boolean } | undefined} */ (
      request.app.model?.def?.metadata
    )

  return {
    grantId,
    grantCode: getGrantCode(request),
    previousStatus: /** @type {string | undefined} */ (context.state.applicationStatus),
    grantRedirectRules: metadata?.grantRedirectRules,
    allowMultipleApplications: metadata?.allowMultipleApplications === true
  }
}

/**
 * Applies guards for routes that should only be reachable after submission.
 *
 * @param {AnyFormRequest} request - The Hapi forms request object.
 * @param {ResponseToolkit} h - The Hapi response toolkit.
 * @param {FormContext} context - The request context containing state and reference data.
 * @returns {symbol|import('@hapi/hapi').ResponseObject} h.continue or a guard failure response.
 */
function checkProtectedPageGuard(request, h, context) {
  return checkStateGuards(
    request,
    h,
    context,
    { stateGuards: POST_SUBMISSION_PAGE_STATE_GUARDS },
    { pathScopedOnly: true }
  )
}

/**
 * Handles post-submission redirects and converts failures into the configured fallback redirect.
 *
 * @param {AnyFormRequest} request - The Hapi forms request object.
 * @param {ResponseToolkit} h - The Hapi response toolkit.
 * @param {FormContext} context - The request context containing state and reference data.
 * @param {FormsStatusRedirectContext & { previousStatus: string }} redirectContext - Redirect context with a submitted or reopened status.
 * @returns {Promise<import('@hapi/hapi').ResponseObject | symbol>} A redirect or `h.continue`.
 */
async function handlePostSubmissionWithFallback(request, h, context, redirectContext) {
  const { previousStatus, grantCode, grantRedirectRules, grantId } = redirectContext
  let resolved
  try {
    resolved = await resolvePostSubmissionRule(request, context, previousStatus, grantCode, grantRedirectRules)
  } catch (err) {
    return handlePostSubmissionError(
      /** @type {Error & { status?: number }} */ (err),
      request,
      h,
      context,
      grantId,
      grantCode,
      grantRedirectRules
    )
  }

  // Persisting the transition is outside the fallback: a save that fails (for example a reopen the
  // backend rejects) must reach the error page, not send the user on as if the status had changed.
  return handlePostSubmission(request, h, context, redirectContext, resolved)
}

/**
 * The one-shot marker for a path. It names the application as well (a single-application grant has
 * no ref, so it stays the bare path), so another application's request on the same page cannot spend it.
 *
 * @param {AnyFormRequest} request
 * @param {string} path
 * @returns {string}
 */
function statusChangeMarker(request, path) {
  const referenceNumber = getReferenceNumber(request)
  return referenceNumber ? `${path}?ref=${referenceNumber}` : path
}

/**
 * Consumes the one-shot status-change redirect marker.
 *
 * When a grants-side status change redirects the user to a destination page, a session marker
 * records that destination. On the immediately-following request the marker is cleared; if the user
 * has landed on the recorded destination the pipeline continues without re-evaluating the redirect
 * rules, preventing the newly-current status from bouncing the user off the page the status change
 * sent them to. Any other request simply clears the stale marker and proceeds normally.
 *
 * @param {AnyFormRequest} request - The Hapi forms request object.
 * @param {ResponseToolkit} h - The Hapi response toolkit.
 * @returns {symbol | undefined} `h.continue` when the marker matches the current path, otherwise undefined.
 */
function consumeStatusChangeRedirect(request, h) {
  const statusChangeRedirect = /** @type {string | undefined} */ (request.yar?.get(YarKeys.STATUS_CHANGE_REDIRECT))
  if (!statusChangeRedirect) {
    return undefined
  }

  request.yar.clear(YarKeys.STATUS_CHANGE_REDIRECT)

  return statusChangeRedirect === statusChangeMarker(request, request.path) ? h.continue : undefined
}

/**
 * Determines whether the current request targets the configured journey start
 * page or a page positioned after it in the form definition's ordered pages.
 *
 * The form definition lists pages in journey order, so a page's index is a
 * deterministic position within the journey. Pages before the start page are
 * "off limits"; the start page and any later pages follow the normal
 * forms-engine-plugin navigation rules.
 *
 * @param {AnyFormRequest} request - The Hapi forms request object.
 * @param {string} grantId - The grant slug identifying the grant type.
 * @param {string} startPath - The configured journey start page path (e.g. `/claim`).
 * @returns {boolean} `true` when the request is for the start page or a later page.
 */
function isAtOrAfterJourneyStartPage(request, grantId, startPath) {
  const pages = /** @type {{ path?: string }[]} */ (request.app.model?.def?.pages ?? [])

  const startIndex = pages.findIndex((page) => page.path === startPath)
  const currentIndex = pages.findIndex((page) => page.path && buildRedirectUrl(grantId, page.path) === request.path)

  if (startIndex === -1 || currentIndex === -1) {
    return false
  }

  return currentIndex >= startIndex
}

/**
 * Reads the current GAS status of a submitted application or claim.
 *
 * Any failure (GAS unavailable, application not found, malformed response) is
 * swallowed and reported as `undefined`, so the caller falls back to deterministic
 * navigation (claim journey) or leaves the stored state alone (applications
 * selector) instead of guessing a transition.
 *
 * @param {AnyRequest} request - The Hapi request object.
 * @param {string} grantCode - The grant code used to fetch status from GAS.
 * @param {string} clientRef - The client reference number used in the GAS lookup.
 * @param {Record<string, unknown>} [retryConfig] - Overrides for the GAS client's retry mechanism.
 * @returns {Promise<string | undefined>} The GAS status, or `undefined` when it could not be resolved.
 */
export async function readGasApplicationStatus(request, grantCode, clientRef, retryConfig) {
  try {
    const response = await getApplicationStatus(grantCode, clientRef.toLowerCase(), request, retryConfig)
    const { status } = await response.json()
    return status
  } catch {
    return undefined
  }
}

/**
 * Detects a returning claim window for an application whose current claim has
 * already been submitted (CLAIM_SUBMITTED).
 *
 * A grant application can be claimed against more than once. After a claim is
 * submitted, GAS eventually moves back to `STATUS_AWAITING_CLAIM` to signal that
 * the next claim can begin. Unlike the in-progress claim navigation
 * (CLAIM_STARTED), which stays deterministic and GAS-free, this is the one point
 * where a GAS lookup is required, so it is scoped to CLAIM_SUBMITTED only.
 *
 * When a configured rule maps the live GAS status to a *different* Grants UI
 * status (e.g. CLAIM_SUBMITTED -> CLAIM_STARTED) the new status is persisted
 * through Grants UI Backend and the user is handed into the fresh claim journey
 * via a one-shot status-change redirect. Otherwise `undefined` is returned so
 * the caller falls back to normal claim navigation.
 *
 * @param {AnyFormRequest} request - The Hapi forms request object.
 * @param {ResponseToolkit} h - The Hapi response toolkit.
 * @param {FormContext} context - The request context containing state and reference data.
 * @param {FormsStatusRedirectContext} redirectContext - Redirect context when a grant slug is present.
 * @returns {Promise<import('@hapi/hapi').ResponseObject | symbol | undefined>} A redirect/`h.continue` when a new claim window opens, otherwise `undefined`.
 */
async function handleReturningClaimWindow(request, h, context, redirectContext) {
  const { grantId, grantCode, grantRedirectRules } = redirectContext
  const postSubmissionRules = grantRedirectRules?.postSubmission ?? []

  const clientRef = resolveGasClientReference(request, ApplicationStatus.CLAIM_SUBMITTED, context)
  const gasStatus = await readGasApplicationStatus(request, grantCode, clientRef)
  if (gasStatus === undefined) {
    return undefined
  }

  /** @type {{ toGrantsStatus: string, toPath: string }} */
  let rule
  try {
    // Claim rules never start a phase (only a SUBMITTED application's rule may), so they name a status and a path.
    rule = /** @type {{ toGrantsStatus: string, toPath: string }} */ (
      mapStatusToUrl(ApplicationStatus.CLAIM_SUBMITTED, gasStatus, postSubmissionRules)
    )
  } catch {
    return undefined
  }

  const isStatusChange = rule.toGrantsStatus !== ApplicationStatus.CLAIM_SUBMITTED
  if (!isStatusChange) {
    return undefined
  }

  await persistStatus(request, rule.toGrantsStatus, ApplicationStatus.CLAIM_SUBMITTED, context.state)

  request.yar.set(
    YarKeys.GRANT_APPLICATION_CONTEXT,
    buildGrantApplicationContext(request, grantCode, getGrantVersion(request), clientRef)
  )

  const redirectUrl = buildRedirectUrl(grantId, rule.toPath)
  if (request.path === redirectUrl) {
    return h.continue
  }

  // Record the one-shot navigation so the immediately-following request (now
  // CLAIM_STARTED) does not re-evaluate the steady-state rule and bounce the
  // user off the fresh claim start page.
  request.yar.set(YarKeys.STATUS_CHANGE_REDIRECT, statusChangeMarker(request, redirectUrl))
  return h.redirect(redirectUrl).takeover()
}

/**
 * Resolves deterministic navigation for a claim journey status.
 *
 * The configured claim start page (e.g. `/claim`) is treated as the journey's
 * start page: requests for earlier pages (including the submitted-application
 * `/confirmation` page) are redirected to it, while the start page and any pages
 * after it follow the normal forms-engine-plugin navigation rules. Claim
 * statuses are steady state (toGrantsStatus === fromGrantsStatus), so the
 * destination is resolved from configuration without calling GAS, keeping this
 * decision deterministic and side-effect-light.
 *
 * @param {AnyFormRequest} request - The Hapi forms request object.
 * @param {ResponseToolkit} h - The Hapi response toolkit.
 * @param {FormsStatusRedirectContext} redirectContext - Redirect context when a grant slug is present.
 * @param {string} previousStatus - A claim journey status (CLAIM_STARTED or CLAIM_SUBMITTED).
 * @param {RedirectRule[]} postSubmissionRules - The configured post-submission redirect rules.
 * @returns {import('@hapi/hapi').ResponseObject | symbol} A redirect or `h.continue`.
 */
function navigateClaimJourney(request, h, redirectContext, previousStatus, postSubmissionRules) {
  const { grantId } = redirectContext

  let startRule
  try {
    startRule = mapStatusToUrl(previousStatus, 'default', postSubmissionRules)
  } catch {
    // No configured claim rule for this status; leave navigation to the plugin.
    return h.continue
  }

  // Claim rules never start a phase (only a SUBMITTED application's rule may), so they name a path.
  const startPath = /** @type {string} */ (startRule.toPath)

  if (isAtOrAfterJourneyStartPage(request, grantId, startPath)) {
    return h.continue
  }

  const redirectUrl = buildRedirectUrl(grantId, startPath)
  return request.path === redirectUrl ? h.continue : h.redirect(redirectUrl).takeover()
}

/**
 * Handles navigation for claim journeys.
 *
 * In-progress claims (CLAIM_STARTED) navigate deterministically without calling
 * GAS. A submitted claim (CLAIM_SUBMITTED) additionally consults GAS once so it
 * can detect a move back to `STATUS_AWAITING_CLAIM` and open the next claim
 * window for 2nd and subsequent claims; when no new window is open it falls back
 * to the same deterministic navigation.
 *
 * @param {AnyFormRequest} request - The Hapi forms request object.
 * @param {ResponseToolkit} h - The Hapi response toolkit.
 * @param {FormContext} context - The request context containing state and reference data.
 * @param {FormsStatusRedirectContext} redirectContext - Redirect context when a grant slug is present.
 * @param {string} previousStatus - A claim journey status (CLAIM_STARTED or CLAIM_SUBMITTED).
 * @returns {Promise<import('@hapi/hapi').ResponseObject | symbol>} A redirect or `h.continue`.
 */
async function claimJourneyRedirect(request, h, context, redirectContext, previousStatus) {
  const { grantRedirectRules } = redirectContext

  const statusChangeRedirect = consumeStatusChangeRedirect(request, h)
  if (statusChangeRedirect) {
    return statusChangeRedirect
  }

  const currentPath = request.params?.path
  const currentPathIsExcluded = Boolean(currentPath && grantRedirectRules?.excludedPaths?.includes(currentPath))
  if (currentPathIsExcluded) {
    return h.continue
  }

  const postSubmissionRules = grantRedirectRules?.postSubmission ?? []
  if (!postSubmissionRules.length) {
    return h.continue
  }

  // A submitted claim is the only claim state that consults GAS: a move back to
  // STATUS_AWAITING_CLAIM opens the next claim window (2nd and subsequent claims).
  if (previousStatus === ApplicationStatus.CLAIM_SUBMITTED) {
    const returningClaimRedirect = await handleReturningClaimWindow(request, h, context, redirectContext)
    if (returningClaimRedirect) {
      return returningClaimRedirect
    }
  }

  return navigateClaimJourney(request, h, redirectContext, previousStatus, postSubmissionRules)
}

/**
 * Runs the forms status redirect decision tree once request context is available.
 *
 * @param {AnyFormRequest} request - The Hapi forms request object.
 * @param {ResponseToolkit} h - The Hapi response toolkit.
 * @param {FormContext} context - The request context containing state and reference data.
 * @param {FormsStatusRedirectContext | undefined} redirectContext - Redirect context when a grant slug is present.
 * @returns {Promise<import('@hapi/hapi').ResponseObject | symbol>} A redirect or `h.continue`.
 */
async function handleFormsStatusRedirect(request, h, context, redirectContext) {
  if (!redirectContext) {
    return h.continue
  }

  const { previousStatus, grantRedirectRules } = redirectContext

  // Claim journeys treat the configured claim start page (e.g. /claim) as the journey's
  // start page. This runs before the SUBMITTED-oriented protected-page guard so that,
  // for example, /confirmation is redirected to /claim rather than being forbidden.
  if (isClaimJourneyStatus(previousStatus)) {
    return claimJourneyRedirect(request, h, context, redirectContext, previousStatus)
  }

  const protectedPageGuard = checkProtectedPageGuard(request, h, context)
  const protectedPageGuardProducedResponse = protectedPageGuard !== h.continue // NOSONAR S2159
  if (protectedPageGuardProducedResponse) {
    return protectedPageGuard
  }

  const statusChangeRedirect = consumeStatusChangeRedirect(request, h)
  if (statusChangeRedirect) {
    return statusChangeRedirect
  }

  /** Don't redirect if page is listed in the grant config excludedPaths
   * or if the request is from within the grant pages (e.g. user refreshing the page or navigating using the back button)
   * or check details changes are pending
   * NOTE: Some older OS versions and browsers don't support sec-fetch-site header, so the isWithinGrantPages check is
   * not 100% reliable, but it provides an additional layer of protection against redirect loops while still allowing
   * the excludedPaths configuration to work as intended for most users.
   * isWithinGrantPages is intentionally NOT applied when the application is already submitted: there is no
   * in-progress journey to protect from redirect loops, so the post-submission redirect must always run.
   * A grant allowing multiple applications still never opens a withdrawn application on these pages.
   */
  if (shouldSkipFormsStatusRedirect(request, context, grantRedirectRules)) {
    return excludedPageWithdrawalRedirect(request, h, context, redirectContext)
  }

  if (shouldHandlePreSubmission(previousStatus)) {
    return preSubmissionRedirect(request, h, context)
  }

  if (!shouldHandlePostSubmission(previousStatus)) {
    return h.continue
  }

  return handlePostSubmissionWithFallback(request, h, context, {
    ...redirectContext,
    previousStatus
  })
}

/**
 * Main redirect for handling form status transitions.
 *
 * @param {import('../types.js').PipelineRequest & AnyFormRequest} request - Hapi request object (extended to include app.model)
 * @param {ResponseToolkit} h - Hapi response toolkit
 * @param {FormContext} context - Current page context including form state and reference number
 * @returns {Promise<import('@hapi/hapi').ResponseObject | any>} Hapi response or continue symbol
 */
export const formsStatusRedirect = async (request, h, context) =>
  handleFormsStatusRedirect(request, h, context, getFormsStatusRedirectContext(request, context))

/**
 * Resolves which client reference number should be used when calling GAS.
 *
 * When an application has been reopened, Grants UI stores the previous
 * reference number so GAS can still identify the original submission.
 * In this case, the previous reference number should be used when querying
 * GAS until a new submission occurs.
 *
 * In all other scenarios the current reference number is used.
 *
 * @param {string} previousStatus - The last known Grants UI application status.
 * @param {FormContext} context - The request context containing reference information.
 *
 * @returns {string} The client reference number that should be used when calling GAS.
 */

export function resolveClientReference(previousStatus, context) {
  if (previousStatus === ApplicationStatus.REOPENED && context.state?.previousReferenceNumber) {
    return /** @type {string} */ (context.state.previousReferenceNumber)
  }

  return context.referenceNumber
}

/**
 * The client reference GAS knows the request's application by. A phase application is part of its default-phase
 * application in GAS, so GAS is read by that application's reference; any other application by the reference
 * {@link resolveClientReference} gives.
 *
 * @param {AnyRequest} request - The Hapi request object.
 * @param {string} previousStatus - The last known Grants UI application status.
 * @param {FormContext} context - The request context containing reference information.
 * @returns {string}
 */
function resolveGasClientReference(request, previousStatus, context) {
  return getPhaseApplication(request)?.originalApplicationRef ?? resolveClientReference(previousStatus, context)
}

/**
 * @typedef {object} StateGuard
 * @property {string} stateKey - Dot-delimited path into form state that must be present.
 * @property {string[]} [allowedPaths] - Paths exempt from the guard when the state key is missing.
 * @property {string[]} [paths] - Paths where the guard applies. If omitted, the guard applies to every path.
 * @property {unknown} [expectedValue] - Exact state value required when the key is present.
 * @property {string} redirectTo - Path to redirect to when the required state is missing.
 * @property {'redirect' | 'forbidden'} [failure] - Failure response type. Defaults to redirect.
 * @property {string} [message] - Error message for forbidden failures.
 */

/**
 * @typedef {object} StateGuardOptions
 * @property {boolean} [pathScopedOnly] - When true, skip guards without explicit paths.
 */

/**
 * @typedef {object} GrantRedirectRules
 * @property {string[]} [excludedPaths] - Paths excluded from redirect handling, apart from the withdrawal check of a grant allowing multiple applications.
 * @property {RedirectRule[]} [preSubmission] - Redirect rules applied before submission.
 * @property {RedirectRule[]} [postSubmission] - Redirect rules applied after submission.
 * @property {StateGuard[]} [stateGuards] - State guard rules enforced before redirects.
 */

/**
 * @typedef {object} FormsStatusRedirectContext
 * @property {string} grantId - The grant slug identifying the grant type.
 * @property {string} grantCode - The grant code used in GAS lookups.
 * @property {string | undefined} previousStatus - The previous application status stored in state.
 * @property {GrantRedirectRules | undefined} grantRedirectRules - Redirect rules from the form metadata.
 * @property {boolean} allowMultipleApplications - Whether the grant lets a business hold several applications.
 */

/**
 * @import { AnyRequest, AnyFormRequest, FormContext, FormSubmissionState } from '@defra/forms-engine-plugin/engine/types.js'
 * @import { ResponseToolkit } from '@hapi/hapi'
 */
