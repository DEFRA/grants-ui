export function getTaskListConfig(definition, taskListPath) {
  const firstPath = definition?.pages?.find(({ controller }) => controller === 'TaskListPageController')?.path
  const path = taskListPath ?? firstPath
  const { pageConfig, tasklist } = definition?.metadata ?? {}
  const config = pageConfig?.[path]?.taskList
  const legacy = !firstPath || path === firstPath ? tasklist : undefined
  return config && legacy ? { ...legacy, ...config } : (config ?? legacy ?? {})
}

export function hasTaskListRules(config) {
  const { showQuestions, taskRules, pageRules } = config
  return Boolean(taskRules || (showQuestions !== false && pageRules))
}

export function getTaskRule(config, section) {
  return config.taskRules?.[section]
}

export function taskAllowsAnyOrder(config, section) {
  return getTaskRule(config, section)?.completionOrder === 'any'
}

export function pageAllowsAnyOrder(config, pageDef) {
  if (!pageDef.section || config.showQuestions === false) {
    return false
  }

  const rule = config.pageRules?.[pageDef.path]
  return (rule?.completionOrder ?? getTaskRule(config, pageDef.section)?.pageCompletionOrder) === 'any'
}

export function getAnyOrderHint(config) {
  const { anyOrderHint } = config
  if (typeof anyOrderHint === 'string') {
    return anyOrderHint.trim()
  }
  return anyOrderHint === false ? '' : 'You can complete these tasks in any order'
}

export function getPageAnyOrderHint(config) {
  const { pageAnyOrderHint, anyOrderHint } = config
  if (typeof pageAnyOrderHint === 'string') {
    return pageAnyOrderHint.trim()
  }
  return pageAnyOrderHint === false || anyOrderHint === false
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
