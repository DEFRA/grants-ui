export function getTaskListConfig(definition, taskListPath) {
  const firstPath = definition?.pages?.find(({ controller }) => controller === 'TaskListPageController')?.path
  const path = taskListPath ?? firstPath
  const { pageConfig, tasklist } = definition?.metadata ?? {}
  const config = pageConfig?.[path]?.taskList
  const legacy = !firstPath || path === firstPath ? tasklist : undefined
  return config && legacy ? { ...legacy, ...config } : (config ?? legacy ?? {})
}

export function hasTaskListRules(config) {
  const { showQuestions, tasks, taskRules, pages, pageRules } = config
  return Boolean(taskRules || tasks || (showQuestions !== false && (pageRules || pages)))
}

export function getTaskRule(config, section) {
  return config.taskRules?.[section] ?? config.tasks?.[section]
}

function getCompletionOrder(rule) {
  if (rule?.completionOrder != null) {
    return rule.completionOrder
  }
  return typeof rule?.completeInOrder === 'boolean' ? (rule.completeInOrder ? 'sequential' : 'any') : undefined
}

export function taskAllowsAnyOrder(config, section) {
  return getCompletionOrder(getTaskRule(config, section)) === 'any'
}

export function pageAllowsAnyOrder(config, pageDef) {
  if (!pageDef.section || config.showQuestions === false) {
    return false
  }

  const rule = config.pageRules?.[pageDef.path] ?? config.pages?.[pageDef.path]
  return (getCompletionOrder(rule) ?? getTaskRule(config, pageDef.section)?.pageCompletionOrder) === 'any'
}

export function getAnyOrderHint(config) {
  const { anyOrderHint, showAnyOrderHint } = config
  const defaultHint = 'You can complete these tasks in any order'
  if (typeof anyOrderHint === 'string') {
    const hint = anyOrderHint.trim()
    return hint === 'Complete in any order' ? defaultHint : hint
  }
  return anyOrderHint === false || showAnyOrderHint === false ? '' : defaultHint
}

export function getPageAnyOrderHint(config) {
  const { pageAnyOrderHint, anyOrderHint, showAnyOrderHint } = config
  if (typeof pageAnyOrderHint === 'string') {
    return pageAnyOrderHint.trim()
  }
  return pageAnyOrderHint === false || anyOrderHint === false || showAnyOrderHint === false
    ? ''
    : 'You can answer the available questions in any order'
}

export function evaluateCondition(model, name, evaluationState) {
  return Boolean(model?.conditions?.[name]?.fn(evaluationState))
}

export function isTaskVisible(model, config, section, evaluationState) {
  const name = section && getTaskRule(config, section)?.condition
  return !name || evaluateCondition(model, name, evaluationState)
}
