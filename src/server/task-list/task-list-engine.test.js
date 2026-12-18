import { randomUUID } from 'node:crypto'
import { FormModel } from '@defra/forms-engine-plugin/engine/models/FormModel.js'
import { redirectOrMakeHandler } from '@defra/forms-engine-plugin/engine/routes/index.js'
import { CURRENT_PAGE_PATH_KEY, STATE_NOT_YET_VALIDATED } from '@defra/forms-engine-plugin'
import { createPageRenderer } from '~/src/server/common/test-helpers/component-helpers.js'
import TaskListPageController from './task-list-page.controller.js'
import TaskPageController from './task-page.controller.js'
import { getBlockedTaskPageRedirect } from './task-list-engine.js'
import { getTaskRelevantState } from './task-list-answers.js'
import { preserveDeferredRepeatDraft } from './task-list-repeat-resume.js'
import { getTaskListConfig } from './task-list-config.js'
import { buildTaskListData, getCompletionStats, groupTaskListData } from './task-list.helper.js'

vi.unmock('@defra/forms-model')
vi.unmock('@defra/forms-engine-plugin')
vi.mock('@defra/forms-engine-plugin/controllers/QuestionPageController.js', () =>
  vi.importActual('@defra/forms-engine-plugin/engine/pageControllers/QuestionPageController.js')
)

function createJourney(
  showQuestions,
  {
    conditionalPrerequisite = false,
    conditionalChoice = false,
    allPages = false,
    pageOrder,
    anyOrderHint,
    pageAnyOrderHint,
    autoHideCompletionHints,
    terminalPlacement,
    sectionedTerminal = false,
    CheckDetailsController
  } = {}
) {
  const sections = Array.from({ length: 6 }, (_, index) => ({
    id: randomUUID(),
    name: `task-${index + 1}`,
    title: `Task ${index + 1}`
  }))
  const [first, second, third, fourth, fifth, sixth] = sections
  const include = { id: randomUUID(), name: 'include', type: 'YesNoField', title: 'Include Task 4?' }
  const details = { id: randomUUID(), name: 'details', type: 'YesNoField', title: 'Include details?' }
  const stop = { id: randomUUID(), name: 'stop', type: 'YesNoField', title: 'Does the application need to stop?' }
  const conditionFor = (component) => ({
    id: randomUUID(),
    displayName: component.title,
    items: [{ id: randomUUID(), componentId: component.id, operator: 'is', type: 'BooleanValue', value: true }]
  })
  const taskCondition = conditionFor(include)
  const pageCondition = conditionFor(details)
  const stopCondition = conditionFor(stop)
  const hasStopQuestion = ['after-hidden', 'after-unsectioned'].includes(terminalPlacement)
  const question = (name) => ({ id: randomUUID(), name, type: 'TextField', title: name })
  const choices = {
    id: randomUUID(),
    name: 'choices',
    title: 'Choices',
    type: 'string',
    items: [
      { id: randomUUID(), text: 'Conditional choice', value: 'conditional', condition: taskCondition.id },
      { id: randomUUID(), text: 'Other choice', value: 'other' }
    ]
  }
  const secondQuestion = conditionalChoice
    ? { ...question('second'), type: 'RadiosField', list: choices.id }
    : question('second')
  const page = (name, section, component = question(name), condition) => ({
    id: randomUUID(),
    path: `/${name}`,
    title: name,
    controller: 'TaskPageController',
    section: section.id,
    components: [component],
    ...(condition && { condition })
  })
  const terminalPage = (placement, condition) =>
    terminalPlacement === placement
      ? [
          {
            id: randomUUID(),
            path: '/terminal',
            title: 'Cannot continue',
            controller: 'TerminalPageController',
            components: [],
            ...(sectionedTerminal && { section: second.id }),
            ...(condition && { condition })
          }
        ]
      : []
  const model = new FormModel(
    {
      name: 'Task rules test',
      engine: 'V2',
      schema: 2,
      sections,
      conditions: [taskCondition, pageCondition, ...(hasStopQuestion ? [stopCondition] : [])],
      lists: conditionalChoice ? [choices] : [],
      metadata: {
        ...(CheckDetailsController && { detailsPage: {} }),
        pageConfig: {
          '/tasks': {
            taskList: {
              showQuestions,
              ...(autoHideCompletionHints !== undefined && { autoHideCompletionHints }),
              ...(anyOrderHint !== undefined && { anyOrderHint }),
              ...(pageAnyOrderHint !== undefined && { pageAnyOrderHint }),
              taskRules: {
                ...(allPages && { [second.id]: { pageCompletionOrder: 'any' } }),
                [third.id]: { completionOrder: 'any' },
                [fourth.id]: { completionOrder: 'any', condition: taskCondition.id },
                [fifth.id]: { completionOrder: 'any' }
              },
              pageRules: {
                ...(!allPages && { '/second': { completionOrder: 'any' }, '/more': { completionOrder: 'any' } }),
                ...(pageOrder && { '/more': { completionOrder: pageOrder } }),
                '/outside': { completionOrder: 'any' }
              }
            }
          }
        }
      },
      pages: [
        { id: randomUUID(), path: '/tasks', title: 'Tasks', controller: 'TaskListPageController', components: [] },
        page('include', first, include),
        page('second', second, secondQuestion, conditionalPrerequisite ? taskCondition.id : undefined),
        ...terminalPage('after-second', taskCondition.id),
        ...(CheckDetailsController
          ? [{ ...page('check-details', second), controller: 'CheckDetailsController', components: [] }]
          : []),
        ...(terminalPlacement === 'after-hidden' ? [page('stop', second, stop)] : []),
        page('more', second, question('more'), terminalPlacement === 'after-hidden' ? pageCondition.id : undefined),
        ...terminalPage('after-more', taskCondition.id),
        ...terminalPage('after-hidden', stopCondition.id),
        {
          ...page('third', third),
          controller: 'RepeatPageController',
          repeat: { options: { name: 'items', title: 'Item' }, schema: { min: 1, max: 3 } }
        },
        page('details', fourth, details),
        page('extra', fourth, question('extra'), pageCondition.id),
        ...terminalPage('in-conditional-task'),
        ...(terminalPlacement === 'after-unsectioned'
          ? [{ ...page('eligibility', fourth, stop), section: undefined }]
          : []),
        ...terminalPage('after-unsectioned', stopCondition.id),
        page('fifth', fifth),
        ...terminalPage('after-fifth', taskCondition.id),
        page('sixth', sixth),
        { ...page('outside', sixth), section: undefined },
        { id: randomUUID(), path: '/summary', title: 'Check your answers', controller: 'SummaryPageController' },
        {
          id: randomUUID(),
          path: '/declaration',
          title: 'Declaration',
          controller: 'DeclarationPageController',
          components: []
        },
        ...terminalPage('after-declaration')
      ]
    },
    { basePath: 'grant' },
    { formsService: { getFormMetadata: async () => ({}) } },
    {
      TaskListPageController,
      TaskPageController,
      DeclarationPageController: TaskPageController,
      ...(CheckDetailsController && { CheckDetailsController })
    }
  )
  model.pageMap.get('/details').derivedState = { stateKeys: ['calculatedDetails'] }

  let state = { $$__referenceNumber: 'test-reference' }
  const cacheService = {
    getState: async () => structuredClone(state),
    setState: async (request, updated) => {
      state = structuredClone(preserveDeferredRepeatDraft(request, updated))
      return updated
    },
    getFlash: () => undefined
  }
  const h = {
    continue: Symbol('continue'),
    redirect: (location) => ({ location, code: () => ({ location }) }),
    view: (view, viewModel) => ({ view, viewModel })
  }

  const list = () => buildTaskListData({ serviceUrl: '/grant', page: { def: model.def } }, model, state)
  return {
    model,
    state: () => state,
    summaryState: (context) => getTaskRelevantState(model, context),
    complete(patch) {
      state = { ...state, ...patch }
    },
    list,
    groups() {
      return groupTaskListData(list(), getTaskListConfig(model.def))
    },
    stats() {
      return getCompletionStats({ page: { def: model.def } }, model, state)
    },
    async visit(path, payload, query = {}) {
      const [pagePath, itemId] = path.split('/')
      const request = {
        method: payload ? 'post' : 'get',
        payload,
        url: new URL(`http://localhost/grant/${path}`),
        params: { slug: 'grant', path: pagePath, itemId },
        query,
        app: { model },
        yar: { flash: () => [] },
        server: { plugins: { 'forms-engine-plugin': { cacheService } } }
      }
      return redirectOrMakeHandler(
        request,
        h,
        (_request, _h, context) => {
          const redirect = getBlockedTaskPageRedirect(context)
          return redirect ? { location: redirect } : h.continue
        },
        (resolved, context) => (payload ? resolved.makePostRouteHandler()(request, context, h) : context)
      )
    }
  }
}

const notStarted = 'Not started'
const cannotStart = 'Cannot start yet'
const completed = 'Completed'
const cannotContinue = 'Cannot continue'
const taskOrderCopy = 'You can complete these tasks in any order'
const questionOrderCopy = 'You can answer the available questions in any order'
const statuses = ({ items }) => items.map(({ status }) => status.tag.text)
const repeatAnswer = () => [{ third: 'one item', itemId: randomUUID() }]
const completedTasks = () => ({
  include: false,
  second: 'Second',
  more: 'More',
  items: repeatAnswer(),
  fifth: 'Fifth',
  sixth: 'Sixth',
  outside: 'Outside'
})
const renderTaskList = createPageRenderer(import.meta.url, 'views/task-list-page.html', { pageTitle: 'Tasks' })

describe('task rules with the forms engine', () => {
  it('links back to the question that routes to a terminal page in a task-only list', async () => {
    const journey = createJourney(false, { terminalPlacement: 'after-second' })
    journey.complete({ include: true })

    expect(await journey.visit('second', { second: 'Answered' })).toEqual({ location: '/grant/terminal' })
    const { items } = journey.list()[0]
    expect(items[1]).toMatchObject({ status: { tag: { text: 'In progress' } }, href: '/grant/second' })
    expect(items[2]).toMatchObject({ status: { tag: { text: cannotStart } } })
    expect((await journey.visit('second')).payload.second).toBe('Answered')
    expect((await journey.visit('terminal')).paths.at(-1)).toBe('/terminal')
    expect(await journey.visit('more')).toEqual({ location: '/grant/tasks' })
  })

  it.each([false, true])(
    'opens a terminal page with an unfinished any-order question (sectioned=%s)',
    async (sectionedTerminal) => {
      const journey = createJourney(true, { allPages: true, terminalPlacement: 'after-more', sectionedTerminal })
      journey.complete({ include: true })

      expect(await journey.visit('more', { more: 'Answered first' })).toEqual({ location: '/grant/terminal' })
      expect((await journey.visit('terminal')).paths.at(-1)).toBe('/terminal')
      expect(journey.state()).toMatchObject({ more: 'Answered first' })
      expect(journey.state().second).toBeUndefined()
      expect(await journey.visit('declaration', { action: 'continue' })).toEqual({ location: '/grant/tasks' })
    }
  )

  it('opens a terminal page with an unfinished any-order task', async () => {
    const journey = createJourney(false, { terminalPlacement: 'after-fifth' })
    journey.complete({ include: true, second: 'Second', more: 'More', details: false })

    expect(await journey.visit('fifth', { fifth: 'Answered first' })).toEqual({ location: '/grant/terminal' })
    expect((await journey.visit('terminal')).paths.at(-1)).toBe('/terminal')
    expect(journey.state().fifth).toBe('Answered first')
    expect(journey.state().items).toBeUndefined()
    expect(await journey.visit('summary')).toEqual({ location: '/grant/tasks' })
  })

  it('lets an applicant open and submit Check details in an any-order task', async () => {
    const { default: CheckDetailsController } = await import('../details-page/check-details.controller.js')
    const journey = createJourney(true, { allPages: true, CheckDetailsController })
    const detailsPage = journey.model.pageMap.get('/check-details')
    vi.spyOn(detailsPage, 'fetchAndProcessData').mockResolvedValue({ mappedData: {}, sections: [] })

    expect(await journey.visit('check-details')).toEqual({ location: '/grant/tasks' })
    journey.complete({ include: false })
    expect((await journey.visit('check-details')).paths.at(-1)).toBe('/check-details')
    expect(await journey.visit('check-details', { detailsConfirmed: 'true' })).toEqual({ location: '/grant/more' })
    expect(journey.state().detailsConfirmed).toBe(true)
    expect(journey.state().second).toBeUndefined()

    expect(await journey.visit('check-details', { detailsConfirmed: 'false' })).toEqual({
      location: '/grant/update-details'
    })
    expect((await journey.visit('update-details')).paths.at(-1)).toBe('/update-details')
  })

  it('links back to the last visible task page when a hidden page precedes the terminal page', async () => {
    const journey = createJourney(false, { terminalPlacement: 'after-hidden' })
    journey.complete({ include: false, second: 'Second' })

    expect(await journey.visit('stop', { stop: 'true' })).toEqual({ location: '/grant/terminal' })
    expect(journey.list()[0].items[1].href).toBe('/grant/stop')
    expect((await journey.visit('terminal')).paths.at(-1)).toBe('/terminal')
    expect(await journey.visit('stop', { stop: 'false' })).toEqual({ location: '/grant/tasks' })
    expect(journey.list()[0].items[2].href).toBe('/grant/third')
  })

  it('links to the newly required question when the exit question becomes unavailable', async () => {
    const journey = createJourney(false, { terminalPlacement: 'after-more', conditionalPrerequisite: true })
    journey.complete({ include: false, more: 'Saved earlier' })

    expect(await journey.visit('include', { include: 'true' })).toEqual({ location: '/grant/tasks' })
    expect(journey.list()[0].items[1]).toMatchObject({
      href: '/grant/second',
      status: { tag: { text: 'In progress' } }
    })
    expect(await journey.visit('terminal')).toEqual({ location: '/grant/tasks' })
    expect((await journey.visit('second')).paths.at(-1)).toBe('/second')
    expect(journey.state().more).toBe('Saved earlier')
  })

  it('lets the engine skip an unsectioned terminal page that belongs to a hidden task', async () => {
    const journey = createJourney(false, { terminalPlacement: 'in-conditional-task' })
    journey.complete(completedTasks())

    expect(journey.stats().isComplete).toBe(true)
    const context = await journey.visit('summary')
    expect(context.paths).toContain('/summary')
    expect(context.paths).not.toContain('/terminal')
  })

  it('honours a standalone terminal page after a hidden task and an unsectioned question', async () => {
    const journey = createJourney(false, { terminalPlacement: 'after-unsectioned' })
    journey.complete(completedTasks())

    expect(await journey.visit('eligibility', { stop: 'true' })).toEqual({ location: '/grant/terminal' })
    expect((await journey.visit('terminal')).paths.at(-1)).toBe('/terminal')
    expect(await journey.visit('summary')).toEqual({ location: '/grant/terminal' })
    expect(await journey.visit('declaration', { action: 'continue' })).toEqual({ location: '/grant/terminal' })
    expect(journey.state().stop).toBe(true)

    await journey.visit('eligibility', { stop: 'false' })
    expect((await journey.visit('summary')).paths.at(-1)).toBe('/summary')
    expect((await journey.visit('declaration')).paths.at(-1)).toBe('/declaration')
  })

  it('does not block Check answers or Declaration for a trailing unconditional terminal page', async () => {
    const journey = createJourney(false, { terminalPlacement: 'after-declaration' })
    journey.complete(completedTasks())

    expect(journey.stats().isComplete).toBe(true)
    expect((await journey.visit('summary')).paths).toContain('/summary')
    expect((await journey.visit('declaration')).paths).toContain('/declaration')
  })

  it('unlocks a group of tasks after its prerequisites and waits for the whole group before unlocking the next task', async () => {
    const journey = createJourney(false)
    const taskStatuses = () => statuses(journey.list()[0])
    expect(taskStatuses()).toEqual([notStarted, cannotStart, cannotStart, cannotStart, cannotStart])
    expect(await journey.visit('more', { more: 'Too early' })).toEqual({ location: '/grant/tasks' })
    journey.complete({ include: true })
    expect(taskStatuses()).toEqual([completed, notStarted, cannotStart, cannotStart, cannotStart, cannotStart])
    journey.complete({ second: 'Second', more: 'More' })
    expect(taskStatuses()).toEqual([completed, completed, notStarted, notStarted, notStarted, cannotStart])
    expect(journey.groups().map(({ hint }) => hint)).toEqual([undefined, taskOrderCopy, undefined])

    // The earlier repeat page has no saved list yet.
    expect(await journey.visit('fifth', { fifth: 'Done first' })).toEqual({ location: '/grant/tasks' })
    expect(taskStatuses()).toEqual([completed, completed, notStarted, notStarted, completed, cannotStart])
    journey.complete({ items: repeatAnswer(), details: false })
    expect(taskStatuses()).toEqual([completed, completed, completed, completed, completed, notStarted])
  })

  it.each([undefined, false, true])(
    'updates task and page order hints (autoHideCompletionHints=%s)',
    async (autoHideCompletionHints) => {
      const journey = createJourney(true, { autoHideCompletionHints })
      const retainedQuestionHint = autoHideCompletionHints ? undefined : questionOrderCopy
      const taskGroup = () => journey.groups().find(({ hint }) => hint === taskOrderCopy)

      expect(journey.list()[1].pageAnyOrderHint).toBeUndefined()
      expect(taskGroup()).toBeUndefined()
      journey.complete({ include: false })
      expect(statuses(journey.list()[1])).toEqual([notStarted, notStarted])
      expect(journey.list()[1].pageAnyOrderHint).toBe(questionOrderCopy)
      expect(journey.groups()).toHaveLength(1)
      expect(await journey.visit('more', { more: 'Done first' })).toEqual({ location: '/grant/tasks' })
      expect(statuses(journey.list()[1])).toEqual([notStarted, completed])
      expect(journey.list()[1].pageAnyOrderHint).toBe(retainedQuestionHint)
      expect(statuses(journey.list()[2])).toEqual([cannotStart])
      expect(await journey.visit('second', { second: 'Done second' })).toEqual({ location: '/grant/tasks' })
      expect(journey.list()[1].pageAnyOrderHint).toBe(retainedQuestionHint)
      expect(statuses(journey.list()[2])).toEqual([notStarted])
      expect(taskGroup()?.lists.map(({ title }) => title)).toEqual(['Task 3', 'Task 5'])
      expect(taskGroup().lists[0].pageAnyOrderHint).toBeUndefined()

      await journey.visit('fifth', { fifth: 'Done first' })
      expect(taskGroup()?.hint).toBe(autoHideCompletionHints ? undefined : taskOrderCopy)
      journey.complete({ items: repeatAnswer() })
      expect(taskGroup()?.hint).toBe(autoHideCompletionHints ? undefined : taskOrderCopy)

      const $ = renderTaskList({ tasks: journey.list(), taskGroups: journey.groups(), showCompletionStatus: false })
      expect($('.app-task-list__group')).toHaveLength(autoHideCompletionHints ? 0 : 1)
      expect($('.app-task-list__order-hint')).toHaveLength(autoHideCompletionHints ? 0 : 2)
    }
  )

  it.each([false, true])(
    'updates the any-order group in the task-only list (autoHideCompletionHints=%s)',
    (autoHideCompletionHints) => {
      const journey = createJourney(false, { autoHideCompletionHints })
      journey.complete({ include: true, second: 'Second', more: 'More', fifth: 'Fifth' })
      const groupedStatuses = () =>
        journey
          .groups()
          .find(({ hint }) => hint === taskOrderCopy)
          ?.lists.map(statuses)
      expect(groupedStatuses()).toEqual([[notStarted, notStarted, completed]])

      journey.complete({ details: false })
      expect(groupedStatuses()).toEqual(autoHideCompletionHints ? undefined : [[notStarted, completed, completed]])

      journey.complete({ items: repeatAnswer() })
      expect(groupedStatuses()).toEqual(autoHideCompletionHints ? undefined : [[completed, completed, completed]])
    }
  )

  it('shows a custom hint once per section when its pages can be completed in any order', async () => {
    const journey = createJourney(true, { allPages: true, pageAnyOrderHint: 'Choose any available page' })
    journey.complete({ include: false })
    const { pageAnyOrderHint, items } = journey.list()[1]
    expect(pageAnyOrderHint).toBe('Choose any available page')
    expect(items.map(({ hint }) => hint)).toEqual([undefined, undefined])
    expect(await journey.visit('more', { more: 'Done first' })).toEqual({ location: '/grant/tasks' })
    expect(statuses(journey.list()[1])).toEqual([notStarted, completed])
    expect(journey.state().more).toBe('Done first')
    expect(statuses(journey.list()[2])).toEqual([cannotStart])
    expect(await journey.visit('second', { second: 'Done second' })).toEqual({ location: '/grant/tasks' })
  })

  it('continues forwards when the first question is answered first and honours the Check answers return URL', async () => {
    const journey = createJourney(true, { allPages: true })
    journey.complete({ include: false })
    expect(await journey.visit('second', { second: 'Done first' })).toEqual({ location: '/grant/more' })
    expect(await journey.visit('more', { more: 'Done second' })).toEqual({ location: '/grant/tasks' })
    expect(
      await journey.visit('second', { second: 'Changed', action: 'validate' }, { returnUrl: '/grant/summary' })
    ).toEqual({ location: '/grant/summary' })
  })

  it('lets an individual page stay sequential when its task defaults to any order', async () => {
    const journey = createJourney(true, { allPages: true, pageOrder: 'sequential' })
    journey.complete({ include: false })
    expect(statuses(journey.list()[1])).toEqual([notStarted, cannotStart])
    expect(journey.list()[1].pageAnyOrderHint).toBeUndefined()
    expect(await journey.visit('more', { more: 'Too early' })).toEqual({ location: '/grant/tasks' })
    expect(journey.state().more).toBeUndefined()
    expect(await journey.visit('second', { second: 'Done first' })).toEqual({ location: '/grant/more' })
    expect(statuses(journey.list()[1])).toEqual([completed, notStarted])
    expect(journey.list()[1].pageAnyOrderHint).toBeUndefined()
  })

  it('hides the section hint when disabled in the form definition', () => {
    const journey = createJourney(true, { allPages: true, anyOrderHint: false })
    journey.complete({ include: false })
    expect(statuses(journey.list()[1])).toEqual([notStarted, notStarted])
    expect(journey.list()[1].pageAnyOrderHint).toBeUndefined()
  })

  it('keeps pages in order when showQuestions is false and can hide the task hint', async () => {
    const journey = createJourney(false, { allPages: true, anyOrderHint: false })
    journey.complete({ include: true })
    expect(await journey.visit('more', { more: 'Too early' })).toEqual({ location: '/grant/tasks' })
    expect(journey.state().more).toBeUndefined()
    expect(await journey.visit('second', { second: 'Second' })).toEqual({ location: '/grant/more' })
    expect(await journey.visit('more', { more: 'More' })).toEqual({ location: '/grant/tasks' })
    expect(journey.groups().map(({ hint }) => hint)).toEqual([undefined])
    expect(
      journey
        .list()[0]
        .items.slice(2, 5)
        .map(({ hint }) => hint)
    ).toEqual([undefined, undefined, undefined])
    expect(statuses(journey.list()[0]).slice(2, 5)).toEqual([notStarted, notStarted, notStarted])
  })

  it.each([false, true])(
    'hides a task and its saved answers after an earlier answer changes (showQuestions=%s)',
    async (showQuestions) => {
      const journey = createJourney(showQuestions)
      journey.complete({
        include: true,
        second: 'Second',
        more: 'More',
        items: repeatAnswer(),
        details: true,
        extra: 'Conditional answer',
        fifth: 'Fifth',
        sixth: 'Sixth',
        additionalAnswers: { calculatedDetails: 123, applicationTotal: 456 }
      })

      expect(journey.stats()).toEqual({ completed: 8, total: 8, isComplete: true })
      const before = await journey.visit('outside')
      expect(before.relevantState).toMatchObject({ details: true, extra: 'Conditional answer' })

      await journey.visit('include', { include: 'false' })
      expect(journey.stats()).toEqual({ completed: 6, total: 6, isComplete: true })
      expect(await journey.visit('details')).toEqual({ location: '/grant/tasks' })
      expect(await journey.visit('extra', { extra: 'Stale POST' })).toEqual({ location: '/grant/tasks' })

      const after = await journey.visit('outside')
      expect(after.translator).toBeDefined()
      expect(after.paths).not.toEqual(expect.arrayContaining(['/details', '/extra']))
      expect(after.relevantState).not.toHaveProperty('details')
      expect(after.relevantState).not.toHaveProperty('extra')
      expect(after.state.extra).toBe('Conditional answer')
      expect(journey.summaryState(after)).not.toHaveProperty('extra')
      expect(journey.summaryState(after).additionalAnswers).toEqual({ applicationTotal: 456 })
      expect(journey.state().additionalAnswers.calculatedDetails).toBe(123)

      await journey.visit('include', { include: 'true' })
      expect(journey.stats()).toEqual({ completed: 8, total: 8, isComplete: true })
      const restored = await journey.visit('outside')
      expect(restored.relevantState.extra).toBe('Conditional answer')
      expect(journey.summaryState(restored).additionalAnswers.calculatedDetails).toBe(123)
    }
  )

  it.each([false, true])(
    'puts later tasks on hold when an edit reveals a prerequisite (showQuestions=%s)',
    async (showQuestions) => {
      const journey = createJourney(showQuestions, { conditionalPrerequisite: true })
      journey.complete({
        include: false,
        more: 'More',
        items: repeatAnswer(),
        fifth: 'Fifth',
        sixth: 'Sixth',
        outside: 'Outside'
      })
      expect(journey.stats().isComplete).toBe(true)

      const response = await journey.visit(
        'include',
        { include: 'true', action: 'validate' },
        { returnUrl: '/grant/summary' }
      )
      expect(response.location).toBe('/grant/summary')
      expect(await journey.visit('summary')).toEqual({ location: '/grant/tasks' })
      expect(await journey.visit('declaration', { action: 'continue' })).toEqual({ location: '/grant/tasks' })
      const laterTask = showQuestions ? journey.list().at(-1).items[0] : journey.list()[0].items.at(-1)
      expect(laterTask.status.tag.text).toBe(cannotContinue)
      expect(laterTask.href).toBeUndefined()
      expect(await journey.visit('sixth', { sixth: 'Stale POST' })).toEqual({ location: '/grant/tasks' })
      expect(journey.state().sixth).toBe('Sixth')

      journey.complete({ second: 'Newly required', details: false })
      expect((await journey.visit('summary')).relevantState).toMatchObject({ second: 'Newly required', sixth: 'Sixth' })
      expect((await journey.visit('declaration')).relevantState.sixth).toBe('Sixth')
    }
  )

  it('reopens a prerequisite when a saved list selection becomes unavailable and keeps independent pages open', async () => {
    const journey = createJourney(true, { conditionalChoice: true })
    journey.complete({
      include: true,
      second: 'conditional',
      more: 'More',
      items: repeatAnswer(),
      details: false,
      fifth: 'Fifth'
    })
    await journey.visit('include', { include: 'false' })

    expect(statuses(journey.list()[1])).toEqual(['In progress', completed])
    expect(statuses(journey.list()[2])).toEqual([cannotContinue])
    expect(await journey.visit('summary')).toEqual({ location: '/grant/tasks' })
    const peer = await journey.visit('more')
    expect(peer.relevantState).not.toHaveProperty('second')
    expect(await journey.visit('more', { more: 'Peer edit' })).toEqual({ location: '/grant/tasks' })
    expect(journey.state().more).toBe('Peer edit')
    const translator = journey.model.createTranslator()
    const translate = translator.t
    translator.t = (key, options) =>
      key === 'errors.optionsMismatch' ? 'Translated selection error' : translate(key, options)
    const createTranslator = vi.spyOn(journey.model, 'createTranslator').mockReturnValueOnce(translator)
    const invalidPage = await journey.visit('second')
    createTranslator.mockRestore()
    expect(invalidPage.translator).toBe(translator)
    expect(invalidPage.errors[0]).toMatchObject({ name: 'second', text: 'Translated selection error' })

    await journey.visit('second', { second: 'other' })
    expect(statuses(journey.list()[2])).toEqual([completed])
    expect((await journey.visit('fifth')).relevantState.second).toBe('other')
  })

  it('does not resume or consume a repeat draft while its prerequisite is incomplete', async () => {
    const journey = createJourney(false, { conditionalPrerequisite: true })
    const item = randomUUID()
    const pending = { [CURRENT_PAGE_PATH_KEY]: `/grant/third/${item}`, third: 'Draft item' }
    journey.complete({ include: false, more: 'More', [STATE_NOT_YET_VALIDATED]: pending })
    expect(await journey.visit('tasks')).toEqual({ location: `/grant/third/${item}` })

    expect(await journey.visit('include', { include: 'true' })).toEqual({ location: '/grant/tasks' })
    expect((await journey.visit('tasks')).paths).toEqual(['/tasks'])
    expect(await journey.visit(`third/${item}`, { third: 'Stale POST' })).toEqual({ location: '/grant/tasks' })
    expect(journey.state()[STATE_NOT_YET_VALIDATED]).toEqual(pending)

    await journey.visit('second', { second: 'Second' })
    expect(journey.state()[STATE_NOT_YET_VALIDATED]).toEqual(pending)
    expect(await journey.visit('tasks')).toEqual({ location: `/grant/third/${item}` })
    expect((await journey.visit(`third/${item}`)).payload.third).toBe('Draft item')
  })
})
