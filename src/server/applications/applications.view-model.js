import { TagClasses } from '../common/constants/tag-classes.js'
import { ApplicationStatus } from '../common/constants/application-status.js'
import { startPhasePath } from '../common/constants/applications-path.js'
import { isApplicationWindowOpen } from '../common/helpers/application-window.js'
import { findRedirectRule, isWithdrawal } from '../common/request-pipeline/redirects/forms-status-redirect.js'
import agreements from '~/src/config/agreements.js'
import { buildFeedbackSurveyUrl } from '../common/helpers/feedback-survey.js'
import { renderConfigurableHtml } from '../common/helpers/render-configurable-html.js'
import { buildNavigation } from '~/src/config/nunjucks/context/build-navigation.js'
import { choosePhaseDestination, isDefaultPhaseApplication, listPhaseApplications } from './phase-destination.js'

const SUBMITTED_ROW = {
  statusText: 'Submitted',
  statusClasses: TagClasses.GREEN,
  actionText: 'View application',
  showsSubmittedAt: true
}
const CLAIM_ROW = { ...SUBMITTED_ROW, actionText: 'View claim' }
const RETURNED_ROW = {
  statusText: 'Returned for amendments',
  statusClasses: TagClasses.YELLOW,
  actionText: 'Continue application',
  showsSubmittedAt: false
}
const DRAFT_ROW = { ...RETURNED_ROW, statusText: 'Draft', statusClasses: TagClasses.BLUE }
const WITHDRAWN_ROW = {
  statusText: 'Withdrawn',
  statusClasses: TagClasses.GREY,
  actionText: null,
  showsSubmittedAt: true
}

/** How a row reads for each application status; any other status is a draft. */
const ROW_BY_STATUS = {
  [ApplicationStatus.SUBMITTED]: SUBMITTED_ROW,
  [ApplicationStatus.CLAIM_STARTED]: CLAIM_ROW,
  [ApplicationStatus.CLAIM_SUBMITTED]: CLAIM_ROW,
  [ApplicationStatus.REOPENED]: RETURNED_ROW
}

/**
 * The selector's rows: one per default-phase application with a reference, with the post-submission rule its GAS
 * status matches and where its action leads. Its phase applications are not rows of their own.
 * @param {ApplicationSummary[]} applications - Every application the business holds for the grant
 * @param {{ gasStatuses?: Map<string, string>, postSubmissionRules?: Map<string, ApplicationRules> }} [gas] - GAS
 *   status and the post-submission rules each default-phase application answers to, both by reference, so a
 *   submitted application GAS has returned for amendments shows as returned and one GAS has withdrawn shows as
 *   withdrawn
 * @returns {ApplicationRow[]}
 */
export function buildSelectorRows(applications, { gasStatuses = new Map(), postSubmissionRules = new Map() } = {}) {
  return applications
    .filter(
      (application) =>
        isDefaultPhaseApplication(application) &&
        typeof application.applicationRef === 'string' &&
        application.applicationRef.trim().length > 0
    )
    .map((application) => {
      const { rules, ownMajor = false } = postSubmissionRules.get(application.applicationRef) ?? {}
      // Only the application's own major's rules, the ones the status redirect applies when it is opened, give a
      // verdict here. A fallback to another major's rules reads like an unread GAS status: the redirect decides.
      const gasRule = ownMajor ? matchedGasPostSubmissionRule(application, gasStatuses, rules) : undefined
      const phaseApplications = listPhaseApplications(applications, application.applicationRef)
      return { application, gasRule, destination: choosePhaseDestination(application, phaseApplications, gasRule) }
    })
}

/**
 * The codes of the phases the rows' actions name; a phase may appear more than once.
 * @param {ApplicationRow[]} rows
 * @returns {string[]}
 */
export function listPhasesToName(rows) {
  return rows.flatMap(({ destination }) =>
    destination.kind === 'default' ? [] : [getDestinationPhaseCode(destination)]
  )
}

/**
 * @param {any} request
 * @param {any} definition
 * @param {ApplicationRow[]} rows - As {@link buildSelectorRows} lists them
 * @param {Map<string, string>} [phaseNames] - Name by phase, for the rows' phase actions; a phase without one is
 *   named by the phase itself
 */
export function buildApplicationsViewModel(request, definition, rows, phaseNames = new Map()) {
  const schemeName = definition.metadata?.shortName ?? definition.name
  const { title, content } = definition.metadata?.applicationsPage ?? {}
  const configuredTitle = typeof title === 'string' ? title.trim() : ''
  const html = typeof content === 'string' ? content : content?.html
  const slug = request.params.slug

  return {
    pageTitle: configuredTitle || `Manage your ${schemeName} applications`,
    applicationsContentHtml: typeof html === 'string' && html.trim() ? renderConfigurableHtml(html, slug) : undefined,
    schemeName,
    serviceName: schemeName,
    serviceUrl: `/${slug}`,
    navigation: buildNavigation(request, definition.metadata),
    supportEmail: definition.metadata?.supportEmail ?? 'ruralpayments@defra.gov.uk',
    feedbackSurveyUrl: buildFeedbackSurveyUrl(request, definition.metadata),
    slug,
    canStartApplication: isApplicationWindowOpen(request, definition),
    applications: rows.map(({ application, gasRule, destination }) => {
      // Status and dates are always the default-phase application's own; only the action follows the destination.
      const row = rowFor(application, gasRule)
      return {
        ...application,
        referenceNumber: application.applicationRef,
        submittedAt: row.showsSubmittedAt ? application.submittedAt : null,
        statusText: row.statusText,
        statusClasses: row.statusClasses,
        ...(destination.kind === 'default'
          ? defaultPhaseAction(slug, application, gasRule, row.actionText)
          : phaseAction(slug, application, destination, phaseNames))
      }
    })
  }
}

/**
 * The action of a row whose destination is the default phase: none for a withdrawn application, else a link.
 * @param {string} slug
 * @param {ApplicationSummary} application
 * @param {RedirectRule | undefined} gasRule
 * @param {string | null} actionText
 * @returns {RowAction}
 */
function defaultPhaseAction(slug, application, gasRule, actionText) {
  return {
    actionText,
    href: actionText ? applicationHref(slug, application.applicationRef, staysSubmittedInJourney(gasRule)) : null,
    startPhaseAction: null
  }
}

/**
 * The action of a row whose destination is a phase: starting it is a form posting to the selector, never a link,
 * so that nothing is created on a GET; any other phase destination links to that phase application.
 * @param {string} slug
 * @param {ApplicationSummary} application - The default-phase application
 * @param {Exclude<PhaseDestination, { kind: 'default' }>} destination
 * @param {Map<string, string>} phaseNames
 * @returns {RowAction}
 */
function phaseAction(slug, application, destination, phaseNames) {
  const phaseCode = getDestinationPhaseCode(destination)
  const phaseName = phaseNames.get(phaseCode) ?? phaseCode
  if (destination.kind === 'start') {
    return {
      actionText: `Start ${phaseName}`,
      href: null,
      startPhaseAction: startPhasePath(slug, application.applicationRef)
    }
  }
  return {
    actionText: `${destination.kind === 'continue' ? 'Continue' : 'View'} ${phaseName}`,
    href: applicationHref(slug, destination.application.applicationRef, false),
    startPhaseAction: null
  }
}

/**
 * The phase a destination other than the default phase leads to.
 * @param {Exclude<PhaseDestination, { kind: 'default' }>} destination
 * @returns {string}
 */
function getDestinationPhaseCode(destination) {
  // A phase application always has a phase: that is what keeps it out of the default phase.
  return destination.kind === 'start'
    ? destination.phaseCode
    : /** @type {string} */ (destination.application.phaseCode)
}

/**
 * How an application reads. GAS has the last word on a submitted one: a rule clearing it shows it as withdrawn,
 * a rule reopening it as returned for amendments.
 * @param {ApplicationSummary} application @param {RedirectRule | undefined} gasRule
 */
function rowFor(application, gasRule) {
  if (isWithdrawal(application.applicationStatus ?? undefined, gasRule)) {
    return WITHDRAWN_ROW
  }
  if (gasRule?.toGrantsStatus === ApplicationStatus.REOPENED) {
    return RETURNED_ROW
  }
  return ROW_BY_STATUS[application.applicationStatus ?? ''] ?? DRAFT_ROW
}

/**
 * Row link. Only an application GAS confirms is still simply submitted opens as its print view (a page the grant
 * excludes from the status redirect); every other row goes to the grant root and the status redirect decides.
 * @param {string} slug @param {string} applicationRef @param {boolean} viewsPrintPage
 */
function applicationHref(slug, applicationRef, viewsPrintPage) {
  return `/${slug}${viewsPrintPage ? '/print-submitted-application' : ''}?ref=${encodeURIComponent(applicationRef)}`
}

/**
 * Whether the matched rule keeps a submitted application SUBMITTED inside the journey:
 * not returned, not withdrawn, not handed to the agreements service.
 * @param {RedirectRule | undefined} rule
 */
function staysSubmittedInJourney(rule) {
  return rule?.toGrantsStatus === ApplicationStatus.SUBMITTED && rule.toPath !== agreements.get('baseUrl')
}

/**
 * The post-submission rule a submitted application's GAS status matches under the given rules;
 * undefined when the application is not submitted or GAS could not be read.
 * @param {ApplicationSummary} application @param {Map<string, string>} gasStatuses
 * @param {RedirectRule[] | undefined} rules
 * @returns {RedirectRule | undefined}
 */
function matchedGasPostSubmissionRule(application, gasStatuses, rules) {
  if (application.applicationStatus !== ApplicationStatus.SUBMITTED) {
    return undefined
  }
  const gasStatus = gasStatuses.get(application.applicationRef)
  return gasStatus === undefined ? undefined : findRedirectRule(ApplicationStatus.SUBMITTED, gasStatus, rules)
}

/**
 * A selector row: a default-phase application, the post-submission rule its GAS status matches under its own
 * major's rules, and where its action leads.
 * @typedef {{ application: ApplicationSummary, gasRule: RedirectRule | undefined, destination: PhaseDestination }} ApplicationRow
 * @typedef {{ actionText: string | null, href: string | null, startPhaseAction: string | null }} RowAction - A row's
 *   action: a link (`href`), a form starting a phase (`startPhaseAction`), or none
 * @import { RedirectRule } from '../common/request-pipeline/redirects/forms-status-redirect.js'
 * @import { ApplicationRules } from './services/post-submission-rules.service.js'
 * @import { ApplicationSummary } from '../common/helpers/state/fetch-saved-state-helper.js'
 * @import { PhaseDestination } from './phase-destination.js'
 */
