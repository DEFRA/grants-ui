import { hasAnyItemWithNonEmptyKey } from '../common/utils/objects.js'
import {
  evaluateCondition,
  getTaskListConfig,
  isTaskVisible,
  pageAllowsAnyOrder,
  taskAllowsAnyOrder
} from './task-list-config.js'
import { getInvalidListAnswers, resetInvalidEvaluationValues } from './task-list-validation.js'

const MAP_SELECT_PAGE_CONTROLLER = 'MapSelectPageController'
const REPEAT_PAGE_CONTROLLER = 'RepeatPageController'
const SELECT_ACTIONS_PAGE_CONTROLLERS = new Set(['SelectActionsPageController', 'SelectGroupedActionsPageController'])
const CONFIRM_LAND_AND_ACTIONS_PAGE_CONTROLLER = 'ConfirmLandAndActionsPageController'

/**
 * Engine HiddenField discards its options, so optional components are read from the definition.
 * @param {object} pageDef - The page definition from YAML
 * @returns {Set<string>}
 */
function getOptionalComponentNames(pageDef) {
  return new Set(
    (pageDef.components ?? []).filter(({ options }) => options?.required === false).map(({ name }) => name)
  )
}

/**
 * Gets the names of all required question components on a page
 * @param {object} pageDef - The page definition from YAML
 * @param {object} formModel - The form model
 * @returns {string[]} Array of required component names that hold state
 */
function getPageComponentNames(pageDef, formModel) {
  const page = formModel.pageMap.get(pageDef.path)
  if (!page) {
    return []
  }
  const optionalNames = getOptionalComponentNames(pageDef)
  return page.collection.fields.map((field) => field.name).filter((name) => !optionalNames.has(name))
}

/**
 * A page's extra completion requirement, from the task list configuration
 * by page path. Lets a page depend on state a later, non-task-list page writes.
 * @param {object} pageDef - The page definition
 * @param {object} config - The task list configuration
 * @returns {{ requiresAnyItemWithNonEmptyKey?: { collection: string, key: string } } | undefined}
 */
function getCompletionRequirement(pageDef, config) {
  return config.completionRequirements?.[pageDef.path]
}

/**
 * Whether a page's configured completion requirement (if any) is met by state.
 * @param {object} pageDef - The page definition
 * @param {object} state - The current form state
 * @param {object} config - The task list configuration
 * @returns {boolean}
 */
function isCompletionRequirementMet(pageDef, state, config) {
  const requirement = getCompletionRequirement(pageDef, config)
  const gate = requirement?.requiresAnyItemWithNonEmptyKey
  if (!gate) {
    return true
  }

  return hasAnyItemWithNonEmptyKey(state[gate.collection], gate.key)
}

/**
 * Status for a page with no required question components and no completion requirement.
 * Form definitions can exclude such a page with config.excludeFromTaskCompletion,
 * independently of calculation behaviour. Controller exclusion capabilities are also honoured.
 * Default pages containing only guidance are also excluded. Other custom pages
 * remain outstanding tasks, including Check answers and Declaration.
 * Exclusion says nothing about derived-answer freshness; Check answers checks that separately.
 * @param {object} pageDef - The page definition
 * @param {object} formModel - The resolved form model
 * @returns {boolean | null}
 */
function emptyComponentsStatus(pageDef, formModel) {
  const page = formModel.pageMap.get(pageDef.path)
  const configured = formModel.def?.metadata?.pageConfig?.[pageDef.path]
  const isExcluded =
    configured?.excludeFromTaskCompletion === true ||
    page?.excludeFromTaskCompletion === true ||
    (!pageDef.controller && (pageDef.components?.length ?? 0) > 0)
  return isExcluded ? null : false
}

/**
 * Whether all a page's question components have a value in state.
 * @param {string[]} componentNames - Required component names
 * @param {object} state - The current form state
 * @returns {boolean}
 */
function allComponentsAnswered(componentNames, state) {
  return componentNames.every((name) => {
    // Check if the exact name exists
    const value = state[name]
    if (value !== undefined && value !== null && value !== '') {
      return true
    }

    // Check if any subfield exists (name__subfield pattern)
    return Object.keys(state).some((key) => key.startsWith(`${name}__`))
  })
}

/**
 * Required repeat answers can include compound fields stored as separate keys.
 * State schemas permit null, so check required fields and their children too.
 * @param {object[]} fields - Resolved engine fields
 * @returns {string[]}
 */
function getRequiredRepeatFieldNames(fields) {
  return fields
    .filter((field) => field.options?.required !== false)
    .flatMap((field) => (field.collection ? getRequiredRepeatFieldNames(field.collection.fields) : [field.name]))
}

/**
 * Checks repeat answers in their list, including limits and required fields.
 * @param {object} pageDef - The repeat page definition
 * @param {object} state - The current form state
 * @param {object} formModel - The resolved form model
 * @param {object} config - The task list configuration
 * @returns {boolean | null}
 */
function isRepeatPageCompleted(pageDef, state, formModel, config) {
  const { name } = pageDef.repeat.options
  const page = formModel.pageMap.get(pageDef.path)
  const optionalNames = getOptionalComponentNames(pageDef)
  const componentNames = getRequiredRepeatFieldNames(
    page.collection.fields.filter((field) => !optionalNames.has(field.name))
  )
  const { error } = page.collection.stateSchema.validate({ [name]: state[name] })
  return (
    !error &&
    state[name].every((item) => allComponentsAnswered(componentNames, item)) &&
    isCompletionRequirementMet(pageDef, state, config)
  )
}

function isTaskPageCompleted(pageDef, state, formModel, config) {
  const parcelActionsTaskPages = findParcelActionsTaskPages(pageDef, formModel.def?.pages ?? [])
  if (pageDef.controller === MAP_SELECT_PAGE_CONTROLLER && parcelActionsTaskPages) {
    return hasSavedLandParcelActions(state)
  }

  if (pageDef.controller === REPEAT_PAGE_CONTROLLER) {
    return isRepeatPageCompleted(pageDef, state, formModel, config)
  }

  const componentNames = getPageComponentNames(pageDef, formModel)

  if (componentNames.length === 0 && !getCompletionRequirement(pageDef, config)) {
    return emptyComponentsStatus(pageDef, formModel)
  }

  return allComponentsAnswered(componentNames, state) && isCompletionRequirementMet(pageDef, state, config)
}

/**
 * Checks whether at least one land parcel has saved actions.
 * @param {object} state - Current form state
 * @returns {boolean} True when any land parcel has a non-empty actions object
 */
function hasSavedLandParcelActions(state) {
  return Object.values(state?.landParcels ?? {}).some((parcel) => {
    const actions = /** @type {{ actionsObj?: unknown }} */ (parcel)?.actionsObj
    return Boolean(actions) && typeof actions === 'object' && Object.keys(/** @type {object} */ (actions)).length > 0
  })
}

/**
 * Finds the map, action-selection and confirmation pages that make up a parcel-actions task.
 * The search stops at the next section so unrelated land pages later in the journey cannot
 * be treated as part of the task.
 * @param {object} pageDef - Page that may belong to the parcel-actions task
 * @param {object[]} pages - Ordered form page definitions
 * @returns {{ mapPage: object, actionsPage: object, confirmPage: object } | null}
 */
export function findParcelActionsTaskPages(pageDef, pages) {
  for (let mapIndex = 0; mapIndex < pages.length; mapIndex++) {
    const mapPage = pages[mapIndex]
    if (mapPage.controller !== MAP_SELECT_PAGE_CONTROLLER || !mapPage.section) {
      continue
    }

    const laterPages = pages.slice(mapIndex + 1)
    const nextSectionOffset = laterPages.findIndex((page) => page.section && page.section !== mapPage.section)
    const taskPages = nextSectionOffset === -1 ? laterPages : laterPages.slice(0, nextSectionOffset)
    const actionsIndex = taskPages.findIndex((page) => SELECT_ACTIONS_PAGE_CONTROLLERS.has(page.controller))
    if (actionsIndex !== -1) {
      const actionsPage = taskPages[actionsIndex]
      const confirmPage = taskPages
        .slice(actionsIndex + 1)
        .find((page) => page.controller === CONFIRM_LAND_AND_ACTIONS_PAGE_CONTROLLER)

      if (confirmPage && [mapPage, actionsPage, confirmPage].some((page) => page.path === pageDef.path)) {
        return { mapPage, actionsPage, confirmPage }
      }
    }
  }

  return null
}

/**
 * Resolves the entry point for a task page.
 *
 * A parcel-actions task starts on its map page when no actions have been saved.
 * Once at least one parcel has actions, its task-list link opens the later
 * land-and-actions confirmation page. This is limited to definitions containing
 * the complete map -> actions -> confirmation page sequence, so other map tasks
 * retain their configured path.
 * @param {object} pageDef - Task page definition
 * @param {object} state - Current form state
 * @param {object} formModel - Resolved form model
 * @returns {string} Path the task-list item should link to
 */
export function resolveTaskPagePath(pageDef, state, formModel) {
  if (pageDef.controller !== MAP_SELECT_PAGE_CONTROLLER || !hasSavedLandParcelActions(state)) {
    return pageDef.path
  }

  const pages = formModel.def?.pages ?? []
  const taskPages = findParcelActionsTaskPages(pageDef, pages)

  return taskPages?.confirmPage.path ?? pageDef.path
}

const TERMINAL_PAGE_CONTROLLER = 'TerminalPageController'
const EXCLUDED_CONTROLLERS = new Set([TERMINAL_PAGE_CONTROLLER, 'SelectActionsPageController', 'ConsentPageController'])

const isTaskPage = (page) => page.section && !EXCLUDED_CONTROLLERS.has(page.controller)

export function getTaskPages(definition) {
  return definition.pages.filter(isTaskPage)
}

export function isTaskListChoice(pageDef, model, config) {
  return (
    !EXCLUDED_CONTROLLERS.has(pageDef.controller) &&
    (pageDef.controller === MAP_SELECT_PAGE_CONTROLLER ||
      pageDef.controller === REPEAT_PAGE_CONTROLLER ||
      getPageComponentNames(pageDef, model).length > 0 ||
      Boolean(getCompletionRequirement(pageDef, config)) ||
      emptyComponentsStatus(pageDef, model) !== null)
  )
}

function isPageVisible(page, section, model, config, evaluationState) {
  return (
    isTaskVisible(model, config, section, evaluationState) &&
    (!page.condition || evaluateCondition(model, page.condition, evaluationState))
  )
}

export function getTaskSection(page, precedingSection) {
  // A standalone page ends the preceding task's scope in the journey.
  return page.section ?? (page.controller === TERMINAL_PAGE_CONTROLLER ? precedingSection : undefined)
}

/**
 * Evaluate conditions in journey order, with the same field values as the engine.
 * A skipped page contributes no answers to conditions further down the journey.
 */
function getVisiblePages(pages, model, state, config) {
  const evaluationState = {}
  const assignPageValues = (pageDef, values) => {
    if (!pageDef.repeat) {
      Object.assign(evaluationState, model.pageMap.get(pageDef.path)?.collection?.getContextValueFromState?.(values))
    }
  }

  pages.forEach((page) => assignPageValues(page, {}))
  const visible = new Set()
  const terminalSources = new Map()
  const lastVisibleTaskPages = new Map()
  const invalid = new Set()
  let precedingSection
  for (const page of pages) {
    const section = getTaskSection(page, precedingSection)
    precedingSection = section
    if (isPageVisible(page, section, model, config, evaluationState)) {
      visible.add(page.path)
      if (page.controller === TERMINAL_PAGE_CONTROLLER && lastVisibleTaskPages.has(section)) {
        terminalSources.set(page.path, lastVisibleTaskPages.get(section))
      }
      if (isTaskPage(page)) {
        lastVisibleTaskPages.set(section, page)
      }
      assignPageValues(page, state)
      const controller = model.pageMap.get(page.path)
      const errors = getInvalidListAnswers(model, controller, state, evaluationState)
      if (errors.length) {
        invalid.add(page.path)
        resetInvalidEvaluationValues(controller, evaluationState, errors)
      }
    }
  }
  return { visible, terminalSources, invalid }
}

/**
 * Consecutive entries configured for any order share prerequisites. Each
 * sequential entry starts a new group. Hidden entries keep their group
 * boundaries and are ignored when checking completion.
 */
function setAvailability(entries) {
  let group = -1
  let earlierGroupsComplete = true
  let groupComplete = true
  let previousAnyOrder = false
  let exitReached = false
  for (const entry of entries) {
    if (!(entry.anyOrder && previousAnyOrder)) {
      group++
      earlierGroupsComplete &&= groupComplete
      groupComplete = true
    }
    entry.group = group
    entry.available = earlierGroupsComplete && !exitReached
    groupComplete &&= entry.completed !== false
    exitReached ||= entry.exits
    previousAnyOrder = entry.anyOrder
  }
}

const CHECK_ANSWERS_CONTROLLERS = new Set([
  'SummaryPageController',
  'GrantsSummaryPageController',
  'CheckResponsesPageController'
])

const isCheckAnswers = (page) => CHECK_ANSWERS_CONTROLLERS.has(page.controller)
const isDeclaration = (page) => page.controller === 'DeclarationPageController'

export function isTaskListCheckpoint(page) {
  return isCheckAnswers(page) || isDeclaration(page)
}

/** Check answers and Declaration depend on the preceding applicable work even when reached by a saved URL. */
export function canAccessTaskPage(progress, page) {
  if (!progress.visible.has(page.path)) {
    return false
  }

  if (isTaskListCheckpoint(page)) {
    // Check answers has no saved completion marker. Its Continue button can
    // open Declaration once the preceding questions have been answered.
    const pageIndex = progress.pageIndexes.get(page.path)
    return progress.pages.every(
      (entry) =>
        progress.pageIndexes.get(entry.page.path) >= pageIndex ||
        (!entry.exits && (entry.completed !== false || isCheckAnswers(entry.page)))
    )
  }

  const task = progress.tasks.get(page.section)
  const taskPage = task?.pages.find((candidate) => candidate.page.path === page.path)
  return (task?.available ?? true) && (taskPage?.available ?? true)
}

/**
 * Calculates visibility, completion and availability once for each task page
 * and task, using form definition order.
 */
export function getTaskProgress(definition, model, state, config = getTaskListConfig(model.def)) {
  // The engine can insert a page into the journey after the definition was loaded.
  const pages = model.pageDefMap
    ? model.pages.map(({ path, pageDef }) => model.pageDefMap.get(path) ?? pageDef)
    : definition.pages
  const { visible, terminalSources, invalid } = getVisiblePages(pages, model, state, config)
  const exits = new Set(
    pages
      .filter(({ path, condition }) => condition && terminalSources.has(path))
      .map(({ path }) => terminalSources.get(path).path)
  )
  const tasks = new Map()
  for (const page of getTaskPages(definition)) {
    if (!tasks.has(page.section)) {
      const section = definition.sections?.find(({ id, name }) => (id ?? name) === page.section)
      tasks.set(page.section, {
        title: section?.title ?? '',
        anyOrder: taskAllowsAnyOrder(config, page.section),
        pages: []
      })
    }

    const isVisible = visible.has(page.path)
    const hasInvalidAnswer = invalid.has(page.path)
    tasks.get(page.section).pages.push({
      page,
      visible: isVisible,
      exits: exits.has(page.path),
      started: hasInvalidAnswer,
      anyOrder: pageAllowsAnyOrder(config, page),
      completed: isVisible ? !hasInvalidAnswer && isTaskPageCompleted(page, state, model, config) : null
    })
  }

  for (const task of tasks.values()) {
    setAvailability(task.pages)
    task.visible = task.pages.some((page) => page.visible)
    task.exits = task.pages.some((page) => page.exits)
    task.completed = task.pages.every((page) => page.completed !== false)
    task.started = task.pages.some((page) => page.started || page.completed === true)
  }
  setAvailability(tasks.values())
  return {
    config,
    tasks,
    visible,
    terminalSources,
    pages: [...tasks.values()].flatMap((task) => task.pages),
    pageIndexes: new Map(pages.map((page, index) => [page.path, index]))
  }
}
