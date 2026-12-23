import { isConditionWrapperV2 } from '@defra/forms-model'
import { SystemError } from '../utils/errors/SystemError.js'
import { getTaskListConfig } from '../../task-list/task-list-config.js'
import { getTaskPages } from '../../task-list/task-list-progress.js'

/**
 * @param {import('@defra/forms-model').FormDefinition} definition
 */
export function validateTaskListRules(definition) {
  const pages = /** @type {{ path: string, controller?: string }[]} */ (definition.pages ?? [])
  const taskListPages = pages.filter(({ controller }) => controller === 'TaskListPageController')
  const paths = taskListPages.length ? taskListPages.map(({ path }) => path) : [undefined]
  const taskLists = paths
    .map((path) => ({ ...getTaskListConfig(definition, path), path }))
    .filter(({ taskRules, pageRules }) => taskRules || pageRules)
  if (!taskLists.length) {
    return
  }
  const sections = new Set(getTaskPages({ pages }).map(({ section }) => section))
  const pagePaths = new Set(pages.map(({ path }) => path))
  const conditions = new Set(
    (definition.conditions ?? []).map((condition) => (isConditionWrapperV2(condition) ? condition.id : condition.name))
  )

  for (const { path, taskRules, pageRules } of taskLists) {
    validateTaskRules(path, taskRules, sections, conditions)
    validatePageRules(path, pageRules, pagePaths)
  }
}

function validateTaskRules(path, rules, sections, conditions) {
  for (const [section, rule] of Object.entries(rules ?? {})) {
    const setting = `taskRules.${section}`
    if (!sections.has(section)) {
      throw invalidRule(path, setting, 'Must reference a section used by a task page')
    }
    if (rule?.condition !== undefined && !conditions.has(rule.condition)) {
      throw invalidRule(path, `${setting}.condition`, `Unknown form condition '${rule.condition}'`)
    }
    validateCompletionOrder(path, `${setting}.completionOrder`, rule?.completionOrder)
    validateCompletionOrder(path, `${setting}.pageCompletionOrder`, rule?.pageCompletionOrder)
  }
}

function validatePageRules(path, rules, pagePaths) {
  for (const [pagePath, rule] of Object.entries(rules ?? {})) {
    const setting = `pageRules.${pagePath}`
    if (!pagePaths.has(pagePath)) {
      throw invalidRule(path, setting, 'Must reference an existing page path')
    }
    validateCompletionOrder(path, `${setting}.completionOrder`, rule?.completionOrder)
  }
}

function validateCompletionOrder(path, setting, order) {
  if (order !== undefined && order !== 'any' && order !== 'sequential') {
    throw invalidRule(path, setting, 'Must be any or sequential')
  }
}

function invalidRule(path, setting, reason) {
  const pageContext = path ? ` on page ${path}` : ''
  return new SystemError({
    message: `Invalid task list setting ${setting}${pageContext}`,
    source: 'validateTaskListRules',
    reason,
    status: 500
  })
}
