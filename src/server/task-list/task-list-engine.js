import { getPage } from '@defra/forms-engine-plugin/engine/helpers.js'
import { evaluateCondition, getTaskListConfig, getTaskRule, hasTaskListRules } from './task-list-config.js'
import { canAccessTaskPage, getTaskProgress, getTaskSection, isTaskListCheckpoint } from './task-list-progress.js'
import { resetInvalidEvaluationValues } from './task-list-validation.js'
import { deferRepeatTaskResume, getRepeatTaskResume } from './task-list-repeat-resume.js'

const blockedContexts = new WeakMap()
const configuredModels = new WeakSet()

/**
 * Integrates task rules with the engine before it calculates relevant pages,
 * validates previous answers and resolves the requested page.
 * @param {import('@defra/forms-engine-plugin/engine/models/index.js').FormModel} model
 * @param {string} taskListPath
 */
export function enableTaskListRules(model, taskListPath) {
  const config = getTaskListConfig(model.def, taskListPath)
  if (model.engine !== 'V2' || !hasTaskListRules(config) || configuredModels.has(model)) {
    return
  }
  configuredModels.add(model)

  const getFormContext = model.getFormContext.bind(model)
  const makeFilteredSchema = model.makeFilteredSchema.bind(model)
  // This hook runs before schema validation and can stop the engine's page
  // walk at an invalid selection. Apply the same exception to independent
  // peers here as in the filtered schema below.
  const checkPageState = Reflect.get(model, 'pageStateIsInvalid').bind(model)
  let conditionsInstalled = false
  let skippedPaths

  model.makeFilteredSchema = (pages) =>
    makeFilteredSchema(skippedPaths ? pages.filter(({ path }) => !skippedPaths.has(path)) : pages)

  Reflect.set(model, 'pageStateIsInvalid', (context, page, translator) => {
    if (!skippedPaths?.has(page.path)) {
      return checkPageState(context, page, translator)
    }

    const errors = []
    if (checkPageState({ ...context, errors }, page, translator)) {
      resetInvalidEvaluationValues(page, context.evaluationState, errors)
      for (const { name } of errors) {
        delete context.relevantState[name]
      }
    }
    return false
  })

  model.getFormContext = (request, state, errors, translator) => {
    if (!conditionsInstalled) {
      installTaskConditions(model, config)
      conditionsInstalled = true
    }

    const currentPage = getPage(model, request)
    const { pageDef } = currentPage
    const resume = getRepeatTaskResume(model, state)
    if (!needsTaskProgress(pageDef, resume)) {
      return getFormContext(request, state, errors, translator)
    }

    // Check persisted answers before the engine merges the current POST payload.
    const progress = getTaskProgress(model.def, model, state, config)
    const taskPage = progress.terminalSources.get(pageDef.path) ?? pageDef
    const available = !hasTaskPrerequisites(taskPage) || canAccessTaskPage(progress, taskPage)
    const contextState = shouldDeferRepeatResume(progress, request, resume)
      ? deferRepeatTaskResume(request, state)
      : state

    // The engine builds and validates context synchronously. Waive validation of
    // unfinished peers for this walk only so a user can answer this page first
    // or see the terminal page reached from it.
    // The normal whole-journey validation still runs for Check answers and submission.
    const previousSkippedPaths = skippedPaths
    skippedPaths = getSkippedPaths(progress, taskPage, available)
    try {
      const contextRequest = getContextRequest(request, available)
      const context = getFormContext(contextRequest, contextState, errors, translator)
      if (!available && !context.isForceAccess) {
        blockedContexts.set(context, currentPage.getHref(taskListPath))
      }
      return context
    } finally {
      skippedPaths = previousSkippedPaths
    }
  }
}

function hasTaskPrerequisites(pageDef) {
  return pageDef.section || isTaskListCheckpoint(pageDef)
}

function needsTaskProgress(pageDef, resume) {
  return resume || hasTaskPrerequisites(pageDef) || pageDef.controller === 'TerminalPageController'
}

function getContextRequest(request, available) {
  // eslint-disable-next-line sonarjs/no-undefined-assignment -- The forms engine defaults an undefined payload to {} and skips payload validation.
  return !available && request.payload ? Object.create(request, { payload: { value: undefined } }) : request
}

function shouldDeferRepeatResume(progress, request, resume) {
  // The engine copies pending input before the request pipeline runs and can
  // redirect to the repeat item before saving a POST from another page.
  return (
    resume &&
    (!canAccessTaskPage(progress, resume.page) ||
      (request.method === 'post' && request.url.pathname !== resume.resumeUrl))
  )
}

function installTaskConditions(model, config) {
  let precedingSection
  for (const page of model.pages) {
    const { pageDef } = page
    const section = getTaskSection(pageDef, precedingSection)
    precedingSection = section
    const taskCondition = getTaskRule(config, section)?.condition
    if (taskCondition) {
      const { condition } = page
      page.condition = {
        ...model.conditions[taskCondition],
        fn: (state) => evaluateCondition(model, taskCondition, state) && (!condition || condition.fn(state))
      }
    }
  }
}

function getSkippedPaths({ tasks }, pageDef, available) {
  const task = tasks.get(pageDef.section)
  if (!available || !task || isTaskListCheckpoint(pageDef)) {
    return undefined
  }

  const entry = task.pages.find(({ page }) => page.path === pageDef.path)
  const peerTaskPages = [...tasks.values()]
    .filter((peer) => peer !== task && peer.group === task.group)
    .flatMap((peer) => peer.pages)
  const peerPages = task.pages.filter((page) => page !== entry && page.group === entry?.group)

  return new Set(
    [...peerTaskPages, ...peerPages].filter(({ completed }) => completed === false).map(({ page }) => page.path)
  )
}

export function getBlockedTaskPageRedirect(context) {
  return blockedContexts.get(context)
}
