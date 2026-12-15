import {
  getAnyOrderHint,
  getPageAnyOrderHint,
  getTaskListConfig,
  pageAllowsAnyOrder,
  taskAllowsAnyOrder
} from './task-list-config.js'

describe('task list configuration', () => {
  const first = { path: '/tasks', controller: 'TaskListPageController' }
  const second = { path: '/review-tasks', controller: 'TaskListPageController' }
  const firstConfig = { anyOrderHint: 'Choose a task' }
  const secondConfig = { anyOrderHint: false, showQuestions: false }

  it('resolves settings by task list page path', () => {
    const definition = {
      pages: [first, second],
      metadata: { pageConfig: { '/tasks': { taskList: firstConfig }, '/review-tasks': { taskList: secondConfig } } }
    }

    expect(getTaskListConfig(definition)).toBe(firstConfig)
    expect(getTaskListConfig(definition, '/tasks')).toBe(firstConfig)
    expect(getTaskListConfig(definition, '/review-tasks')).toBe(secondConfig)
  })

  it('reads task and page rules from legacy task list metadata', () => {
    const legacy = {
      showAnyOrderHint: false,
      tasks: { task: { completionOrder: 'any' } },
      pages: { '/question': { completionOrder: 'any' } }
    }
    const config = getTaskListConfig({ pages: [first], metadata: { tasklist: legacy } })
    expect(config).toBe(legacy)
    expect(taskAllowsAnyOrder(config, 'task')).toBe(true)
    expect(pageAllowsAnyOrder(config, { path: '/question', section: 'task' })).toBe(true)
    expect(getAnyOrderHint(config)).toBe('')
  })

  it('lets the first task list override the hint while retaining legacy ordering', () => {
    const legacy = { tasks: { task: { completionOrder: 'any' } }, showAnyOrderHint: false }
    const definition = {
      pages: [first, second],
      metadata: { tasklist: legacy, pageConfig: { '/tasks': { taskList: firstConfig } } }
    }

    const config = getTaskListConfig(definition)
    expect(taskAllowsAnyOrder(config, 'task')).toBe(true)
    expect(getAnyOrderHint(config)).toBe(firstConfig.anyOrderHint)
    expect(getTaskListConfig(definition, '/review-tasks')).toEqual({})
  })

  it('applies page rules only within tasks and trims custom hint text', () => {
    const config = { anyOrderHint: '  Choose a task  ', pageRules: { '/question': { completionOrder: 'any' } } }
    expect(pageAllowsAnyOrder(config, { path: '/question' })).toBe(false)
    expect(getAnyOrderHint(config)).toBe('Choose a task')
    expect(getAnyOrderHint({ anyOrderHint: ' ' })).toBe('')
  })

  it('uses the new task group wording when the previous default was configured explicitly', () => {
    expect(getAnyOrderHint({ anyOrderHint: 'Complete in any order' })).toBe(getAnyOrderHint({}))
  })

  it('lets form definitions customise or hide the question hint independently', () => {
    expect(getPageAnyOrderHint({ anyOrderHint: false })).toBe('')
    expect(getPageAnyOrderHint({ anyOrderHint: false, pageAnyOrderHint: '  Choose a question  ' })).toBe(
      'Choose a question'
    )
    expect(getPageAnyOrderHint({ anyOrderHint: 'Choose a task', pageAnyOrderHint: false })).toBe('')
  })
})
