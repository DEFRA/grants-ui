// @vitest-environment node
// Imported first: it loads the engine before the controllers that extend it.
import {
  LINEAR_JOURNEY,
  TASK_LIST_JOURNEY,
  BUSINESS_1,
  BUSINESS_2,
  completeBusiness,
  createRepeaterJourney,
  detailsOnlyBusiness,
  singlePageCardList
} from './multi-page-repeat.test-helpers.js'
import { getListLimits } from './repeat-list-limits.js'
import { buildTaskListData } from '~/src/server/task-list/task-list.helper.js'

vi.unmock('@defra/forms-model')
vi.mock('@defra/forms-engine-plugin/controllers/QuestionPageController.js', () =>
  vi.importActual('@defra/forms-engine-plugin/engine/pageControllers/QuestionPageController.js')
)
vi.mock('@defra/forms-engine-plugin/controllers/SummaryPageController.js', () =>
  vi.importActual('@defra/forms-engine-plugin/engine/pageControllers/SummaryPageController.js')
)

const REPEAT_PAGE = '/grant/other-businesses'
const LIST = `${REPEAT_PAGE}/summary`
const BUSINESS_3 = '33333333-3333-4333-8333-333333333333'
const post = (payload) => ({ method: 'post', payload })
const continueFromList = post({ action: 'continue' })
const errorTexts = ({ viewModel }) => viewModel.errors.map(({ text }) => text)
const businessDetailsStatus = (journey) =>
  buildTaskListData(journey.taskViewModel, journey.model, journey.state())
    .flatMap(({ items }) => items)
    .find(({ title }) => title.text === 'Business details').status.tag.text

const withListOption = (name, value) => (definition) => {
  definition.pages.find(({ path }) => path === '/other-businesses').config.list[name] = value
}
const withoutListOption = (name) => (definition) => {
  delete definition.pages.find(({ path }) => path === '/other-businesses').config.list[name]
}
const withMinimumFromState = withListOption('minFromState', 'businessLimit')
const withMaximumFromState = withListOption('maxFromState', 'businessLimit')

describe('getListLimits', () => {
  const bothFromState = (definition) => {
    withListOption('minFromState', 'fewestBusinesses')(definition)
    withListOption('maxFromState', 'mostBusinesses')(definition)
  }
  const repeatPage = createRepeaterJourney(LINEAR_JOURNEY, bothFromState).model.pageMap.get('/other-businesses')

  it.each([
    ['the limits of the repeat page when the state variables are not set', {}, { min: 1, max: 3 }],
    ['a number in state as the maximum', { mostBusinesses: 2 }, { min: 1, max: 2 }],
    ['a number in state as the minimum', { fewestBusinesses: 2 }, { min: 2, max: 3 }],
    ['both numbers in state', { fewestBusinesses: 2, mostBusinesses: 2 }, { min: 2, max: 2 }],
    ['the maximum of the repeat page for a higher number', { mostBusinesses: 9 }, { min: 1, max: 3 }],
    [
      'the minimum of the repeat page for a lower number',
      { fewestBusinesses: 0, mostBusinesses: 0 },
      { min: 1, max: 1 }
    ],
    ['the maximum in force for a higher minimum', { fewestBusinesses: 4, mostBusinesses: 2 }, { min: 2, max: 2 }],
    [
      'the limits of the repeat page for values that are not numbers',
      { fewestBusinesses: '2', mostBusinesses: null },
      { min: 1, max: 3 }
    ]
  ])('uses %s', (_label, state, limits) => {
    expect(getListLimits(repeatPage, state)).toEqual(limits)
  })

  it('uses the limits of the repeat page when no state variable is configured', () => {
    const { model } = createRepeaterJourney(LINEAR_JOURNEY)

    expect(getListLimits(model.pageMap.get('/other-businesses'), { businessLimit: 2 })).toEqual({ min: 1, max: 3 })
  })
})

describe.each([LINEAR_JOURNEY, TASK_LIST_JOURNEY])('a list at its maximum on %s', (example) => {
  const fullJourney = () => {
    const journey = createRepeaterJourney(example, withMaximumFromState)
    journey.setState({ businessLimit: 2 })
    journey.setBusinesses([completeBusiness(BUSINESS_1), completeBusiness(BUSINESS_2)])
    return journey
  }

  it('shows the configured message in place of the add button', async () => {
    const journey = fullJourney()

    const full = await journey.dispatch(LIST)
    journey.setBusinesses([completeBusiness(BUSINESS_1)])
    const withRoom = await journey.dispatch(LIST)

    expect(full.viewModel.listTable).toMatchObject({
      isFull: true,
      maxText: 'You have added the maximum number of businesses'
    })
    expect(withRoom.viewModel.listTable.isFull).toBe(false)
  })

  it('refuses another item, and does not open a new one from its link', async () => {
    const journey = fullJourney()

    const refused = await journey.dispatch(LIST, post({ action: 'add-another' }))
    const newItem = await journey.dispatch(`${REPEAT_PAGE}/${BUSINESS_3}`)
    const savedItem = await journey.dispatch(`${REPEAT_PAGE}/${BUSINESS_1}`)

    expect(refused.viewName).toBe('repeat-list-table')
    expect(errorTexts(refused)).toEqual(['You can only add up to 2 businesses'])
    expect(newItem.location).toBe(LIST)
    expect(savedItem.viewName).toBe('index')
  })

  it('continues from the list', async () => {
    const journey = fullJourney()

    expect((await journey.dispatch(LIST, continueFromList)).statusCode).toBe(303)
  })
})

describe('a list with limits from state variables', () => {
  it('says no more can be added, with the standard message, when none is configured', async () => {
    const journey = createRepeaterJourney(LINEAR_JOURNEY, (definition) => {
      withoutListOption('maxText')(definition)
      withMaximumFromState(definition)
    })
    journey.setState({ businessLimit: 1 })
    journey.setBusinesses([completeBusiness(BUSINESS_1)])

    const list = await journey.dispatch(LIST)

    expect(list.viewModel.listTable).toMatchObject({ isFull: true, maxText: 'You cannot add any more businesses' })
  })

  it('keeps every item when the maximum drops below the number added, and asks the user to remove some', async () => {
    const journey = createRepeaterJourney(TASK_LIST_JOURNEY, withMaximumFromState)
    journey.setBusinesses([completeBusiness(BUSINESS_1), completeBusiness(BUSINESS_2)])
    await journey.dispatch(LIST)
    expect(businessDetailsStatus(journey)).toBe('Completed')

    journey.setState({ businessLimit: 1 })
    const blocked = await journey.dispatch(LIST, continueFromList)

    expect(errorTexts(blocked)).toEqual(['You can only add up to 1 business'])
    expect(blocked.viewModel.listTable.rows).toHaveLength(2)
    expect(journey.state().otherBusinesses).toHaveLength(2)
    expect(businessDetailsStatus(journey)).toBe('In progress')
  })

  it('sends Check answers to the list while it holds more than the maximum', async () => {
    const journey = createRepeaterJourney(LINEAR_JOURNEY, withMaximumFromState)
    journey.setState({ businessLimit: 1 })
    journey.setBusinesses([completeBusiness(BUSINESS_1), completeBusiness(BUSINESS_2)])

    expect((await journey.dispatch('/grant/summary')).location).toBe(LIST)
    expect((await journey.dispatch(LIST)).viewName).toBe('repeat-list-table')
    expect((await journey.dispatch(`/grant/business-crops/${BUSINESS_1}`)).viewName).toBe('index')

    journey.setBusinesses([completeBusiness(BUSINESS_1)])
    expect((await journey.dispatch('/grant/summary')).viewName).toBe('check-responses-page')
  })

  it('asks for the minimum from state on the list, before Check answers and in the task list', async () => {
    const journey = createRepeaterJourney(TASK_LIST_JOURNEY, withMinimumFromState)
    journey.setState({ businessLimit: 2 })
    journey.setBusinesses([completeBusiness(BUSINESS_1)])

    const blocked = await journey.dispatch(LIST, continueFromList)
    expect(errorTexts(blocked)).toEqual(['You must add at least 2 businesses'])
    expect(businessDetailsStatus(journey)).toBe('In progress')

    journey.setBusinesses([completeBusiness(BUSINESS_1), completeBusiness(BUSINESS_2)])
    expect((await journey.dispatch(LIST, continueFromList)).location).toBe('/grant/tasks')
    expect(businessDetailsStatus(journey)).toBe('Completed')
  })

  it('sends Check answers to the list while it holds fewer than the minimum from state', async () => {
    const journey = createRepeaterJourney(LINEAR_JOURNEY, withMinimumFromState)
    journey.setState({ businessLimit: 2 })
    journey.setBusinesses([completeBusiness(BUSINESS_1)])

    expect((await journey.dispatch('/grant/summary')).location).toBe(LIST)
  })

  it('leaves a single-page repeater without config.list on the limits of its repeat page', async () => {
    const journey = createRepeaterJourney(LINEAR_JOURNEY, singlePageCardList)
    journey.setState({ businessLimit: 1 })
    journey.setBusinesses([detailsOnlyBusiness(BUSINESS_1), detailsOnlyBusiness(BUSINESS_2)])

    expect((await journey.dispatch(LIST, continueFromList)).location).toBe('/grant/summary')
    expect((await journey.dispatch('/grant/summary')).viewName).toBe('check-responses-page')
  })
})

describe('getListLimits with a range for an earlier answer', () => {
  const withRanges = (definition) => {
    Object.assign(definition.pages.find(({ path }) => path === '/other-businesses').config.list, {
      rangeFromState: {
        name: 'sharing',
        ranges: {
          EXACTLY_TWO: { min: 2, max: 2 },
          AT_LEAST_TWO: { min: 2 },
          AT_MOST_TWO: { max: 2 },
          ANY_NUMBER: { min: 0, max: 9 }
        }
      },
      minFromState: 'fewestBusinesses',
      maxFromState: 'mostBusinesses'
    })
  }
  const repeatPage = createRepeaterJourney(LINEAR_JOURNEY, withRanges).model.pageMap.get('/other-businesses')

  it.each([
    ['both numbers of the range', { sharing: 'EXACTLY_TWO' }, { min: 2, max: 2 }],
    ['the maximum of the repeat page for a range with only a minimum', { sharing: 'AT_LEAST_TWO' }, { min: 2, max: 3 }],
    ['the minimum of the repeat page for a range with only a maximum', { sharing: 'AT_MOST_TWO' }, { min: 1, max: 2 }],
    ['the limits of the repeat page for a range outside them', { sharing: 'ANY_NUMBER' }, { min: 1, max: 3 }],
    ['the limits of the repeat page when there is no answer', {}, { min: 1, max: 3 }],
    ['the limits of the repeat page for an answer with no range', { sharing: 'NONE' }, { min: 1, max: 3 }],
    [
      'the range and not the numbers in state for an answer with a range',
      { sharing: 'AT_LEAST_TWO', fewestBusinesses: 3, mostBusinesses: 2 },
      { min: 2, max: 3 }
    ],
    ['the numbers in state for an answer with no range', { sharing: 'NONE', mostBusinesses: 2 }, { min: 1, max: 2 }]
  ])('uses %s', (_label, state, limits) => {
    expect(getListLimits(repeatPage, state)).toEqual(limits)
  })
})

describe('the example grant, with limits from the answer to an earlier question', () => {
  const exampleJourney = (journey, numberOfBusinesses) => {
    const example = createRepeaterJourney(journey, undefined, { limitsFromRange: true })
    example.setState({ numberOfBusinesses })
    return example
  }
  const taskTitles = (journey) =>
    buildTaskListData(journey.taskViewModel, journey.model, journey.state()).flatMap(({ items }) =>
      items.map(({ title }) => title.text)
    )

  it('allows exactly one business when the answer is "1"', async () => {
    const journey = exampleJourney(TASK_LIST_JOURNEY, 'ONE')

    expect(errorTexts(await journey.dispatch(LIST, continueFromList))).toEqual(['You must add at least 1 business'])

    journey.setBusinesses([completeBusiness(BUSINESS_1)])
    expect((await journey.dispatch(LIST)).viewModel.listTable.isFull).toBe(true)
    expect(errorTexts(await journey.dispatch(LIST, post({ action: 'add-another' })))).toEqual([
      'You can only add up to 1 business'
    ])
    expect((await journey.dispatch(LIST, continueFromList)).location).toBe('/grant/tasks')
    expect(businessDetailsStatus(journey)).toBe('Completed')
  })

  it('asks for two and allows three when the answer is "2 to 3"', async () => {
    const journey = exampleJourney(TASK_LIST_JOURNEY, 'TWO_TO_THREE')
    journey.setBusinesses([completeBusiness(BUSINESS_1)])

    expect(errorTexts(await journey.dispatch(LIST, continueFromList))).toEqual(['You must add at least 2 businesses'])
    expect(businessDetailsStatus(journey)).toBe('In progress')

    journey.setBusinesses([completeBusiness(BUSINESS_1), completeBusiness(BUSINESS_2)])
    expect((await journey.dispatch(LIST)).viewModel.listTable.isFull).toBe(false)
    expect(businessDetailsStatus(journey)).toBe('Completed')

    journey.setBusinesses([completeBusiness(BUSINESS_1), completeBusiness(BUSINESS_2), completeBusiness(BUSINESS_3)])
    expect((await journey.dispatch(LIST)).viewModel.listTable.isFull).toBe(true)
  })

  it('does not ask for businesses when the answer is "None"', async () => {
    const taskList = exampleJourney(TASK_LIST_JOURNEY, 'NONE')
    const linear = exampleJourney(LINEAR_JOURNEY, 'NONE')

    expect(taskTitles(taskList)).not.toContain('Business details')
    expect((await linear.dispatch('/grant/summary')).viewName).toBe('check-responses-page')
    expect((await linear.dispatch(LIST)).viewName).toBeUndefined()
  })
})

describe('the number of items a repeat page can ask for', () => {
  const withStaticLimits = (limits) => (definition) => {
    Object.assign(definition.pages.find(({ path }) => path === '/other-businesses').repeat.schema, limits)
  }

  it('can be as many as 200', () => {
    expect(() => createRepeaterJourney(LINEAR_JOURNEY, withStaticLimits({ max: 200 }))).not.toThrow()
  })

  it.each([
    ['more than 200', { max: 201 }],
    ['a minimum of none', { min: 0 }]
  ])('cannot be %s', (_label, limits) => {
    expect(() => createRepeaterJourney(LINEAR_JOURNEY, withStaticLimits(limits))).toThrow()
  })
})
