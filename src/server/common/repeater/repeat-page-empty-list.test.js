// @vitest-environment node
// Imported first: it loads the engine before the controllers that extend it.
import {
  LINEAR_JOURNEY,
  TASK_LIST_JOURNEY,
  BUSINESS_1,
  completeBusiness,
  createCardListJourney,
  createRepeaterJourney,
  detailsOnlyBusiness
} from './multi-page-repeat.test-helpers.js'
import { evaluateTemplate } from '@defra/forms-engine-plugin/engine/helpers.js'

vi.unmock('@defra/forms-model')
vi.mock('@defra/forms-engine-plugin/controllers/QuestionPageController.js', () =>
  vi.importActual('@defra/forms-engine-plugin/engine/pageControllers/QuestionPageController.js')
)
vi.mock('@defra/forms-engine-plugin/controllers/SummaryPageController.js', () =>
  vi.importActual('@defra/forms-engine-plugin/engine/pageControllers/SummaryPageController.js')
)

const REPEAT_PAGE = '/grant/other-businesses'
const LIST = `${REPEAT_PAGE}/summary`
const ADD_FORM = /^\/grant\/other-businesses\/[0-9a-f-]{36}$/
const post = (payload) => ({ method: 'post', payload })
const withEmptyText = (emptyText) => (definition) => {
  definition.pages.find(({ path }) => path === '/other-businesses').config.list.emptyText = emptyText
}

describe.each([LINEAR_JOURNEY, TASK_LIST_JOURNEY])('a list shown as a table on %s', (example) => {
  it('opens on the empty list, with its message, instead of the add form', async () => {
    const journey = createRepeaterJourney(example)

    const opened = await journey.dispatch(REPEAT_PAGE)
    const list = await journey.dispatch(opened.location)

    expect(opened.location).toBe(LIST)
    expect(list.viewName).toBe('repeat-list-table')
    expect(list.viewModel.listTable).toMatchObject({ emptyText: 'You have not added any businesses', rows: [] })
  })

  it('asks for the minimum when Continue is pressed on the empty list', async () => {
    const journey = createRepeaterJourney(example)

    const blocked = await journey.dispatch(LIST, post({ action: 'continue' }))

    expect(blocked.viewName).toBe('repeat-list-table')
    expect(blocked.viewModel.errors.map(({ text }) => text)).toEqual(['You must add at least 1 business'])
    expect(blocked.viewModel.listTable.rows).toEqual([])
  })

  it('opens the add form from the empty list', async () => {
    const journey = createRepeaterJourney(example)

    const added = await journey.dispatch(LIST, post({ action: 'add-another' }))

    expect(added.location).toMatch(ADD_FORM)
  })

  it('removes the only item and returns to the empty list', async () => {
    const journey = createRepeaterJourney(example)
    journey.setBusinesses([completeBusiness(BUSINESS_1)])
    const list = await journey.dispatch(LIST)
    const [change, remove] = list.viewModel.listTable.rows[0].actions
    expect(remove).toMatchObject({ text: 'Remove', visuallyHiddenText: 'Business 1', classes: change.classes })
    expect(remove.href).toContain(`${REPEAT_PAGE}/${BUSINESS_1}/confirm-delete`)

    const confirm = await journey.dispatch(remove.href)
    expect(confirm.viewName).toBe('item-delete')
    expect(evaluateTemplate(confirm.viewModel.pageTitle, confirm.viewModel.context)).toBe('Remove East Farm Ltd?')

    const removed = await journey.dispatch(remove.href, post({ action: 'delete', confirm: true }))
    expect(removed.location).toBe(LIST)
    expect(journey.state().otherBusinesses).toEqual([])
    expect((await journey.dispatch(LIST)).viewModel.listTable.rows).toEqual([])
  })

  it('keeps the only item when its removal is cancelled', async () => {
    const journey = createRepeaterJourney(example)
    journey.setBusinesses([completeBusiness(BUSINESS_1)])

    const cancelled = await journey.dispatch(`${REPEAT_PAGE}/${BUSINESS_1}/confirm-delete`, post({ action: 'delete' }))

    expect(cancelled.location).toBe(LIST)
    expect(journey.state().otherBusinesses).toEqual([completeBusiness(BUSINESS_1)])
  })
})

describe('a list shown as a table', () => {
  it('uses the empty message the grant configures', async () => {
    const journey = createRepeaterJourney(LINEAR_JOURNEY, withEmptyText('There are no businesses added'))

    const list = await journey.dispatch(LIST)

    expect(list.viewModel.listTable.emptyText).toBe('There are no businesses added')
  })

  it('sends Check answers back to the list once it has been emptied', async () => {
    const journey = createRepeaterJourney(LINEAR_JOURNEY)
    journey.setBusinesses([])

    const checkAnswers = await journey.dispatch('/grant/summary')
    const repeatPage = await journey.dispatch(checkAnswers.location)
    const list = await journey.dispatch(repeatPage.location)

    expect(list.viewName).toBe('repeat-list-table')
    expect(list.viewModel.listTable.rows).toEqual([])
  })
})

const singlePage = (definition) => {
  definition.pages = definition.pages.filter(({ controller }) => controller !== 'RepeatItemPageController')
}

describe.each([
  ['single-page', singlePage],
  ['multi-page', undefined]
])('a %s repeat page without config.list', (_label, change) => {
  it('still opens the add form when its list is empty', async () => {
    const journey = createCardListJourney(change)

    expect((await journey.dispatch(REPEAT_PAGE)).location).toMatch(ADD_FORM)
    expect((await journey.dispatch(LIST)).location).toMatch(ADD_FORM)
    expect((await journey.dispatch(LIST, post({ action: 'continue' }))).location).toMatch(ADD_FORM)
  })

  it('still offers no Remove for the only item and refuses to remove it', async () => {
    const journey = createCardListJourney(change)
    journey.setBusinesses([detailsOnlyBusiness(BUSINESS_1)])
    const removeOnlyItem = `${REPEAT_PAGE}/${BUSINESS_1}/confirm-delete`

    const list = await journey.dispatch(LIST)
    expect(JSON.stringify(list.viewModel.checkAnswers)).not.toContain('confirm-delete')
    await expect(journey.dispatch(removeOnlyItem)).rejects.toThrow('Last list item cannot be removed')
    await expect(journey.dispatch(removeOnlyItem, post({ action: 'delete', confirm: true }))).rejects.toThrow(
      'Last list item cannot be removed'
    )
    expect(journey.state().otherBusinesses).toEqual([detailsOnlyBusiness(BUSINESS_1)])
  })
})
