import { TagClasses } from '../common/constants/tag-classes.js'
import {
  evaluateCondition,
  getAnyOrderHint,
  getPageAnyOrderHint,
  getTaskListConfig,
  getTaskRule,
  hasTaskListRules,
  isTaskVisible,
  pageAllowsAnyOrder,
  taskAllowsAnyOrder
} from './task-list-config.js'
import { getInvalidListAnswers, resetInvalidEvaluationValues } from './task-list-validation.js'
/**
 * @import { FormModel } from '@defra/forms-engine-plugin/engine/models/index.js'
 * @import { FormSubmissionState } from '@defra/forms-engine-plugin/engine/types.js'
 */
/**
 * @typedef {object} TaskItem
 * @property {{ text: string }} title - The task or task page title
 * @property {string} [href] - The path to the task page
 * @property {object} status - The status object for the GOV.UK Task List component. Either a plain-text status (`{ text }`) or a tagged status (`{ tag: { text, classes } }`)
 * @property {string} [status.text] - Plain status text (e.g., "Completed", "Not started"), used when the status renders without a tag
 * @property {{ text: string, classes: string }} [status.tag] - Tag configuration (text and CSS classes) used when the status renders as a govuk-tag
 * @property {number} [orderGroup]
 * @property {boolean} [countsForOrderHint]
 */
/**
 * @typedef {object} Task
 * @property {string} title - The task title
 * @property {Array<TaskItem>} items - The task pages/questions for this task
 * @property {number} [orderGroup]
 * @property {boolean} [countsForOrderHint]
 * @property {string} [pageAnyOrderHint]
 */
import TaskListPageController from '~/src/server/task-list/task-list-page.controller.js'
import { hasAnyItemWithNonEmptyKey } from '~/src/server/common/utils/objects.js'
import { getPageDisplayTitle } from '../common/helpers/page-display-title.js'

const MAP_SELECT_PAGE_CONTROLLER = 'MapSelectPageController'
const REPEAT_PAGE_CONTROLLER = 'RepeatPageController'
const SELECT_ACTIONS_PAGE_CONTROLLERS = new Set(['SelectActionsPageController', 'SelectGroupedActionsPageController'])
const CONFIRM_LAND_AND_ACTIONS_PAGE_CONTROLLER = 'ConfirmLandAndActionsPageController'

/**
 * Status key constants for task status comparisons.
 */
export const TASK_STATUS = Object.freeze({
  completed: 'completed',
  inProgress: 'inProgress',
  notStarted: 'notStarted',
  cannotStart: 'cannotStart',
  cannotContinue: 'cannotContinue'
})

/**
 * Default status configurations for the GOV.UK Task List component.
 * Each entry maps a status key to its default label and CSS tag class.
 * The task list configuration can override them in the form YAML.
 */
export const TASK_STATUS_CONFIG = Object.freeze({
  [TASK_STATUS.completed]: {
    text: 'Completed',
    classes: TagClasses.GREEN
  },
  [TASK_STATUS.inProgress]: {
    text: 'In progress',
    classes: TagClasses.BLUE
  },
  [TASK_STATUS.notStarted]: {
    text: 'Not started',
    classes: TagClasses.YELLOW
  },
  [TASK_STATUS.cannotStart]: {
    text: 'Cannot start yet',
    classes: TagClasses.GREY
  },
  [TASK_STATUS.cannotContinue]: {
    text: 'Cannot continue',
    classes: TagClasses.GREY
  }
})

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
 * Gets the display title for a task in the task list.
 * Uses the first field's label if there is exactly one, otherwise the page title.
 * @param {object} pageDef - The page definition
 * @param {object} formModel - The form model
 * @returns {string} The title to display in the task list
 */
function getTaskTitle(pageDef, formModel) {
  const fields = formModel.pageMap.get(pageDef.path).collection.fields

  return (fields.length === 1 ? fields[0].label : undefined) ?? getPageDisplayTitle(pageDef)
}

/**
 * Builds the status object for a task item.
 *
 * When there is no override for a status, the default text and classes are used
 * and the status is rendered as a govuk-tag. When a status override is provided
 * but resolves to empty classes (for example, an override that specifies `text`
 * but no `classes`), the status is rendered as plain text instead of a govuk-tag.
 * @param {{ text: string, classes: string }} defaults - Default status text and CSS classes
 * @param {object} [statusConfig] - Status configuration override from metadata
 * @returns {{ tag: { text: string, classes: string } } | { text: string }} Status configuration for the GOV.UK Task List component
 */
function createStatusTag(defaults, statusConfig) {
  const text = statusConfig?.text ?? defaults.text
  // Only fall back to the default classes when no override is provided. This lets
  // a configured status opt out of the tag (plain text) by omitting `classes`.
  const classes = statusConfig ? statusConfig.classes : defaults.classes

  if (!classes) {
    return { text }
  }

  return {
    tag: {
      text,
      classes
    }
  }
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
function findParcelActionsTaskPages(pageDef, pages) {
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
function resolveTaskPagePath(pageDef, state, formModel) {
  if (pageDef.controller !== MAP_SELECT_PAGE_CONTROLLER || !hasSavedLandParcelActions(state)) {
    return pageDef.path
  }

  const pages = formModel.def?.pages ?? []
  const taskPages = findParcelActionsTaskPages(pageDef, pages)

  return taskPages?.confirmPage.path ?? pageDef.path
}

/**
 * Finds the task list page path from the model
 * @param {object} model - The form model
 * @returns {string|undefined} The path to the task list page, or undefined if not found
 */
export function getTaskListPath(model) {
  const taskListPage = model.pages.find((page) => page instanceof TaskListPageController)
  return taskListPage?.path ?? undefined
}

const EXCLUDED_CONTROLLERS = new Set(['TerminalPageController', 'SelectActionsPageController', 'ConsentPageController'])

function getTaskPages(definition) {
  return definition.pages.filter((page) => page.section && !EXCLUDED_CONTROLLERS.has(page.controller))
}

function isTaskListChoice(pageDef, model, config) {
  return (
    !EXCLUDED_CONTROLLERS.has(pageDef.controller) &&
    (pageDef.controller === MAP_SELECT_PAGE_CONTROLLER ||
      pageDef.controller === REPEAT_PAGE_CONTROLLER ||
      getPageComponentNames(pageDef, model).length > 0 ||
      Boolean(getCompletionRequirement(pageDef, config)) ||
      emptyComponentsStatus(pageDef, model) !== null)
  )
}

/**
 * Evaluate conditions in journey order, with the same field values as the engine.
 * A skipped page contributes no answers to conditions further down the journey.
 */
function getVisiblePages(definition, model, state, config) {
  const pages = definition.pages
  const evaluationState = {}
  const assignPageValues = (pageDef, values) => {
    if (!pageDef.repeat) {
      Object.assign(evaluationState, model.pageMap.get(pageDef.path)?.collection?.getContextValueFromState?.(values))
    }
  }

  pages.forEach((page) => assignPageValues(page, {}))
  const visible = new Set()
  const exits = new Set()
  const invalid = new Set()
  let precedingTaskPage
  for (const page of pages) {
    const terminal = page.controller === 'TerminalPageController'
    const section = page.section ?? (terminal ? precedingTaskPage?.section : undefined)
    if (
      isTaskVisible(model, config, section, evaluationState) &&
      (!page.condition || evaluateCondition(model, page.condition, evaluationState))
    ) {
      visible.add(page)
      if (terminal && precedingTaskPage) {
        exits.add(precedingTaskPage)
      }
      assignPageValues(page, state)
      const controller = model.pageMap.get(page.path)
      const errors = getInvalidListAnswers(model, controller, state, evaluationState)
      if (errors.length) {
        invalid.add(page)
        resetInvalidEvaluationValues(controller, evaluationState, errors)
      }
    }
    if (page.section) {
      precedingTaskPage = page
    }
  }
  return { visible, exits, invalid }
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
  if (!progress.visible.has(page)) {
    return false
  }

  if (isTaskListCheckpoint(page)) {
    // Check answers has no saved completion marker. Its Continue button can
    // open Declaration once the preceding questions have been answered.
    const pageIndex = progress.pageIndexes.get(page)
    return progress.pages.every(
      (entry) =>
        progress.pageIndexes.get(entry.page) >= pageIndex ||
        (!entry.exits && (entry.completed !== false || isCheckAnswers(entry.page)))
    )
  }

  const task = progress.tasks.get(page.section)
  const entry = task?.pages.find((entry) => entry.page === page)
  return (task?.available ?? true) && (entry?.available ?? true)
}

/**
 * Calculates visibility, completion and availability once for each task page
 * and task, using form definition order.
 */
export function getTaskProgress(definition, model, state, config = getTaskListConfig(model.def)) {
  const { visible, exits, invalid } = getVisiblePages(definition, model, state, config)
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

    tasks.get(page.section).pages.push({
      page,
      visible: visible.has(page),
      exits: exits.has(page),
      started: invalid.has(page),
      anyOrder: pageAllowsAnyOrder(config, page),
      completed: visible.has(page) ? !invalid.has(page) && isTaskPageCompleted(page, state, model, config) : null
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
    pages: [...tasks.values()].flatMap((task) => task.pages),
    pageIndexes: new Map(definition.pages.map((page, index) => [page, index]))
  }
}

function createTaskItem(title, status, href, config) {
  const item = {
    title: { text: title },
    status: createStatusTag(TASK_STATUS_CONFIG[status], config.statuses?.[status])
  }
  if (href) {
    item.href = href
  }
  return item
}

function getStatus(completed, started, available) {
  if (!available) {
    return completed || started ? TASK_STATUS.cannotContinue : TASK_STATUS.cannotStart
  }
  if (completed) {
    return TASK_STATUS.completed
  }
  return started ? TASK_STATUS.inProgress : TASK_STATUS.notStarted
}

/**
 * Builds GOV.UK Task List items in the configured display mode.
 * @returns {Task[]}
 */
export function buildTaskListData(
  model,
  formModel,
  state,
  progress = getTaskProgress(model.page.def, formModel, state)
) {
  const { config } = progress
  const { autoHideCompletionHints = false } = config
  const hasRules = hasTaskListRules(config)
  const pageAnyOrderHint = getPageAnyOrderHint(config)
  const taskList = [...progress.tasks.values()].filter((task) => task.visible)
  const hrefFor = (page) => `${model.serviceUrl}${resolveTaskPagePath(page, state, formModel)}`

  if (config.showQuestions === false) {
    const items = taskList.map((task) => {
      const firstPage = task.pages.find((page) => page.visible)
      const firstIncomplete = task.pages.find((page) => page.completed === false)
      const destination = task.started && !task.completed ? firstIncomplete : firstPage
      const available = task.available && (!hasRules || canAccessTaskPage(progress, destination.page))
      const status = getStatus(task.completed, task.started, available)
      const href = available ? hrefFor(destination.page) : undefined
      return {
        ...createTaskItem(task.title, status, href, config),
        ...(task.anyOrder && {
          orderGroup: task.group,
          countsForOrderHint: available && (!autoHideCompletionHints || !task.completed)
        })
      }
    })
    return [{ title: '', items }]
  }

  return taskList
    .map((task) => {
      const items = []
      const availableQuestionsByGroup = new Map()
      let countsForOrderHint = false
      for (const entry of task.pages.filter((page) => page.completed !== null)) {
        const { page, completed, available, started, anyOrder, group } = entry
        const canOpen =
          (task.available && available && (!hasRules || canAccessTaskPage(progress, page))) || (completed && !hasRules)
        if (canOpen && (!autoHideCompletionHints || !completed)) {
          countsForOrderHint = true
          if (anyOrder) {
            availableQuestionsByGroup.set(group, (availableQuestionsByGroup.get(group) ?? 0) + 1)
          }
        }
        items.push(
          createTaskItem(
            getTaskTitle(page, formModel),
            getStatus(completed, started, canOpen),
            canOpen ? hrefFor(page) : undefined,
            config
          )
        )
      }
      return {
        title: task.title,
        items,
        ...(task.anyOrder && { orderGroup: task.group, countsForOrderHint }),
        ...(pageAnyOrderHint &&
          [...availableQuestionsByGroup.values()].some((count) => count > 1) && { pageAnyOrderHint })
      }
    })
    .filter(({ items }) => items.length)
}

/**
 * Groups adjacent task lists or task rows under a shared instruction.
 * @param {Task[]} tasks
 * @param {{ showQuestions: boolean; }} config
 */
export function groupTaskListData(tasks, config) {
  const hint = getAnyOrderHint(config)
  const showQuestions = config.showQuestions !== false
  const entries = showQuestions
    ? tasks
    : (tasks[0]?.items ?? []).map((item) => ({
        title: '',
        items: [item],
        orderGroup: item.orderGroup,
        countsForOrderHint: item.countsForOrderHint
      }))
  const availableCounts = new Map()
  for (const { orderGroup, countsForOrderHint } of entries) {
    if (countsForOrderHint) {
      availableCounts.set(orderGroup, (availableCounts.get(orderGroup) ?? 0) + 1)
    }
  }

  /** @type {{ hint?: string, lists: Task[] }[]} */
  const groups = []
  let previousGroup
  /** @type {(typeof groups)[number] | undefined} */
  let group

  for (const entry of entries) {
    const groupId = hint && availableCounts.get(entry.orderGroup) > 1 ? entry.orderGroup : undefined

    if (!group || previousGroup !== groupId) {
      group = { hint: groupId !== undefined ? hint : undefined, lists: [] }
      groups.push(group)
    }
    group.lists.push(entry)
    previousGroup = groupId
  }

  return showQuestions
    ? groups
    : groups.map(({ hint, lists }) => ({ hint, lists: [{ title: '', items: lists.flatMap((list) => list.items) }] }))
}

/**
 * Calculates completion statistics for the task list.
 */
export function getCompletionStats(
  model,
  formModel,
  state,
  progress = getTaskProgress(model.page.def, formModel, state)
) {
  const { pages } = progress
  const completed = pages.filter((page) => page.completed === true).length
  const total = pages.filter((page) => page.completed !== null).length
  return { completed, total, isComplete: completed === total }
}

/**
 * Finds the next task page for this task after the current task page.
 * Stops searching when hitting a task page with a different section property.
 * @param {object[]} pages - All pages in the form
 * @param {number} startIndex - Index to start searching from (exclusive)
 * @param {string} section - The section to match
 * @returns {object|undefined} The next page in the same section, or undefined
 */
function findNextTaskPage(pages, startIndex, section) {
  const remainingPages = pages.slice(startIndex + 1)

  for (const page of remainingPages) {
    if (page.section?.id === section) {
      return page
    }
    // Stop if we hit a page with a different section
    if (page.section?.id && page.section?.id !== section) {
      return undefined
    }
  }

  return undefined
}

/**
 * Determines if there is a next task page for this task after the current task page.
 * @param {object} model - The form model
 * @param {object} currentPage - The current page definition
 * @returns {boolean} True if there is a next task page for this task, false otherwise
 */
export function hasNextTaskPage(model, currentPage) {
  const allPages = model.page.def.pages
  const currentIndex = allPages.findIndex((p) => p.path === currentPage.path)

  const nextPageForTask = findNextTaskPage(allPages, currentIndex, currentPage.section)

  return nextPageForTask !== undefined
}

/**
 * Determines the next page path after completing a task page.
 * If there's another task page for this task, go there.
 * Otherwise, return to the task list.
 * @param {object} model - The form model
 * @param {object} currentPage - The current page definition
 * @returns {string|undefined} The next path to navigate to
 */
export function getNextTaskPath(model, currentPage) {
  const allPages = model.pages
  const currentIndex = allPages.findIndex((p) => p.path === currentPage.path)

  const nextPageForTask = findNextTaskPage(allPages, currentIndex, currentPage.section)

  if (nextPageForTask) {
    return nextPageForTask.path
  }

  return getTaskListPath(model)
}

/**
 * Determine backLink for task page
 * Parcel-actions pages always return to the task list because their in-page links handle
 * adding and changing selections. For other tasks, the first page returns to the task list.
 * Otherwise, return null to fallback to default forms-engine-plugin behaviour
 * @param {object} viewModel - The view model
 * @param {object} currentPage - The current page definition
 * @param {boolean} [hasReturnUrl=false] - Whether a returnUrl query parameter was provided
 * @returns {object|null} Back link object or null
 */
export function getTaskPageBackLink(viewModel, currentPage, hasReturnUrl = false) {
  const { def } = viewModel.page
  const config = getTaskListConfig(def)
  const { returnAfterSection = true } = config
  const relevantPaths = viewModel.context?.paths
  const allTaskPages = getTaskPages(def).filter((page) => !relevantPaths || relevantPaths.includes(page.path))
  const firstTaskPage = allTaskPages.find((page) => page.section === currentPage.section)
  const isFirstTaskPage = firstTaskPage?.path === currentPage.path
  const parcelActionsTaskPages = findParcelActionsTaskPages(currentPage, def.pages ?? [])
  const chooseFromTaskList =
    (pageAllowsAnyOrder(config, currentPage) && isTaskListChoice(currentPage, viewModel.page.model, config)) ||
    (isFirstTaskPage && (returnAfterSection || taskAllowsAnyOrder(config, currentPage.section)))

  if (parcelActionsTaskPages || (chooseFromTaskList && !hasReturnUrl)) {
    const basePath = viewModel.serviceUrl
    const taskListPath = getTaskListPath(viewModel.page.model)
    if (!taskListPath) {
      return null
    }

    return {
      href: `${basePath}${taskListPath}`,
      text: 'Back to task list'
    }
  }

  return null
}

/**
 * Mixin that adds task-list navigation behaviour to any controller class.
 *
 * Usage:
 *   class MyController extends withTaskContext(QuestionPageController) { ... }
 *
 * @template {new (...args: any[]) => any} T
 * @param {T} Base
 */
export function withTaskContext(Base) {
  return class TaskContextMixin extends Base {
    /**
     * Wraps the parent's view-model builder to add back-link / back-to-task-list.
     * Works whether the parent exposes `getViewModel` or `buildViewModel`.
     */
    getViewModel(request, context) {
      const viewModel = super.getViewModel(request, context)
      return applyTaskPageViewModel(viewModel, this.pageDef, !!request.query?.returnUrl)
    }

    /**
     * Same wrapper for controllers that use `buildViewModel` instead of `getViewModel`.
     */
    buildViewModel(request, context, overrides) {
      const viewModel = super.buildViewModel(request, context, overrides)
      return applyTaskPageViewModel(viewModel, this.pageDef, !!request.query?.returnUrl)
    }

    /**
     * Override proceed to apply task-list redirect logic after a POST.
     */
    proceed(request, h, nextPath) {
      const { model, pageDef } = this
      if (request.method === 'post' && continuesWithinTask(model, pageDef, getTaskListConfig(model.def))) {
        // The persistence service refreshes the request's stashed state after a save.
        return this.getState(request).then((state) =>
          super.proceed(request, h, getTaskPageNextPath(this, nextPath, state))
        )
      }
      return super.proceed(request, h, getTaskPageNextPath(this, nextPath))
    }
  }
}

function continuesWithinTask(model, pageDef, config) {
  return (
    model.engine === 'V2' &&
    pageDef.section &&
    config.showQuestions !== false &&
    getTaskRule(config, pageDef.section)?.pageCompletionOrder === 'any'
  )
}

/**
 * Applies task navigation to a controller's resolved next path.
 * @param {object} page - The page controller
 * @param {string} [nextPath] - The engine's next path
 * @param {FormSubmissionState} [state] - State after saving the answer
 * @returns {string | undefined}
 */
export function getTaskPageNextPath(page, nextPath, state) {
  const { model, pageDef } = page
  const config = getTaskListConfig(model.def)
  const { returnAfterSection = true } = config

  if (!pageDef.section) {
    return nextPath
  }

  const nextPagePath = nextPath?.split('?')[0]
  const nextPage = model.pages.find((p) => p.path === nextPagePath)
  if (nextPage?.pageDef?.controller === 'TerminalPageController') {
    return nextPath
  }

  const leavesSection = !nextPage || (nextPage.section && nextPage.section !== page.section)
  const nextSection = nextPage?.pageDef?.section
  const sameSection = nextSection === pageDef.section

  if (state && continuesWithinTask(model, pageDef, config)) {
    // Keep intermediate pages that do not appear as task list rows, such as consent.
    if (sameSection && !isTaskListChoice(nextPage.pageDef, model, config)) {
      return nextPath
    }

    const progress = getTaskProgress(model.def, model, state, config)
    const task = progress.tasks.get(pageDef.section)
    const currentIndex = progress.pageIndexes.get(pageDef)
    const next = task?.pages.find(
      (entry) =>
        progress.pageIndexes.get(entry.page) > currentIndex &&
        entry.completed === false &&
        canAccessTaskPage(progress, entry.page)
    )
    if (next) {
      return next.page.path === nextPagePath ? nextPath : next.page.path
    }
    if (sameSection) {
      return getTaskListPath(model) ?? nextPath
    }
  }

  const chooseTask =
    leavesSection &&
    (returnAfterSection || taskAllowsAnyOrder(config, pageDef.section) || taskAllowsAnyOrder(config, nextSection))
  const choosePage =
    sameSection &&
    (pageAllowsAnyOrder(config, pageDef) || pageAllowsAnyOrder(config, nextPage.pageDef)) &&
    isTaskListChoice(nextPage.pageDef, model, config)

  return chooseTask || choosePage ? (getTaskListPath(model) ?? nextPath) : nextPath
}

/**
 * Applies task-list additions to an already-built view model.
 * @param {object} viewModel
 * @param {object} pageDef
 * @param {boolean} [hasReturnUrl=false] - Whether a returnUrl query parameter was provided
 */
export function applyTaskPageViewModel(viewModel, pageDef, hasReturnUrl = false) {
  const backLink = getTaskPageBackLink(viewModel, pageDef, hasReturnUrl)
  const { returnAfterSection = true } = getTaskListConfig(viewModel.page.def)

  const basePath = viewModel.serviceUrl
  const taskListPath = getTaskListPath(viewModel.page.model)
  const backToTaskList = {
    href: `${basePath}${taskListPath}`,
    text: 'Back to task list'
  }

  return {
    ...viewModel,
    ...(backLink ? { backLink } : {}),
    ...(returnAfterSection ? {} : { backToTaskList })
  }
}
