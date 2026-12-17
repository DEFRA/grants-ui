import { randomUUID } from 'node:crypto'
import { FormModel } from '@defra/forms-engine-plugin/engine/models/FormModel.js'
import { redirectOrMakeHandler } from '@defra/forms-engine-plugin/engine/routes/index.js'
import { formsRequestPipeline } from '../request-pipeline/forms-request-pipeline.js'
import { applicationDeletedRedirect } from '../request-pipeline/redirects/application-deleted-redirect.js'
import { formsStatusRedirect } from '../request-pipeline/redirects/forms-status-redirect.js'
import { enforcePagePermission } from '../request-pipeline/permissions/enforce-page-permission.js'
import TaskListPageController from '~/src/server/task-list/task-list-page.controller.js'
import { buildTaskListData } from '~/src/server/task-list/task-list.helper.js'
import { GrantsSummaryPageController } from '../controllers/summary-page.controller.js'
import { createPageRenderer } from '../test-helpers/component-helpers.js'

// Use the installed engine to cover its validation, navigation and handler dispatch.
vi.unmock('@defra/forms-model')
vi.mock('@defra/forms-engine-plugin/controllers/QuestionPageController.js', () =>
  vi.importActual('@defra/forms-engine-plugin/engine/pageControllers/QuestionPageController.js')
)
vi.mock('@defra/forms-engine-plugin/controllers/SummaryPageController.js', () =>
  vi.importActual('@defra/forms-engine-plugin/engine/pageControllers/SummaryPageController.js')
)
vi.mock('../request-pipeline/redirects/application-deleted-redirect.js')
vi.mock('../request-pipeline/redirects/application-window-closed-redirect.js')
vi.mock('../request-pipeline/redirects/forms-status-redirect.js')
vi.mock('../request-pipeline/permissions/enforce-page-permission.js')

const DUPLICATE_PARCEL = 'You have already added this parcel'
const DUPLICATE_ACTION = 'You have already added this action to this parcel'
const UNKNOWN_PARCEL = 'Select a parcel you have added'

const renderItem = createPageRenderer(import.meta.url, 'index.html', { evaluate: (value) => value })

const pageConfig = {
  '/land-parcels': { uniqueBy: { fields: ['parcelId', 'sheetId'], message: DUPLICATE_PARCEL } },
  '/actions': {
    uniqueBy: { fields: ['actionCode', 'actionSheetId', 'actionParcelId'], message: DUPLICATE_ACTION },
    references: {
      repeat: 'parcels',
      fields: { actionParcelId: 'parcelId', actionSheetId: 'sheetId' },
      message: UNKNOWN_PARCEL
    }
  },
  '/capital-items': {
    references: {
      repeat: 'parcels',
      fields: { itemParcelId: 'parcelId', itemSheetId: 'sheetId' },
      message: UNKNOWN_PARCEL
    }
  }
}

const parcel = (parcelId, sheetId = 'SX0679') => ({ itemId: randomUUID(), parcelId, sheetId, area: 10 })
const action = (actionCode, actionParcelId, actionSheetId = 'SX0679') => ({
  itemId: randomUUID(),
  actionCode,
  actionParcelId,
  actionSheetId
})
const capitalItem = (itemParcelId, itemSheetId = 'SX0679') => ({ itemId: randomUUID(), itemParcelId, itemSheetId })

const makeList = (name, values) => ({
  name,
  title: name,
  type: 'string',
  items: values.map((value) => ({ text: value, value }))
})

function createJourney({
  parcels,
  actions,
  capitalItems,
  config = pageConfig,
  taskList = false,
  parcelField = 'RadiosField'
}) {
  const makeParcelFields = (parcelId, sheetId) => [
    { type: parcelField, name: parcelId, title: 'Parcel number', list: 'parcelNumbers', options: {} },
    { type: 'RadiosField', name: sheetId, title: 'Sheet', list: 'sheets', options: {} }
  ]
  const model = new FormModel(
    {
      name: 'Repeat rules test',
      engine: 'V2',
      startPage: taskList ? '/task-list' : '/land-parcels',
      sections: taskList
        ? [
            { name: 'land', title: 'Land' },
            { name: 'work', title: 'Work' },
            { name: 'other', title: 'Other' }
          ]
        : [],
      lists: [
        makeList('parcelNumbers', ['9238', '9239', '1001']),
        makeList('sheets', ['SX0679', 'SX0680']),
        makeList('actionCodes', ['CGS22', 'CSP17'])
      ],
      conditions: [],
      metadata: { pageConfig: config, tasklist: {} },
      pages: [
        ...(taskList
          ? [{ path: '/task-list', title: 'Tasks', controller: 'TaskListPageController', components: [] }]
          : []),
        {
          path: '/land-parcels',
          title: 'Add a land parcel',
          section: taskList ? 'land' : undefined,
          controller: 'RepeatPageController',
          repeat: { options: { name: 'parcels', title: 'Land parcel' }, schema: { min: 1, max: 5 } },
          components: [
            ...makeParcelFields('parcelId', 'sheetId'),
            { type: 'NumberField', name: 'area', title: 'Area', options: {}, schema: {} }
          ]
        },
        {
          path: '/actions',
          title: 'Add an action',
          section: taskList ? 'work' : undefined,
          controller: 'RepeatPageController',
          repeat: { options: { name: 'actions', title: 'Action' }, schema: { min: 1, max: 5 } },
          components: [
            { type: 'RadiosField', name: 'actionCode', title: 'Action', list: 'actionCodes', options: {} },
            ...makeParcelFields('actionParcelId', 'actionSheetId')
          ]
        },
        ...(capitalItems
          ? [
              {
                path: '/capital-items',
                title: 'Add a capital item',
                section: taskList ? 'work' : undefined,
                controller: 'RepeatPageController',
                repeat: { options: { name: 'capitalItems', title: 'Capital item' }, schema: { min: 1, max: 5 } },
                components: makeParcelFields('itemParcelId', 'itemSheetId')
              }
            ]
          : []),
        {
          path: '/other',
          title: 'Other details',
          section: taskList ? 'other' : undefined,
          components: [{ type: 'TextField', name: 'otherAnswer', title: 'Other answer', options: {}, schema: {} }]
        },
        { path: '/summary', title: 'Check answers', controller: 'GrantsSummaryPageController', components: [] }
      ]
    },
    { basePath: 'grant' },
    { formsService: { getFormMetadata: async () => ({ notificationEmail: 'test@example.com' }) } },
    { TaskListPageController, GrantsSummaryPageController }
  )

  let state = { $$__referenceNumber: 'test-reference', parcels, actions, capitalItems, otherAnswer: 'Provided' }
  const cacheService = {
    getState: async () => structuredClone(state),
    setState: async (_request, updated) => {
      state = structuredClone(updated)
      return updated
    },
    getFlash: () => undefined
  }
  const response = (values) => ({
    statusCode: 200,
    ...values,
    code(statusCode) {
      this.statusCode = statusCode
      return this
    },
    takeover() {
      return this
    }
  })
  const saveAndExit = vi.fn(() => response({ location: '/saved' }))
  const h = {
    continue: Symbol('continue'),
    redirect: (location) => response({ location }),
    view: (viewName, viewModel) => response({ viewName, viewModel })
  }
  vi.mocked(applicationDeletedRedirect).mockResolvedValue(h.continue)
  vi.mocked(formsStatusRedirect).mockResolvedValue(h.continue)
  vi.mocked(enforcePagePermission).mockResolvedValue(h.continue)

  const dispatch = (path, payload) => {
    const method = payload ? 'post' : 'get'
    const url = new URL(path, 'http://localhost')
    const [, , pagePath, itemId] = url.pathname.split('/')
    const request = {
      method,
      payload,
      url,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      params: { slug: 'grant', path: pagePath, itemId: itemId === 'summary' ? undefined : itemId },
      app: { model },
      yar: { flash: () => [] },
      server: { plugins: { 'forms-engine-plugin': { cacheService, saveAndExit } } }
    }
    return redirectOrMakeHandler(request, h, formsRequestPipeline, (page, context) => {
      let view = ''
      if (itemId === 'summary') {
        view = 'ListSummary'
      } else if (url.pathname.endsWith('/confirm-delete')) {
        view = 'ItemDelete'
      }
      return page[`make${payload ? 'Post' : 'Get'}${view}RouteHandler`]()(request, context, h)
    })
  }

  return {
    model,
    saveAndExit,
    get: (path) => dispatch(path),
    post: (path, payload) => dispatch(path, { action: 'validate', ...payload }),
    state: () => state,
    taskStatuses: () =>
      buildTaskListData({ serviceUrl: '/grant', page: { def: model.def } }, model, state).map(
        ({ items }) => items[0].status.tag.text
      )
  }
}

const itemPath = (page, itemId, returnUrl) =>
  `/grant/${page}/${itemId}${returnUrl ? `?returnUrl=${encodeURIComponent(returnUrl)}` : ''}`
const errorsOf = ({ viewModel }) => viewModel.errors.map(({ text, href }) => ({ text, href }))
const backLinkOf = ({ viewModel }) => viewModel.backLink
const optionsOf = ({ viewModel }, name) =>
  viewModel.components.find(({ model }) => model.name === name).model.items.map(({ value }) => value)

describe('uniqueBy', () => {
  it('refuses a second item with the same fields and shows the message on the first field', async () => {
    const journey = createJourney({ parcels: [parcel('9238')] })
    const result = await journey.post(itemPath('land-parcels', randomUUID()), {
      parcelId: '9238',
      sheetId: 'SX0679',
      area: '20'
    })

    const $ = renderItem(result.viewModel)
    expect($('.govuk-error-summary__list').text().trim()).toBe(DUPLICATE_PARCEL)
    expect($('.govuk-error-summary__list a').attr('href')).toBe('#parcelId')
    expect($('#parcelId-error').text()).toContain(DUPLICATE_PARCEL)
    expect($('#parcelId').attr('type')).toBe('radio')
    expect(journey.state().parcels).toHaveLength(1)
  })

  it('accepts an item that differs in one field', async () => {
    const journey = createJourney({ parcels: [parcel('9238')] })
    const result = await journey.post(itemPath('land-parcels', randomUUID()), {
      parcelId: '9238',
      sheetId: 'SX0680',
      area: '20'
    })

    expect(result.location).toBe('/grant/land-parcels/summary')
    expect(journey.state().parcels).toHaveLength(2)
  })

  it('compares an edited item with the others only', async () => {
    const [first, second] = [parcel('9238'), parcel('9239')]
    const journey = createJourney({ parcels: [first, second] })
    const unchanged = await journey.post(itemPath('land-parcels', first.itemId), {
      parcelId: '9238',
      sheetId: 'SX0679',
      area: '30'
    })
    const duplicated = await journey.post(itemPath('land-parcels', second.itemId), {
      parcelId: '9238',
      sheetId: 'SX0679',
      area: '30'
    })

    expect(unchanged.statusCode).toBe(303)
    expect(errorsOf(duplicated)).toEqual([{ text: DUPLICATE_PARCEL, href: '#parcelId' }])
    expect(journey.state().parcels.map(({ parcelId, area }) => [parcelId, area])).toEqual([
      ['9238', 30],
      ['9239', 10]
    ])
  })

  it.each([
    ['the same action on the same parcel', 'CGS22', '9238', [{ text: DUPLICATE_ACTION, href: '#actionCode' }]],
    ['the same action on another parcel', 'CGS22', '9239', undefined],
    ['another action on the same parcel', 'CSP17', '9238', undefined]
  ])('checks %s', async (_label, code, parcelId, errors) => {
    const journey = createJourney({
      parcels: [parcel('9238'), parcel('9239')],
      actions: [action('CGS22', '9238')]
    })
    const result = await journey.post(itemPath('actions', randomUUID()), {
      actionCode: code,
      actionParcelId: parcelId,
      actionSheetId: 'SX0679'
    })

    expect(errors ? errorsOf(result) : result.viewModel).toEqual(errors)
    expect(journey.state().actions).toHaveLength(errors ? 1 : 2)
  })

  it('shows errors in other fields alongside the rule, and leaves unanswered fields to the engine', async () => {
    const journey = createJourney({ parcels: [parcel('9238')] })
    const otherField = await journey.post(itemPath('land-parcels', randomUUID()), {
      parcelId: '9238',
      sheetId: 'SX0679',
      area: ''
    })
    const ruleField = await journey.post(itemPath('land-parcels', randomUUID()), { parcelId: '9238', area: '20' })

    expect(errorsOf(otherField).map(({ href }) => href)).toEqual(['#parcelId', '#area'])
    expect(errorsOf(ruleField).map(({ href }) => href)).toEqual(['#sheetId'])
  })
})

describe('references', () => {
  it.each([
    ['RadiosField', ['9238', '1001']],
    ['SelectField', ['', '9238', '1001']]
  ])('offers only values from the referenced list in a %s', async (parcelField, expected) => {
    const journey = createJourney({ parcels: [parcel('9238'), parcel('1001')], actions: [], parcelField })
    const result = await journey.get(itemPath('actions', randomUUID()))

    expect(optionsOf(result, 'actionParcelId')).toEqual(expected)
    expect(optionsOf(result, 'actionSheetId')).toEqual(['SX0679'])
    expect(optionsOf(result, 'actionCode')).toEqual(['CGS22', 'CSP17'])
    expect(result.viewModel.errors).toEqual([])
  })

  it.each([
    ['9239', 'SX0679'],
    ['9238', 'SX0680']
  ])('refuses %s on sheet %s when it was not offered', async (parcelId, sheetId) => {
    const journey = createJourney({ parcels: [parcel('9238')], actions: [] })
    const result = await journey.post(itemPath('actions', randomUUID()), {
      actionCode: 'CGS22',
      actionParcelId: parcelId,
      actionSheetId: sheetId
    })

    expect(errorsOf(result)).toEqual([{ text: UNKNOWN_PARCEL, href: '#actionParcelId' }])
    expect(journey.state().actions).toEqual([])
  })

  it('leaves an unanswered field to the engine', async () => {
    const journey = createJourney({ parcels: [parcel('9238')], actions: [] })
    const result = await journey.post(itemPath('actions', randomUUID()), {
      actionCode: 'CGS22',
      actionSheetId: 'SX0679'
    })

    expect(errorsOf(result)).toEqual([{ text: 'Select parcel number', href: '#actionParcelId' }])
  })

  it('offers every option in a forced preview', async () => {
    const journey = createJourney({ parcels: [parcel('9238')], actions: [] })
    await journey.get(itemPath('actions', randomUUID()))
    const result = await journey.get(`${itemPath('actions', randomUUID())}?force`)

    expect(optionsOf(result, 'actionParcelId')).toEqual(['9238', '9239', '1001'])
  })
})

describe('saved answers that break a rule', () => {
  it('sends the applicant to an action whose parcel was removed, then back to where they were', async () => {
    const parcels = [parcel('9238'), parcel('9239')]
    const actions = [action('CGS22', '9238'), action('CSP17', '9239')]
    const journey = createJourney({ parcels, actions })

    const removed = await journey.post(`${itemPath('land-parcels', parcels[1].itemId)}/confirm-delete`, {
      confirm: true
    })
    expect(removed.location).toBe('/grant/land-parcels/summary')
    const next = await journey.post('/grant/land-parcels/summary', { action: 'continue' })
    expect(next.location).toBe('/grant/actions')
    expect((await journey.get('/grant/actions/summary')).viewName).toBe('repeat-list-summary')

    const sent = await journey.get('/grant/summary')
    expect(sent.statusCode).toBe(302)
    expect(sent.location).toBe(itemPath('actions', actions[1].itemId, '/grant/summary'))

    const item = await journey.get(sent.location)
    expect(errorsOf(item)).toEqual([{ text: UNKNOWN_PARCEL, href: '#actionParcelId' }])
    expect(optionsOf(item, 'actionParcelId')).toEqual(['9238'])

    const fixed = await journey.post(sent.location, {
      actionCode: 'CSP17',
      actionParcelId: '9238',
      actionSheetId: 'SX0679'
    })
    expect(fixed.location).toBe('/grant/summary')
    expect((await journey.get('/grant/summary')).viewName).toBe('summary')
  })

  it('sends the applicant to an action whose parcel was changed', async () => {
    const parcels = [parcel('9238')]
    const actions = [action('CGS22', '9238')]
    const journey = createJourney({ parcels, actions })
    const changed = await journey.post(itemPath('land-parcels', parcels[0].itemId, '/grant/summary'), {
      parcelId: '1001',
      sheetId: 'SX0679',
      area: '10'
    })

    expect(changed.location).toBe('/grant/summary')
    expect((await journey.get(changed.location)).location).toBe(
      itemPath('actions', actions[0].itemId, '/grant/summary')
    )
  })

  it('lets the applicant remove the item instead', async () => {
    const actions = [action('CGS22', '9238'), action('CSP17', '9239')]
    const journey = createJourney({ parcels: [parcel('9238')], actions })
    const item = await journey.get(itemPath('actions', actions[1].itemId, '/grant/summary'))
    expect(item.viewModel.backLink.href).toBe('/grant/actions/summary?returnUrl=%2Fgrant%2Fsummary')

    const list = await journey.get(item.viewModel.backLink.href)
    const [, remove] = list.viewModel.checkAnswers[0].summaryList.rows[1].actions.items
    expect((await journey.post(remove.href, { confirm: true })).location).toBe('/grant/summary')
    expect((await journey.get('/grant/summary')).viewName).toBe('summary')
  })

  it('keeps the back link of an item opened from the list', async () => {
    const actions = [action('CGS22', '9238')]
    const journey = createJourney({ parcels: [parcel('9238')], actions })
    const item = await journey.get(itemPath('actions', actions[0].itemId, '/grant/actions/summary'))

    expect(item.viewModel.backLink.href).toBe('/grant/actions/summary')
  })

  it('works through the first broken item of each page, on GET and POST', async () => {
    const parcels = [parcel('9238'), parcel('9238')]
    const actions = [action('CGS22', '9239')]
    const journey = createJourney({ parcels, actions })

    const first = await journey.post('/grant/summary', {})
    expect(first.statusCode).toBe(303)
    expect(first.location).toBe(itemPath('land-parcels', parcels[1].itemId, '/grant/summary'))
    expect(errorsOf(await journey.get(first.location))).toEqual([{ text: DUPLICATE_PARCEL, href: '#parcelId' }])

    await journey.post(first.location, { parcelId: '1001', sheetId: 'SX0679', area: '10' })
    expect((await journey.get('/grant/summary')).location).toBe(
      itemPath('actions', actions[0].itemId, '/grant/summary')
    )
  })

  it('leaves an earlier unanswered page to the engine', async () => {
    const journey = createJourney({ parcels: undefined, actions: [action('CGS22', '9238')] })

    expect((await journey.get('/grant/summary')).location).toBe('/grant/land-parcels')
  })

  it.each([
    ['CLEARED', true],
    ['REOPENED', true],
    ['SUBMITTED', false],
    ['CLAIM_STARTED', false]
  ])('with application status %s redirects: %s', async (applicationStatus, redirects) => {
    const journey = createJourney({ parcels: [parcel('9238')], actions: [action('CGS22', '9239')] })
    journey.state().applicationStatus = applicationStatus
    const result = await journey.get('/grant/summary')

    expect(result.statusCode).toBe(redirects ? 302 : 200)
  })
})

describe('back links while fixing an item', () => {
  const previousPage = (path) => ({ text: 'Back', href: `/grant/${path}` })

  it.each([
    ['actions', 'the next page', '/grant/other', 'land-parcels'],
    ['actions', 'check answers', '/grant/summary', 'land-parcels'],
    ['capital-items', 'the next page', '/grant/other', 'actions'],
    ['capital-items', 'check answers', '/grant/summary', 'actions']
  ])('lead backwards from %s when the fix started from %s', async (page, _from, startedFrom, previous) => {
    const journey = createJourney({
      parcels: [parcel('9238')],
      actions: [action('CGS22', page === 'actions' ? '9239' : '9238')],
      capitalItems: [capitalItem(page === 'actions' ? '9238' : '9239')]
    })
    const listHref = `/grant/${page}/summary?returnUrl=${encodeURIComponent(startedFrom)}`

    const item = await journey.get((await journey.get(startedFrom)).location)
    expect(errorsOf(item)[0].text).toBe(UNKNOWN_PARCEL)
    expect(backLinkOf(item)).toEqual({ text: 'Go back to add another', href: listHref })

    expect(backLinkOf(await journey.get(listHref))).toEqual(previousPage(previous))
    const previousList = await journey.get(`/grant/${previous}`)
    expect(previousList.location).toBe(`/grant/${previous}/summary`)
    expect((await journey.get(previousList.location)).viewName).toBe('repeat-list-summary')
  })

  it('reach the land parcels, where the parcel can be added again', async () => {
    const actions = [action('CGS22', '9239')]
    const journey = createJourney({ parcels: [parcel('9238')], actions })
    const item = await journey.get((await journey.get('/grant/other')).location)
    const list = await journey.get(backLinkOf(item).href)
    expect(backLinkOf(list).href).toBe('/grant/land-parcels')

    const add = await journey.post('/grant/land-parcels/summary', { action: 'add-another' })
    await journey.post(add.location, { parcelId: '9239', sheetId: 'SX0679', area: '10' })
    expect((await journey.get('/grant/other')).statusCode).toBe(200)
  })

  it('stay on the list from a new item and from removing one', async () => {
    const actions = [action('CGS22', '9238'), action('CSP17', '9239')]
    const journey = createJourney({ parcels: [parcel('9238')], actions })
    const listHref = '/grant/actions/summary?returnUrl=%2Fgrant%2Fother'
    const added = await journey.get(itemPath('actions', randomUUID(), '/grant/other'))
    const removing = await journey.get(`/grant/actions/${actions[1].itemId}/confirm-delete?returnUrl=%2Fgrant%2Fother`)

    expect(backLinkOf(added).href).toBe(listHref)
    expect(backLinkOf(removing).href).toBe(listHref)
  })

  it.each([
    ['/grant/summary', { text: 'Go back to check answers', href: '/grant/summary' }],
    ['/grant/other', previousPage('land-parcels')]
  ])('from a list with nothing to fix and returnUrl %s', async (returnUrl, expected) => {
    const journey = createJourney({ parcels: [parcel('9238')], actions: [action('CGS22', '9238')] })
    const list = await journey.get(`/grant/actions/summary?returnUrl=${encodeURIComponent(returnUrl)}`)

    expect(backLinkOf(list)).toEqual(expected)
  })

  it('are left out when the list is on the first page', async () => {
    const journey = createJourney({ parcels: [parcel('9238'), parcel('9238')] })
    const list = await journey.get('/grant/land-parcels/summary?returnUrl=%2Fgrant%2Fother')

    expect(backLinkOf(list)).toBeUndefined()
  })

  it.each([
    ['actions', { text: 'Back to task list', href: '/grant/task-list' }],
    ['capital-items', previousPage('actions')]
  ])('follow the task order from %s in a task list', async (page, expected) => {
    const journey = createJourney({
      parcels: [parcel('9238')],
      actions: [action('CGS22', page === 'actions' ? '9239' : '9238')],
      capitalItems: [capitalItem(page === 'actions' ? '9238' : '9239')],
      taskList: true
    })
    const item = await journey.get((await journey.get('/grant/summary')).location)
    const list = await journey.get(backLinkOf(item).href)

    expect(backLinkOf(list)).toEqual(expected)
  })
})

describe('save and exit', () => {
  it('saves and exits from an item that breaks a rule without adding it to the list', async () => {
    const journey = createJourney({ parcels: [parcel('9238')] })
    const result = await journey.post(itemPath('land-parcels', randomUUID()), {
      action: 'save-and-exit',
      parcelId: '9238',
      sheetId: 'SX0679',
      area: '20'
    })

    expect(result.location).toBe('/saved')
    expect(journey.saveAndExit).toHaveBeenCalledOnce()
    expect(journey.state().parcels).toHaveLength(1)
  })

  it('saves and exits from a list that breaks a rule, and sends the applicant to it when they return', async () => {
    const actions = [action('CGS22', '9239')]
    const journey = createJourney({ parcels: [parcel('9238')], actions })

    expect((await journey.post('/grant/actions/summary', { action: 'save-and-exit' })).location).toBe('/saved')
    expect((await journey.get('/grant/summary')).location).toBe(
      itemPath('actions', actions[0].itemId, '/grant/summary')
    )
  })

  it('checks unfinished answers when the applicant resumes the item and continues', async () => {
    const path = itemPath('land-parcels', randomUUID())
    const journey = createJourney({ parcels: [parcel('9238')] })
    journey.state().__stateNotYetValidated = { __currentPagePath: path, parcelId: '9238', sheetId: 'SX0679' }

    expect((await journey.get('/grant/land-parcels/summary')).location).toBe(path)
    const resumed = await journey.get(path)
    expect(resumed.viewModel.errors).toEqual([])
    expect(resumed.viewModel.components[0].model.value).toBe('9238')
    const result = await journey.post(path, { parcelId: '9238', sheetId: 'SX0679', area: '20' })
    expect(errorsOf(result)).toEqual([{ text: DUPLICATE_PARCEL, href: '#parcelId' }])
  })
})

describe('in a task list', () => {
  it('reopens a task whose parcel was removed and returns through its list', async () => {
    const parcels = [parcel('9238'), parcel('9239')]
    const actions = [action('CGS22', '9238'), action('CSP17', '9239')]
    const journey = createJourney({ parcels, actions, taskList: true })
    expect(journey.taskStatuses()).toEqual(['Completed', 'Completed', 'Completed'])

    const removed = await journey.post(`${itemPath('land-parcels', parcels[1].itemId)}/confirm-delete`, {
      confirm: true
    })
    const next = await journey.post(removed.location, { action: 'continue' })
    expect(next.location).toBe('/grant/task-list')
    expect((await journey.get('/grant/task-list')).statusCode).toBe(200)
    expect(journey.taskStatuses()).toEqual(['Completed', 'Not started', 'Completed'])

    const sent = await journey.get('/grant/summary')
    expect(sent.location).toBe(itemPath('actions', actions[1].itemId, '/grant/summary'))
    const item = await journey.get(sent.location)
    expect(errorsOf(item)).toEqual([{ text: UNKNOWN_PARCEL, href: '#actionParcelId' }])
    expect(optionsOf(item, 'actionParcelId')).toEqual(['9238'])
    expect(item.viewModel.backLink).toEqual({
      href: '/grant/actions/summary?returnUrl=%2Fgrant%2Fsummary',
      text: 'Go back to action list'
    })

    const fixed = await journey.post(sent.location, {
      actionCode: 'CSP17',
      actionParcelId: '9238',
      actionSheetId: 'SX0679'
    })
    expect(fixed.location).toBe('/grant/actions/summary?returnUrl=%2Fgrant%2Fsummary')
    expect((await journey.post(fixed.location, { action: 'continue' })).location).toBe('/grant/summary')
    expect(journey.taskStatuses()).toEqual(['Completed', 'Completed', 'Completed'])
  })

  it('refuses a duplicate', async () => {
    const journey = createJourney({ parcels: [parcel('9238')], taskList: true })
    const result = await journey.post(itemPath('land-parcels', randomUUID()), {
      parcelId: '9238',
      sheetId: 'SX0679',
      area: '20'
    })

    expect(errorsOf(result)).toEqual([{ text: DUPLICATE_PARCEL, href: '#parcelId' }])
    expect(journey.state().parcels).toHaveLength(1)
  })
})

describe('without the options', () => {
  it.each([false, true])('leaves repeat pages unchanged with taskList=%s', async (taskList) => {
    const parcels = [parcel('9238'), parcel('9238')]
    const actions = [action('CGS22', '9239'), action('CGS22', '9239')]
    const journey = createJourney({ parcels, actions, taskList, config: {} })
    const { getViewModel } = journey.model.pageMap.get('/actions')

    const item = await journey.get(itemPath('actions', actions[0].itemId, '/grant/summary'))
    expect(item.viewModel.errors).toEqual([])
    expect(optionsOf(item, 'actionParcelId')).toEqual(['9238', '9239', '1001'])
    expect((await journey.get('/grant/summary')).viewName).toBe('summary')
    if (!taskList) {
      expect(journey.model.pageMap.get('/actions').getViewModel).toBe(getViewModel)
      expect(item.viewModel.backLink.href).toBe('/grant/summary')
    }
  })
})
