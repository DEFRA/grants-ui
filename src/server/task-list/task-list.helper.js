import { TagClasses } from '../common/constants/tag-classes.js'
import { getPageDisplayTitle } from '../common/helpers/page-display-title.js'
import {
  getAnyOrderHint,
  getPageAnyOrderHint,
  getTaskListConfig,
  getTaskRule,
  hasTaskListRules,
  pageAllowsAnyOrder,
  taskAllowsAnyOrder
} from './task-list-config.js'
import TaskListPageController from './task-list-page.controller.js'
import {
  canAccessTaskPage,
  findParcelActionsTaskPages,
  getTaskPages,
  getTaskProgress,
  isTaskListChoice,
  resolveTaskPagePath
} from './task-list-progress.js'

export { canAccessTaskPage, getTaskProgress, isTaskListCheckpoint } from './task-list-progress.js'

/** @import { FormSubmissionState } from '@defra/forms-engine-plugin/engine/types.js' */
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
 * Finds the task list page path from the model
 * @param {object} model - The form model
 * @returns {string|undefined} The path to the task list page, or undefined if not found
 */
export function getTaskListPath(model) {
  const taskListPage = model.pages.find((page) => page instanceof TaskListPageController)
  return taskListPage?.path ?? undefined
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

function getQuestionOrderHints(task, questions, config) {
  const availableQuestions = questions.filter(
    ({ canOpen, completed }) => canOpen && (!config.autoHideCompletionHints || !completed)
  )
  const availableCounts = new Map()
  for (const { anyOrder, group } of availableQuestions) {
    if (anyOrder) {
      availableCounts.set(group, (availableCounts.get(group) ?? 0) + 1)
    }
  }

  const hint = getPageAnyOrderHint(config)
  return {
    ...(task.anyOrder && { orderGroup: task.group, countsForOrderHint: availableQuestions.length > 0 }),
    ...(hint && [...availableCounts.values()].some((count) => count > 1) && { pageAnyOrderHint: hint })
  }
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
  const taskList = [...progress.tasks.values()].filter((task) => task.visible)
  const hrefFor = (page) => `${model.serviceUrl}${resolveTaskPagePath(page, state, formModel)}`

  if (config.showQuestions === false) {
    const items = taskList.map((task) => {
      const canOpen = ({ visible, page }) => visible && (!hasRules || canAccessTaskPage(progress, page))
      const resuming = task.started && !task.completed
      const exitTrigger = task.pages.find((entry) => entry.exits && canOpen(entry))
      const destination =
        exitTrigger ?? task.pages.find((entry) => (!resuming || entry.completed === false) && canOpen(entry))
      const available = task.available && Boolean(destination)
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
      const questions = task.pages
        .filter((entry) => entry.completed !== null)
        .map((entry) => {
          const { page, completed, available } = entry
          const canOpen =
            (task.available && available && (!hasRules || canAccessTaskPage(progress, page))) ||
            (completed && !hasRules)
          return { ...entry, canOpen }
        })
      return {
        title: task.title,
        items: questions.map(({ page, completed, started, canOpen }) =>
          createTaskItem(
            getTaskTitle(page, formModel),
            getStatus(completed, started, canOpen),
            canOpen ? hrefFor(page) : undefined,
            config
          )
        ),
        ...getQuestionOrderHints(task, questions, config)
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
  const showQuestions = config.showQuestions !== false
  const entries = showQuestions
    ? tasks
    : (tasks[0]?.items ?? []).map((item) => ({
        title: '',
        items: [item],
        orderGroup: item.orderGroup,
        countsForOrderHint: item.countsForOrderHint
      }))
  const groups = groupTaskLists(entries, getAnyOrderHint(config))
  if (showQuestions) {
    return groups
  }

  return groups.map(({ hint, lists }) => ({ hint, lists: [{ title: '', items: lists.flatMap((list) => list.items) }] }))
}

/**
 * @param {Task[]} entries
 * @param {string | undefined} hint
 */
function groupTaskLists(entries, hint) {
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

  return groups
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

function getNextPathWithinTask(page, nextPage, nextPath, state, config) {
  const { model, pageDef } = page
  const sameSection = nextPage?.pageDef?.section === pageDef.section

  // Keep intermediate pages that do not appear as task list rows, such as consent.
  if (sameSection && !isTaskListChoice(nextPage.pageDef, model, config)) {
    return nextPath
  }

  const progress = getTaskProgress(model.def, model, state, config)
  const task = progress.tasks.get(pageDef.section)
  const currentIndex = progress.pageIndexes.get(pageDef.path)
  const next = task?.pages.find(
    (entry) =>
      progress.pageIndexes.get(entry.page.path) > currentIndex &&
      entry.completed === false &&
      canAccessTaskPage(progress, entry.page)
  )
  if (next) {
    return next.page.path === nextPath?.split('?')[0] ? nextPath : next.page.path
  }

  return sameSection ? (getTaskListPath(model) ?? nextPath) : undefined
}

function shouldReturnToTaskList(page, nextPage, config) {
  const { model, pageDef } = page
  const { returnAfterSection = true } = config
  const leavesSection = !nextPage || (nextPage.section && nextPage.section !== page.section)
  const nextSection = nextPage?.pageDef?.section
  if (
    leavesSection &&
    (returnAfterSection || taskAllowsAnyOrder(config, pageDef.section) || taskAllowsAnyOrder(config, nextSection))
  ) {
    return true
  }

  return (
    nextSection === pageDef.section &&
    (pageAllowsAnyOrder(config, pageDef) || pageAllowsAnyOrder(config, nextPage.pageDef)) &&
    isTaskListChoice(nextPage.pageDef, model, config)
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

  if (!pageDef.section) {
    return nextPath
  }

  const nextPagePath = nextPath?.split('?')[0]
  const nextPage = model.pages.find((p) => p.path === nextPagePath)
  if (nextPage?.pageDef?.controller === 'TerminalPageController') {
    return nextPath
  }

  const config = getTaskListConfig(model.def)
  if (state && continuesWithinTask(model, pageDef, config)) {
    const taskPath = getNextPathWithinTask(page, nextPage, nextPath, state, config)
    if (taskPath !== undefined) {
      return taskPath
    }
  }

  return shouldReturnToTaskList(page, nextPage, config) ? (getTaskListPath(model) ?? nextPath) : nextPath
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
