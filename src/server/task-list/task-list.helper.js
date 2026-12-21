import { TagClasses } from '../common/constants/tag-classes.js'
/**
 * @import { FormModel } from '@defra/forms-engine-plugin/engine/models/index.js'
 */
/**
 * @typedef {object} TaskItem
 * @property {string} title - The task or task page title
 * @property {string} href - The path to the task page
 * @property {object} status - The status object for the GOV.UK Task List component. Either a plain-text status (`{ text }`) or a tagged status (`{ tag: { text, classes } }`)
 * @property {string} [status.text] - Plain status text (e.g., "Completed", "Not started"), used when the status renders without a tag
 * @property {{ text: string, classes: string }} [status.tag] - Tag configuration (text and CSS classes) used when the status renders as a govuk-tag
 */
/**
 * @typedef {object} Task
 * @property {string} title - The task title
 * @property {Array<TaskItem>} items - The task pages/questions for this task
 */
import TaskListPageController from '~/src/server/task-list/task-list-page.controller.js'
import { hasAnyItemWithNonEmptyKey } from '~/src/server/common/utils/objects.js'
import { getPageDisplayTitle } from '../common/helpers/page-display-title.js'
import {
  findIncompleteItemPage,
  getListTableConfig,
  getRepeatItemPages,
  getRepeatPagePath
} from '../common/repeater/multi-page-repeat.js'
import { isWithinListLimits } from '../common/repeater/repeat-list-limits.js'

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
 * These can be overridden via metadata.tasklist.statuses in the form YAML.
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
    text: 'On hold',
    classes: TagClasses.PURPLE
  }
})

/**
 * Evaluates a named condition from the form model against the current state.
 * Returns false if the condition is not found or the model is unavailable.
 * @param {object|undefined} formModel
 * @param {string} conditionName
 * @param {object} state
 * @returns {boolean}
 */
function evaluateCondition(formModel, conditionName, state) {
  const condition = formModel?.conditions[conditionName]
  return condition ? formModel.makeCondition(condition).fn(state) : false
}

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
 * A page's extra completion requirement, from metadata.tasklist.completionRequirements
 * by page path. Lets a page depend on state a later, non-task-list page writes.
 * @param {object} pageDef - The page definition
 * @param {object} formModel - The form model
 * @returns {{ requiresAnyItemWithNonEmptyKey?: { collection: string, key: string } } | undefined}
 */
function getCompletionRequirement(pageDef, formModel) {
  const { completionRequirements = {} } = formModel.def?.metadata?.tasklist ?? {}
  return completionRequirements[pageDef.path]
}

/**
 * Whether a page's configured completion requirement (if any) is met by state.
 * @param {object} pageDef - The page definition
 * @param {object} state - The current form state
 * @param {object} formModel - The form model
 * @returns {boolean}
 */
function isCompletionRequirementMet(pageDef, state, formModel) {
  const requirement = getCompletionRequirement(pageDef, formModel)
  const gate = requirement?.requiresAnyItemWithNonEmptyKey
  if (!gate) {
    return true
  }

  return hasAnyItemWithNonEmptyKey(state[gate.collection], gate.key)
}

/**
 * Whether a page is applicable under its optional condition.
 * @param {object} pageDef - The page definition
 * @param {object} state - The current form state
 * @param {object} formModel - The form model
 * @returns {boolean}
 */
function isPageConditionMet(pageDef, state, formModel) {
  return !pageDef.condition || evaluateCondition(formModel, pageDef.condition, state)
}

/**
 * Determines if a task page is completed based on state
 * @param {object} pageDef - The page definition
 * @param {object} state - The current form state
 * @param formModel
 * @returns {boolean | null} True if all question components on the page have values in state, null if not applicable
 */
/**
 * Whether a select-land-parcel-actions page is completed.
 * @param {object} pageDef - The page definition
 * @param {object} state - The current form state
 * @param {object} formModel - The form model
 * @returns {boolean | null}
 */
function isMapSelectPageCompleted(pageDef, state, formModel) {
  if (!isPageConditionMet(pageDef, state, formModel)) {
    return null
  }

  return hasSavedLandParcelActions(state)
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
 * @returns {boolean | null}
 */
function isRepeatPageCompleted(pageDef, state, formModel) {
  if (!isPageConditionMet(pageDef, state, formModel)) {
    return null
  }

  const { name } = pageDef.repeat.options
  const page = formModel.pageMap.get(pageDef.path)
  const optionalNames = getOptionalComponentNames(pageDef)
  const componentNames = getRequiredRepeatFieldNames(
    page.collection.fields.filter((field) => !optionalNames.has(field.name))
  )
  const { error } = page.collection.stateSchema.validate({ [name]: state[name] })
  // A multi-page repeater's schema leaves the minimum to its last item page.
  return (
    !error &&
    state[name].length >= pageDef.repeat.schema.min &&
    isWithinListLimits(page, state) &&
    state[name].every((item) => allComponentsAnswered(componentNames, item) && !findIncompleteItemPage(page, item)) &&
    isCompletionRequirementMet(pageDef, state, formModel)
  )
}

function isTaskPageCompleted(pageDef, state, formModel) {
  const parcelActionsTaskPages = findParcelActionsTaskPages(pageDef, formModel.def?.pages ?? [])
  if (pageDef.controller === MAP_SELECT_PAGE_CONTROLLER && parcelActionsTaskPages) {
    return isMapSelectPageCompleted(pageDef, state, formModel)
  }

  if (pageDef.controller === REPEAT_PAGE_CONTROLLER) {
    return isRepeatPageCompleted(pageDef, state, formModel)
  }

  const componentNames = getPageComponentNames(pageDef, formModel)

  if (componentNames.length === 0 && !getCompletionRequirement(pageDef, formModel)) {
    return emptyComponentsStatus(pageDef, formModel)
  }

  if (!isPageConditionMet(pageDef, state, formModel)) {
    return null // Hide task as it is not applicable
  }

  return allComponentsAnswered(componentNames, state) && isCompletionRequirementMet(pageDef, state, formModel)
}

/**
 * Checks if a task page's answers trigger a following exit (terminal) page condition.
 * Exit pages follow their task page in the definition and have controller: TerminalPageController.
 * @param {object} pageDef - The task page definition
 * @param {object} state - The current form state
 * @param {object} formModel - The form model
 * @returns {boolean} True if an exit page condition is triggered
 */
function triggersExitPage(pageDef, state, formModel) {
  const allPages = formModel.def.pages
  const currentIndex = allPages.findIndex((p) => p.path === pageDef.path)

  // Look at pages following this one until we hit the next task page
  for (let i = currentIndex + 1; i < allPages.length; i++) {
    const nextPage = allPages[i]

    // Stop when we hit a page with a section property (next task page)
    if (nextPage.section) {
      break
    }

    // Check if this is a terminal/exit page with a condition that evaluates to true
    if (
      nextPage.controller === 'TerminalPageController' &&
      nextPage.condition &&
      evaluateCondition(formModel, nextPage.condition, state)
    ) {
      return true
    }
  }

  return false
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
 * Creates a task item base structure with title
 * @param {string} title - The page title
 * @returns {object} Base task item structure
 */
function createTaskItemBase(title) {
  return {
    title: {
      text: title
    }
  }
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
 * Checks if all previous tasks in the list are completed
 * @param {object[]} pages - Array of page definitions
 * @param {object} currentPage - The current page definition
 * @param {object} state - The current form state
 * @param formModel
 * @returns {boolean} True if all previous tasks are completed or not applicable
 */
function areAllPreviousTasksCompleted(pages, currentPage, state, formModel) {
  const currentIndex = pages.indexOf(currentPage)
  return pages.slice(0, currentIndex).every((prevPage) => {
    if (isTaskPageCompleted(prevPage, state, formModel) === false) {
      return false
    }
    // Block if a previous task's answer triggers an exit page
    if (formModel && triggersExitPage(prevPage, state, formModel)) {
      return false
    }
    return true
  })
}

/**
 * Create task item object for a page
 * @param {object} pageDef - The page definition
 * @param {object} state - The current form state
 * @param {object[]} pages - Array of page definitions
 * @param {object} metadata - Form metadata
 * @param {string} basePath - Base path for the service, used to build task links
 * @param formModel
 * @returns {object} Task Item object for GOV.UK Task List component
 */
function createTaskItem(pageDef, state, pages, metadata, basePath, formModel) {
  const completed = isTaskPageCompleted(pageDef, state, formModel)
  const { statuses = {} } = metadata.tasklist ?? {}
  const href = `${basePath}${resolveTaskPagePath(pageDef, state, formModel)}`
  const completeInOrder = true // TODO force to true for now until completeInOrder=false logic implemented

  const taskItem = createTaskItemBase(getTaskTitle(pageDef, formModel))

  // If task is not applicable, hide it
  if (completed === null) {
    return null
  }

  if (completed) {
    taskItem.href = href
    taskItem.status = createStatusTag(TASK_STATUS_CONFIG.completed, statuses.completed)
    return taskItem
  }

  const pageIndex = pages.indexOf(pageDef)
  if (
    completeInOrder &&
    pages.includes(pageDef) &&
    pageIndex > 0 &&
    !areAllPreviousTasksCompleted(pages, pageDef, state, formModel)
  ) {
    taskItem.status = createStatusTag(TASK_STATUS_CONFIG.cannotStart, statuses.cannotStart)
    return taskItem
  }

  taskItem.href = href
  taskItem.status = isStartedRepeater(pageDef, state, formModel)
    ? createStatusTag(TASK_STATUS_CONFIG.inProgress, statuses.inProgress)
    : createStatusTag(TASK_STATUS_CONFIG.notStarted, statuses.notStarted)
  return taskItem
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

/**
 * Gets all pages that belong to a task
 * @param {object} model - The form model
 * @returns {object[]} Array of page definitions that have a section property
 */
function getTaskPages(model) {
  // Some controllers (i.e. pages) should not show in the task list as they should not be directly accessible
  const excludedControllers = new Set([
    'TerminalPageController',
    'SelectActionsPageController',
    'ConsentPageController'
  ])
  // Item pages are part of their repeat page's task.
  return model.page.def.pages.filter(
    (page) => page.section && !excludedControllers.has(page.controller) && !getRepeatPagePath(model.page.def, page.path)
  )
}

/**
 * Builds the task map from the model definition
 * @param {object} model - The form model
 * @returns {Map<string, string>} Map of section id to section (task) title
 */
function getTaskMap(model) {
  const taskMap = new Map()

  if (model.page.def.sections) {
    for (const section of model.page.def.sections) {
      taskMap.set(section.id, section.title)
    }
  }

  return taskMap
}

/**
 * Checks if all task pages before the given index are completed.
 * @param {number} taskIndex - The index of the current task
 * @param {object[][]} orderedTaskPages - All task page groups in order
 * @param {object} state - The current form state
 * @param {object} formModel - The form model
 * @returns {boolean} True if all previous tasks are completed
 */
function arePreviousTaskPagesCompleted(taskIndex, orderedTaskPages, state, formModel) {
  for (let i = 0; i < taskIndex; i++) {
    const prevPages = orderedTaskPages[i]
    const prevApplicablePages = prevPages.filter((pageDef) => isTaskPageCompleted(pageDef, state, formModel) !== null)
    const prevAllCompleted = prevApplicablePages.every((page) => isTaskPageCompleted(page, state, formModel) === true)
    if (!prevAllCompleted) {
      return false
    }
  }
  return true
}

/**
 * A repeater with item pages or a list table is in progress once it holds an item.
 * Limited to those so that other repeaters keep their statuses.
 * @param {object} pageDef - The page definition
 * @param {object} state - The current form state
 * @param {object} formModel - The form model
 * @returns {boolean}
 */
function isStartedRepeater(pageDef, state, formModel) {
  if (pageDef.controller !== REPEAT_PAGE_CONTROLLER) {
    return false
  }
  const page = formModel.pageMap.get(pageDef.path)
  const hasItemPagesOrTable = getRepeatItemPages(page).length > 0 || Boolean(getListTableConfig(page))
  return hasItemPagesOrTable && page.getListFromState(state).length > 0
}

/**
 * Determines the status of a task when showQuestions is false.
 * Status is based on all task pages belonging to that task.
 * @param {string} sectionId - The section id
 * @param {object[][]} orderedTaskPages - All task page groups in order [[pages], ...]
 * @param {string[]} orderedTaskIds - Task ids in order
 * @param {object} state - The current form state
 * @param {object} formModel - The form model
 * @returns {keyof typeof TASK_STATUS} The task status
 */
function getTaskStatus(sectionId, orderedTaskIds, orderedTaskPages, state, formModel) {
  const taskIndex = orderedTaskIds.indexOf(sectionId)
  const pages = orderedTaskPages[taskIndex]

  // Only consider applicable pages (not conditionally excluded ones)
  const applicablePages = pages.filter((page) => isTaskPageCompleted(page, state, formModel) !== null)
  const completedPages = applicablePages.filter((page) => isTaskPageCompleted(page, state, formModel) === true)

  const previousTasksComplete = arePreviousTaskPagesCompleted(taskIndex, orderedTaskPages, state, formModel)

  if (applicablePages.length === 0 || completedPages.length === applicablePages.length) {
    // Task is complete, but if a previous task is now incomplete, block access
    return previousTasksComplete ? TASK_STATUS.completed : TASK_STATUS.cannotContinue
  }
  if (completedPages.length > 0 || applicablePages.some((page) => isStartedRepeater(page, state, formModel))) {
    // Task is in progress, but if a previous task is now incomplete, block access
    return previousTasksComplete ? TASK_STATUS.inProgress : TASK_STATUS.cannotContinue
  }

  // Task not started - block if any previous task is incomplete
  return previousTasksComplete ? TASK_STATUS.notStarted : TASK_STATUS.cannotStart
}

/**
 * Builds the task list data structure when showQuestions is false.
 * Each task is displayed as a single task item (not individual question pages).
 * @param {object} model - The form model
 * @param {object} formModel - The form model from the session store
 * @param {object} state - The current form state
 * @returns {Task[]} Array with a single task
 */
function buildTaskListDataHideQuestions(model, formModel, state) {
  const taskPages = getTaskPages(model)
  const taskMap = getTaskMap(model)
  const basePath = model.serviceUrl
  const { statuses = {} } = formModel.def.metadata.tasklist ?? {}

  // Group pages by task/section, maintaining order from YAML
  const taskGroups = new Map()
  for (const page of taskPages) {
    const sectionId = page.section
    if (!taskGroups.has(sectionId)) {
      taskGroups.set(sectionId, [])
    }
    taskGroups.get(sectionId).push(page)
  }

  const orderedTaskIds = [...taskGroups.keys()]
  const orderedTaskPages = orderedTaskIds.map((id) => taskGroups.get(id))

  const items = orderedTaskIds.map((sectionId, index) => {
    const taskTitle = taskMap.get(sectionId) ?? ''
    const pages = orderedTaskPages[index]
    const status = getTaskStatus(sectionId, orderedTaskIds, orderedTaskPages, state, formModel)

    // For inProgress, link to last page so forms-engine-plugin redirects to first unanswered question
    // For notStarted or completed, link to first page
    const firstPage = pages[0]
    const lastPage = pages[pages.length - 1]
    const hrefPage = status === TASK_STATUS.inProgress ? lastPage : firstPage
    const hrefPath = hrefPage ? resolveTaskPagePath(hrefPage, state, formModel) : undefined
    const href = hrefPath ? `${basePath}${hrefPath}` : undefined

    const taskItem = createTaskItemBase(taskTitle)

    if (status === TASK_STATUS.completed) {
      taskItem.href = href
      taskItem.status = createStatusTag(TASK_STATUS_CONFIG.completed, statuses.completed)
    } else if (status === TASK_STATUS.inProgress) {
      taskItem.href = href
      taskItem.status = createStatusTag(TASK_STATUS_CONFIG.inProgress, statuses.inProgress)
    } else if (status === TASK_STATUS.cannotStart) {
      taskItem.status = createStatusTag(TASK_STATUS_CONFIG.cannotStart, statuses.cannotStart)
    } else if (status === TASK_STATUS.cannotContinue) {
      taskItem.status = createStatusTag(TASK_STATUS_CONFIG.cannotContinue, statuses.cannotContinue)
    } else {
      taskItem.href = href
      taskItem.status = createStatusTag(TASK_STATUS_CONFIG.notStarted, statuses.notStarted)
    }

    return taskItem
  })

  return [{ title: '', items }]
}

/**
 * Builds the task list data structure for the GOV.UK Task List component
 * @param {object} model - The form model
 * @param {FormModel} formModel - The form model from the session store, used to build task links
 * @param {object} state - The current form state
 * @returns {Task[]} Array of tasks with their task pages
 */
export function buildTaskListData(model, formModel, state) {
  const { showQuestions = true } =
    /** @type {{ tasklist?: { showQuestions?: boolean } }} */ (formModel.def.metadata).tasklist ?? {}

  if (!showQuestions) {
    return buildTaskListDataHideQuestions(model, formModel, state)
  }

  const taskPages = getTaskPages(model)
  const taskMap = getTaskMap(model)
  const basePath = model.serviceUrl
  const metadata = formModel.def.metadata

  // Group pages by task, maintaining order from YAML
  const taskGroups = new Map()

  for (const page of taskPages) {
    const sectionId = page.section
    if (!taskGroups.has(sectionId)) {
      taskGroups.set(sectionId, [])
    }
    taskGroups.get(sectionId).push(page)
  }

  // Build the task list
  const tasks = []

  for (const [sectionId, pages] of taskGroups) {
    const taskTitle = taskMap.get(sectionId) ?? ''

    const items = pages
      .map((page) => ({
        ...createTaskItem(page, state, taskPages, metadata, basePath, formModel)
      }))
      .filter((p) => p.status)

    tasks.push({
      title: taskTitle,
      items
    })
  }

  return tasks
}

/**
 * Calculates completion statistics for the task list
 * @param {object} model - The form model
 * @param {FormModel} formModel - The form model from the session store
 * @param {object} state - The current form state
 * @returns {{ completed: number, total: number, isComplete: boolean }} Completion stats
 */
export function getCompletionStats(model, formModel, state) {
  const taskPages = getTaskPages(model)

  const applicablePages = taskPages.filter((page) => isTaskPageCompleted(page, state, formModel) !== null)
  const completed = applicablePages.filter((page) => isTaskPageCompleted(page, state, formModel) === true).length
  const total = applicablePages.length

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
  const allTaskPages = getTaskPages(viewModel)
  const firstTaskPage = allTaskPages.find((page) => page.section === currentPage.section)
  const isFirstTaskPage = firstTaskPage?.path === currentPage.path
  const { returnAfterSection = true } = viewModel.page.def.metadata.tasklist ?? {}
  const parcelActionsTaskPages = findParcelActionsTaskPages(currentPage, viewModel.page.def.pages ?? [])

  if (parcelActionsTaskPages || (isFirstTaskPage && returnAfterSection && !hasReturnUrl)) {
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
      return super.proceed(request, h, getTaskPageNextPath(this, nextPath))
    }
  }
}

/**
 * Applies task navigation to a controller's resolved next path.
 * @param {object} page - The page controller
 * @param {string} [nextPath] - The engine's next path
 * @returns {string | undefined}
 */
export function getTaskPageNextPath(page, nextPath) {
  const { model, pageDef } = page
  const { returnAfterSection = true } = model.def.metadata.tasklist ?? {}

  if (!pageDef.section || !returnAfterSection) {
    return nextPath
  }

  const nextPagePath = nextPath?.split('?')[0]
  const nextPage = model.pages.find((p) => p.path === nextPagePath)
  const leavesSection = !nextPage || (nextPage.section && nextPage.section !== page.section)

  return leavesSection ? (getTaskListPath(model) ?? nextPath) : nextPath
}

/**
 * Applies task-list additions to an already-built view model.
 * @param {object} viewModel
 * @param {object} pageDef
 * @param {boolean} [hasReturnUrl=false] - Whether a returnUrl query parameter was provided
 */
export function applyTaskPageViewModel(viewModel, pageDef, hasReturnUrl = false) {
  const backLink = getTaskPageBackLink(viewModel, pageDef, hasReturnUrl)
  const { returnAfterSection = true } = viewModel.page.def.metadata.tasklist ?? {}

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
