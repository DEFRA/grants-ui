import { getPage } from '@defra/forms-engine-plugin/engine/helpers.js'
import { evaluateCondition, getTaskListConfig, getTaskRule, hasTaskListRules } from './task-list-config.js'
import { canAccessTaskPage, getTaskProgress, isTaskListCheckpoint } from './task-list.helper.js'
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

  Reflect.set(model, 'pageStateIsInvalid', (context, page) => {
    if (!skippedPaths?.has(page.path)) {
      return checkPageState(context, page)
    }

    const errors = []
    if (checkPageState({ ...context, errors }, page)) {
      resetInvalidEvaluationValues(page, context.evaluationState, errors)
      for (const { name } of errors) {
        delete context.relevantState[name]
      }
    }
    return false
  })

  model.getFormContext = (request, state, errors) => {
    if (!conditionsInstalled) {
      installTaskConditions(model, config)
      conditionsInstalled = true
    }

    const currentPage = getPage(model, request)
    const { pageDef } = currentPage
    const resume = getRepeatTaskResume(model, state)
    const checksAccess = pageDef.section || isTaskListCheckpoint(pageDef)
    if (!checksAccess && !resume) {
      return getFormContext(request, state, errors)
    }

    // Check persisted answers before the engine merges the current POST payload.
    const progress = getTaskProgress(model.def, model, state, config)
    const { tasks } = progress
    const task = tasks.get(pageDef.section)
    const entry = task?.pages.find(({ page }) => page === pageDef)
    const available = !checksAccess || canAccessTaskPage(progress, pageDef)

    // The engine copies pending input into the request before the request
    // pipeline runs and may redirect to that repeat item before saving a POST.
    // Only offer to resume an accessible item, and let edits on other pages save.
    const suppressResume =
      resume &&
      (!canAccessTaskPage(progress, resume.page) ||
        (request.method === 'post' && request.url.pathname !== resume.resumeUrl))
    const contextState = suppressResume ? deferRepeatTaskResume(request, state) : state

    // The engine builds and validates context synchronously. Waive validation of
    // unfinished peers for this walk only so a user can answer this page first.
    // The normal whole-journey validation still runs for Check answers and submission.
    const previousSkippedPaths = skippedPaths
    skippedPaths =
      available && task && !isTaskListCheckpoint(pageDef) ? getUnfinishedPeers(tasks, task, entry) : undefined
    try {
      const contextRequest =
        !available && request.payload ? Object.create(request, { payload: { value: undefined } }) : request
      const context = getFormContext(contextRequest, contextState, errors)
      if (!available && !context.isForceAccess) {
        blockedContexts.set(context, currentPage.getHref(taskListPath))
      }
      return context
    } finally {
      skippedPaths = previousSkippedPaths
    }
  }
}

function installTaskConditions(model, config) {
  for (const page of model.pages) {
    const section =
      page.pageDef.section ??
      (page.pageDef.controller === 'TerminalPageController' ? (page.section?.id ?? page.section?.name) : undefined)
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

function getUnfinishedPeers(tasks, task, entry) {
  const paths = new Set()
  for (const peer of tasks.values()) {
    if (peer !== task && peer.group === task.group) {
      for (const page of peer.pages) {
        if (page.completed === false) {
          paths.add(page.page.path)
        }
      }
    }
  }
  for (const page of task.pages) {
    if (page !== entry && page.group === entry?.group && page.completed === false) {
      paths.add(page.page.path)
    }
  }
  return paths
}

export function getBlockedTaskPageRedirect(context) {
  return blockedContexts.get(context)
}
