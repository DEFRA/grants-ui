import { ApplicationStatus } from '../common/constants/application-status.js'
import { isWithdrawal } from '../common/request-pipeline/redirects/forms-status-redirect.js'

/** A phase application in one of these statuses is no longer worked on. */
const FINISHED_STATUSES = new Set([ApplicationStatus.SUBMITTED, ApplicationStatus.CLEARED, ApplicationStatus.PURGED])

/** @type {PhaseDestination} */
const DEFAULT_PHASE_DESTINATION = { kind: 'default' }

/**
 * Where opening a default-phase application leads, in order:
 *
 * 1. GAS has withdrawn it or returned it for amendments: the default phase itself, whatever its phases hold.
 * 2. One of its phase applications is in progress: that phase application.
 * 3. Its post-submission rule starts a phase (`toPhase`): a new application in that phase.
 * 4. It has submitted phase applications: the one submitted most recently.
 * 5. Otherwise: the default phase itself.
 *
 * @param {ApplicationSummary} application - A default-phase application
 * @param {ApplicationSummary[]} phaseApplications - The phase applications started from it
 * @param {RedirectRule | undefined} rule - The post-submission rule its GAS status matches under its own major's rules
 * @returns {PhaseDestination}
 */
export function choosePhaseDestination(application, phaseApplications, rule) {
  const returnedForAmendments = rule?.toGrantsStatus === ApplicationStatus.REOPENED
  if (returnedForAmendments || isWithdrawal(application.applicationStatus ?? undefined, rule)) {
    return DEFAULT_PHASE_DESTINATION
  }

  const inProgress = phaseApplications.find(isInProgress)
  if (inProgress) {
    return { kind: 'continue', application: inProgress }
  }

  if (rule?.toPhase) {
    return { kind: 'start', phaseCode: rule.toPhase }
  }

  const latest = findLatestSubmitted(phaseApplications)
  return latest ? { kind: 'view', application: latest } : DEFAULT_PHASE_DESTINATION
}

/**
 * The phase applications started from a default-phase application. Returning an application for amendments gives
 * it a new reference, so the phase applications started from its old reference are not its own.
 *
 * @param {ApplicationSummary[]} applications - Every application the business holds for the grant
 * @param {string} originalApplicationRef
 * @returns {ApplicationSummary[]}
 */
export function listPhaseApplications(applications, originalApplicationRef) {
  return applications.filter(
    (application) =>
      !isDefaultPhaseApplication(application) && application.originalApplicationRef === originalApplicationRef
  )
}

/**
 * @param {ApplicationSummary} application
 * @returns {boolean}
 */
export function isDefaultPhaseApplication(application) {
  return !application.phaseCode
}

/**
 * Whether a phase application is still being worked on: not yet submitted, cleared or purged.
 * @param {ApplicationSummary} application
 * @returns {boolean}
 */
export function isInProgress(application) {
  return !FINISHED_STATUSES.has(application.applicationStatus ?? '')
}

/**
 * The most recently submitted of the given applications.
 * @param {ApplicationSummary[]} applications
 * @returns {ApplicationSummary | undefined}
 */
export function findLatestSubmitted(applications) {
  return applications
    .filter((application) => application.applicationStatus === ApplicationStatus.SUBMITTED)
    .reduce(
      (/** @type {ApplicationSummary | undefined} */ latest, application) =>
        !latest || getSubmittedTime(application) > getSubmittedTime(latest) ? application : latest,
      undefined
    )
}

/**
 * @param {ApplicationSummary} application
 * @returns {number}
 */
function getSubmittedTime(application) {
  return Date.parse(application.submittedAt ?? '') || 0
}

/**
 * @typedef {{ kind: 'default' }
 *   | { kind: 'continue', application: ApplicationSummary }
 *   | { kind: 'start', phaseCode: string }
 *   | { kind: 'view', application: ApplicationSummary }} PhaseDestination
 */

/**
 * @import { ApplicationSummary } from '../common/helpers/state/fetch-saved-state-helper.js'
 * @import { RedirectRule } from '../common/request-pipeline/redirects/forms-status-redirect.js'
 */
