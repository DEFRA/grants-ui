import { configureFormDefinition, hoistPageConfig } from './services/form.js'
import { catchAll } from '../helpers/errors.js'
import { log } from '../helpers/logging/log.js'
import { LogCodes } from '../helpers/logging/log-codes.js'
import { SystemError } from '../utils/errors/SystemError.js'

vi.unmock('@defra/forms-model')

function definition(taskList) {
  return {
    pages: [
      { path: '/tasks', controller: 'TaskListPageController', config: { taskList } },
      { path: '/question', section: 'eligibility' }
    ],
    conditions: [{ id: 'show-eligibility', items: [] }]
  }
}

describe('task list rule validation during form definition loading', () => {
  it('accepts existing references and supported completion orders after hoisting page config', () => {
    const form = definition({
      taskRules: { eligibility: { condition: 'show-eligibility', completionOrder: 'any', pageCompletionOrder: 'any' } },
      pageRules: { '/question': { completionOrder: 'sequential' } }
    })

    expect(configureFormDefinition(hoistPageConfig(form))).toBe(form)
  })

  it.each([
    [{ taskRules: { missing: {} } }, 'taskRules.missing'],
    [{ taskRules: { eligibility: { condition: 'missing' } } }, 'taskRules.eligibility.condition'],
    [{ taskRules: { eligibility: { completionOrder: 'parallel' } } }, 'taskRules.eligibility.completionOrder'],
    [{ taskRules: { eligibility: { pageCompletionOrder: 'parallel' } } }, 'taskRules.eligibility.pageCompletionOrder'],
    [{ pageRules: { '/missing': {} } }, 'pageRules./missing'],
    [{ pageRules: { '/question': { completionOrder: 'parallel' } } }, 'pageRules./question.completionOrder']
  ])('rejects invalid rule settings %j', (taskList, setting) => {
    const form = hoistPageConfig(definition(taskList))

    expect(() => configureFormDefinition(form)).toThrow(
      expect.objectContaining({
        message: `Invalid task list setting ${setting} on page /tasks`,
        details: expect.objectContaining({ status: 500, source: 'validateTaskListRules' })
      })
    )
  })

  it('validates the legacy metadata that the first task list inherits', () => {
    const form = hoistPageConfig(definition({ showQuestions: false }))
    form.metadata.tasklist = { taskRules: { eligibility: { condition: 'missing' } } }

    expect(() => configureFormDefinition(form)).toThrow(SystemError)
  })

  it('renders a server error and logs an invalid rule once through the global handler', () => {
    vi.mocked(log).mockClear()
    const form = hoistPageConfig(definition({ pageRules: { '/missing': {} } }))
    const configure = vi.fn(() => configureFormDefinition(form))
    expect(configure).toThrow(SystemError)
    expect(log).not.toHaveBeenCalled()

    const request = { response: configure.mock.results[0].value }
    const toolkit = {
      view: vi.fn().mockReturnThis(),
      code: vi.fn().mockReturnThis(),
      request: { app: { model: null } }
    }
    catchAll(request, toolkit)

    expect(toolkit.view).toHaveBeenCalledWith('errors/500', { supportEmail: null })
    expect(toolkit.code).toHaveBeenCalledWith(500)
    expect(log).toHaveBeenCalledExactlyOnceWith(
      LogCodes.SYSTEM.SERVER_ERROR,
      expect.objectContaining({ source: 'validateTaskListRules', status: 500 }),
      request
    )
  })
})
