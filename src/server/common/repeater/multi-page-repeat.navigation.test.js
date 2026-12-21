// @vitest-environment node
// Imported first: it loads the engine before the controllers that extend it.
import {
  LINEAR_JOURNEY,
  TASK_LIST_JOURNEY,
  BUSINESS_1,
  BUSINESS_2,
  completeBusiness,
  createRepeaterJourney,
  cropsAnswers,
  detailsAnswers,
  detailsOnlyBusiness,
  landAnswers,
  singlePageCardList,
  submitEveryStep
} from './multi-page-repeat.test-helpers.js'
import { buildTaskListData } from '~/src/server/task-list/task-list.helper.js'

// Exercise the installed engine's context, validation and redirects rather than
// the controller substitutes used by the default unit-test setup.
vi.unmock('@defra/forms-model')
vi.mock('@defra/forms-engine-plugin/controllers/QuestionPageController.js', () =>
  vi.importActual('@defra/forms-engine-plugin/engine/pageControllers/QuestionPageController.js')
)
vi.mock('@defra/forms-engine-plugin/controllers/SummaryPageController.js', () =>
  vi.importActual('@defra/forms-engine-plugin/engine/pageControllers/SummaryPageController.js')
)

const LIST = '/grant/other-businesses/summary'
const LIST_FROM_CHECK_ANSWERS = `${LIST}?returnUrl=%2Fgrant%2Fsummary`
const FROM_LIST = '?returnUrl=%2Fgrant%2Fother-businesses%2Fsummary'
const NEW_ITEM = /^\/grant\/other-businesses\/[0-9a-f-]{36}$/
const BUSINESS_3 = '33333333-3333-4333-8333-333333333333'
const post = (payload) => ({ method: 'post', payload })
const continueFromList = post({ action: 'continue' })
const addFromList = post({ action: 'add-another' })
const listRows = async (journey) => (await journey.dispatch(LIST)).viewModel.listTable.rows
const postcodes = async (journey) => (await listRows(journey)).map(({ cells }) => cells[1].text)

/** Adds a second multi-page repeater after the businesses one. */
const withSecondRepeater = (definition) => {
  const summaryIndex = definition.pages.findIndex(({ path }) => path === '/summary')
  definition.pages.splice(
    summaryIndex,
    0,
    {
      title: 'Contractor details',
      path: '/contractors',
      controller: 'RepeatPageController',
      id: 'c0a1b2c3-d4e5-4f60-8a71-b2c3d4e5f601',
      repeat: { options: { name: 'contractors', title: 'Contractor' }, schema: { min: 1, max: 3 } },
      config: { list: { columns: [{ title: 'Contractor name', component: 'contractorName' }] } },
      components: [
        {
          name: 'contractorName',
          id: 'c0a1b2c3-d4e5-4f60-8a71-b2c3d4e5f602',
          title: 'Contractor name',
          type: 'TextField',
          options: { required: true }
        }
      ]
    },
    {
      title: 'Contractor work',
      path: '/contractor-work',
      controller: 'RepeatItemPageController',
      id: 'c0a1b2c3-d4e5-4f60-8a71-b2c3d4e5f603',
      config: { repeatPage: '/contractors' },
      components: [
        {
          name: 'contractorWork',
          id: 'c0a1b2c3-d4e5-4f60-8a71-b2c3d4e5f604',
          title: 'Contractor work',
          type: 'TextField',
          options: { required: true }
        }
      ]
    }
  )
}

const withMinimum = (min) => (definition) => {
  definition.pages.find(({ path }) => path === '/other-businesses').repeat.schema.min = min
}

describe('adding an item to a multi-page repeater', () => {
  it('walks each step in order and saves the item on the last one', async () => {
    const journey = createRepeaterJourney(LINEAR_JOURNEY)

    const details = await journey.dispatch(`/grant/other-businesses/${BUSINESS_1}`, post(detailsAnswers))
    expect(details.location).toBe(`/grant/business-crops/${BUSINESS_1}`)
    expect(journey.state().otherBusinesses).toBeUndefined()

    const crops = await journey.dispatch(details.location, post(cropsAnswers))
    expect(crops.location).toBe(`/grant/business-irrigated-land/${BUSINESS_1}`)
    expect(journey.state().otherBusinesses).toBeUndefined()

    const land = await journey.dispatch(crops.location, post(landAnswers))
    expect(land.location).toBe(LIST)
    expect(journey.state().otherBusinesses).toEqual([completeBusiness(BUSINESS_1)])
  })

  it('leaves the list as it was when the item is abandoned part-way', async () => {
    const journey = createRepeaterJourney(LINEAR_JOURNEY)
    journey.setBusinesses([completeBusiness(BUSINESS_1)])

    const added = await journey.dispatch(LIST, addFromList)
    expect(added.location).toMatch(NEW_ITEM)
    const details = await journey.dispatch(added.location, post({ ...detailsAnswers, businessPostcode: 'WF1 2BB' }))
    await journey.dispatch(details.location, post(cropsAnswers))

    expect(await postcodes(journey)).toEqual(['LS8 1AA'])
    expect(journey.state().otherBusinesses).toEqual([completeBusiness(BUSINESS_1)])
    expect((await journey.dispatch('/grant/summary')).viewName).toBe('check-responses-page')
  })

  it('starts the next item empty after one is abandoned', async () => {
    const journey = createRepeaterJourney(LINEAR_JOURNEY)
    const abandoned = await journey.dispatch(LIST, addFromList)
    await journey.dispatch(abandoned.location, post(detailsAnswers))

    const added = await journey.dispatch(LIST, addFromList)
    const addForm = await journey.dispatch(added.location)

    expect(added.location).not.toBe(abandoned.location)
    expect(addForm.viewModel.context.payload.businessName).toBeUndefined()
  })

  it('shows the answers given so far when the user goes Back through the steps', async () => {
    const journey = createRepeaterJourney(LINEAR_JOURNEY)
    const details = await journey.dispatch(`/grant/other-businesses/${BUSINESS_1}`, post(detailsAnswers))
    const crops = await journey.dispatch(details.location, post(cropsAnswers))

    const land = await journey.dispatch(crops.location)
    expect(land.viewModel.backLink.href).toBe(`/grant/business-crops/${BUSINESS_1}`)
    const cropsAgain = await journey.dispatch(land.viewModel.backLink.href)
    expect(cropsAgain.viewModel.context.payload).toMatchObject({ cropsIrrigated: ['ARABLE'] })
    expect(cropsAgain.viewModel.backLink.href).toBe(`/grant/other-businesses/${BUSINESS_1}`)
    const detailsAgain = await journey.dispatch(cropsAgain.viewModel.backLink.href)
    expect(detailsAgain.viewModel.context.payload).toMatchObject({
      businessName: 'East Farm Ltd',
      businessPostcode: 'LS8 1AA'
    })
    expect(detailsAgain.viewModel.backLink).toEqual({ text: 'Back', href: LIST })
  })

  it('saves an item whose last step has only optional questions', async () => {
    const journey = createRepeaterJourney(LINEAR_JOURNEY, (definition) => {
      const landPage = definition.pages.find(({ path }) => path === '/business-irrigated-land')
      landPage.components[0].options.required = false
    })

    const land = await submitEveryStep(journey, `/grant/other-businesses/${BUSINESS_1}`, {
      land: { irrigatedArea: '' }
    })

    expect(land.location).toBe(LIST)
    expect(journey.state().otherBusinesses).toHaveLength(1)
  })

  it.each([
    ['an unknown item', `/grant/business-crops/${BUSINESS_2}`],
    ['no item', '/grant/business-crops']
  ])('sends a step opened for %s to the list', async (_label, path) => {
    const journey = createRepeaterJourney(LINEAR_JOURNEY)
    journey.setBusinesses([completeBusiness(BUSINESS_1)])

    expect((await journey.dispatch(path)).location).toBe(LIST)
    expect((await journey.dispatch(path, post(cropsAnswers))).location).toBe(LIST)
    expect(journey.state().otherBusinesses).toEqual([completeBusiness(BUSINESS_1)])
  })
})

describe('saving an item and adding another', () => {
  const ADD_ANOTHER = { name: 'saveAndAddAnother', text: 'Save and add another business' }
  const andAddAnother = { ...landAnswers, saveAndAddAnother: 'true' }
  const reachLastStep = async (journey, itemId, query = '') => {
    const details = await journey.dispatch(`/grant/other-businesses/${itemId}${query}`, post(detailsAnswers))
    return (await journey.dispatch(details.location, post(cropsAnswers))).location
  }

  it.each([LINEAR_JOURNEY, TASK_LIST_JOURNEY])(
    'offers both buttons on the last step of a new item on %s',
    async (example) => {
      const journey = createRepeaterJourney(example)

      const { viewName, viewModel } = await journey.dispatch(await reachLastStep(journey, BUSINESS_1))

      expect(viewName).toBe('repeat-item-last-page')
      expect(viewModel.submitButtonText).toBe('Save and continue')
      expect(viewModel.addAnother).toEqual(ADD_ANOTHER)
    }
  )

  it('saves the item and opens the first step of a new, blank item', async () => {
    const journey = createRepeaterJourney(LINEAR_JOURNEY)

    const saved = await journey.dispatch(await reachLastStep(journey, BUSINESS_1), post(andAddAnother))
    const newItem = await journey.dispatch(saved.location)

    expect(saved.location).toMatch(NEW_ITEM)
    expect(saved.location).not.toContain(BUSINESS_1)
    expect(journey.state().otherBusinesses).toEqual([completeBusiness(BUSINESS_1)])
    expect(newItem.viewModel.context.payload.businessName).toBeUndefined()
    expect(newItem.viewModel.backLink).toEqual({ text: 'Back', href: LIST })
  })

  it('keeps where to go afterwards for the new item', async () => {
    const journey = createRepeaterJourney(LINEAR_JOURNEY)
    const lastStep = await reachLastStep(journey, BUSINESS_1, '?returnUrl=%2Fgrant%2Fsummary')

    const saved = await journey.dispatch(lastStep, post(andAddAnother))

    expect(saved.location).toMatch(/^\/grant\/other-businesses\/[0-9a-f-]{36}\?returnUrl=%2Fgrant%2Fsummary$/)
  })

  it('shows the errors and saves nothing when the answers are invalid', async () => {
    const journey = createRepeaterJourney(LINEAR_JOURNEY)
    const lastStep = await reachLastStep(journey, BUSINESS_1)

    const result = await journey.dispatch(lastStep, post({ ...andAddAnother, irrigatedArea: '' }))

    expect(result.viewName).toBe('repeat-item-last-page')
    expect(result.viewModel.errors).toHaveLength(1)
    expect(journey.state().otherBusinesses).toBeUndefined()
  })

  it.each([
    ['the maximum of the repeat page', {}, 'TWO_TO_THREE', 3],
    ['the maximum for an earlier answer', { limitsFromRange: true }, 'ONE', 1]
  ])('offers only Save and continue when saving the item reaches %s', async (_label, options, answer, maximum) => {
    const journey = createRepeaterJourney(LINEAR_JOURNEY, undefined, options)
    journey.setState({ numberOfBusinesses: answer })
    journey.setBusinesses([completeBusiness(BUSINESS_1), completeBusiness(BUSINESS_2)].slice(0, maximum - 1))
    const lastStep = await reachLastStep(journey, BUSINESS_3)

    const page = await journey.dispatch(lastStep)
    const saved = await journey.dispatch(lastStep, post(andAddAnother))

    expect(page.viewModel.addAnother).toBeUndefined()
    expect(saved.location).toBe(LIST)
    expect(journey.state().otherBusinesses).toHaveLength(maximum)
  })

  it('offers only Save and continue when an item is changed', async () => {
    const journey = createRepeaterJourney(LINEAR_JOURNEY)
    journey.setBusinesses([completeBusiness(BUSINESS_1)])
    const lastStep = await reachLastStep(journey, BUSINESS_1)

    const page = await journey.dispatch(lastStep)
    const saved = await journey.dispatch(lastStep, post(andAddAnother))

    expect(page.viewModel.submitButtonText).toBe('Save and continue')
    expect(page.viewModel.addAnother).toBeUndefined()
    expect(saved.location).toBe(LIST)
  })

  it('offers only Save and continue when an item is changed in a form with two multi-page repeaters', async () => {
    const journey = createRepeaterJourney(LINEAR_JOURNEY, withSecondRepeater)
    journey.setBusinesses([completeBusiness(BUSINESS_1)])
    const lastStep = await reachLastStep(journey, BUSINESS_1)

    const page = await journey.dispatch(lastStep)
    const saved = await journey.dispatch(lastStep, post(andAddAnother))

    expect(page.viewModel.addAnother).toBeUndefined()
    expect(saved.location).toBe(LIST)
    expect(journey.state().otherBusinesses).toEqual([completeBusiness(BUSINESS_1)])
  })

  it('reads Continue on the steps before the last, unless the page sets its own label', async () => {
    const journey = createRepeaterJourney(LINEAR_JOURNEY, (definition) => {
      definition.metadata.options = { submitButtonText: 'Save and continue' }
      definition.pages.find(({ path }) => path === '/business-crops').config.submitButtonText = 'Next'
    })
    journey.setBusinesses([completeBusiness(BUSINESS_1)])
    const buttonText = async (path) =>
      (await journey.dispatch(`/grant/${path}/${BUSINESS_1}`)).viewModel.submitButtonText

    expect(await buttonText('other-businesses')).toBe('Continue')
    expect(await buttonText('business-crops')).toBe('Next')
    expect(await buttonText('business-irrigated-land')).toBe('Save and continue')
  })

  it('leaves the add page of a single-page repeater as it is', async () => {
    const journey = createRepeaterJourney(LINEAR_JOURNEY, singlePageCardList)

    const { viewName, viewModel } = await journey.dispatch(`/grant/other-businesses/${BUSINESS_1}`)

    expect(viewName).toBe('index')
    expect(viewModel.submitButtonText).toBeUndefined()
    expect(viewModel.addAnother).toBeUndefined()
  })
})

describe('changing an item of a multi-page repeater', () => {
  it('walks every step from the list and saves the change on the last one', async () => {
    const journey = createRepeaterJourney(LINEAR_JOURNEY)
    journey.setBusinesses([completeBusiness(BUSINESS_1), completeBusiness(BUSINESS_2)])
    const [{ actions }] = await listRows(journey)

    const details = await journey.dispatch(actions[0].href, post({ ...detailsAnswers, businessPostcode: 'WF1 2BB' }))
    expect(details.location).toBe(`/grant/business-crops/${BUSINESS_1}${FROM_LIST}`)
    const cropsPage = await journey.dispatch(details.location)
    expect(cropsPage.viewModel.context.payload).toMatchObject({ cropsIrrigated: ['ARABLE'] })
    const crops = await journey.dispatch(details.location, post(cropsAnswers))
    expect(crops.location).toBe(`/grant/business-irrigated-land/${BUSINESS_1}${FROM_LIST}`)

    expect(journey.state().otherBusinesses).toEqual([completeBusiness(BUSINESS_1), completeBusiness(BUSINESS_2)])

    const land = await journey.dispatch(crops.location, post(landAnswers))
    expect(land.location).toBe(LIST)
    expect(await postcodes(journey)).toEqual(['WF1 2BB', 'LS8 1AA'])
    expect(journey.state().otherBusinesses).toEqual([
      { ...completeBusiness(BUSINESS_1), businessPostcode: 'WF1 2BB' },
      completeBusiness(BUSINESS_2)
    ])
  })

  it('opens an item again with its saved answers after a change is abandoned at the list', async () => {
    const journey = createRepeaterJourney(LINEAR_JOURNEY)
    journey.setBusinesses([completeBusiness(BUSINESS_1), completeBusiness(BUSINESS_2)])
    const [{ actions }] = await listRows(journey)
    await journey.dispatch(actions[0].href, post({ ...detailsAnswers, businessName: 'West Farm Ltd' }))

    expect((await listRows(journey))[0].cells[0].text).toBe('East Farm Ltd')
    const details = await journey.dispatch(actions[0].href)
    const crops = await journey.dispatch(`/grant/business-crops/${BUSINESS_1}${FROM_LIST}`)

    expect(details.viewModel.context.payload).toMatchObject({ businessName: 'East Farm Ltd' })
    expect(crops.viewModel.context.state.otherBusinesses[0]).toEqual(completeBusiness(BUSINESS_1))
  })

  it('shows the item as saved on its remove page while a change is held', async () => {
    const journey = createRepeaterJourney(LINEAR_JOURNEY)
    journey.setBusinesses([completeBusiness(BUSINESS_1), completeBusiness(BUSINESS_2)])
    const changed = { ...detailsAnswers, businessName: 'West Farm Ltd' }
    await journey.dispatch(`/grant/other-businesses/${BUSINESS_1}`, post(changed))

    const remove = await journey.dispatch(`/grant/other-businesses/${BUSINESS_1}/confirm-delete`)

    expect(remove.viewModel.context.state.otherBusinesses[0]).toEqual(completeBusiness(BUSINESS_1))
  })

  it('does not open a removed item again from a change held for it', async () => {
    const journey = createRepeaterJourney(LINEAR_JOURNEY)
    journey.setBusinesses([completeBusiness(BUSINESS_1), completeBusiness(BUSINESS_2)])
    await journey.dispatch(`/grant/other-businesses/${BUSINESS_2}`, post(detailsAnswers))

    await journey.dispatch(
      `/grant/other-businesses/${BUSINESS_2}/confirm-delete`,
      post({ action: 'delete', confirm: true })
    )

    expect((await journey.dispatch(`/grant/business-crops/${BUSINESS_2}`)).location).toBe(LIST)
  })

  it('links Back on a step to the previous step, and on the first step to the list', async () => {
    const journey = createRepeaterJourney(TASK_LIST_JOURNEY)
    journey.setBusinesses([completeBusiness(BUSINESS_1)])

    const land = await journey.dispatch(`/grant/business-irrigated-land/${BUSINESS_1}${FROM_LIST}`)
    expect(land.viewModel.backLink.href).toBe(`/grant/business-crops/${BUSINESS_1}${FROM_LIST}`)
    const crops = await journey.dispatch(land.viewModel.backLink.href)
    expect(crops.viewModel.backLink.href).toBe(`/grant/other-businesses/${BUSINESS_1}${FROM_LIST}`)
    const details = await journey.dispatch(crops.viewModel.backLink.href)
    expect(details.viewModel.backLink.href).toBe(LIST)
  })

  it('returns to Check answers through the list after a change', async () => {
    const journey = createRepeaterJourney(LINEAR_JOURNEY)
    journey.setBusinesses([completeBusiness(BUSINESS_1)])
    const list = await journey.dispatch(LIST_FROM_CHECK_ANSWERS)

    const land = await submitEveryStep(journey, list.viewModel.listTable.rows[0].actions[0].href)

    expect(land.location).toBe(LIST_FROM_CHECK_ANSWERS)
    expect((await journey.dispatch(land.location, continueFromList)).location).toBe('/grant/summary')
  })

  it('removes an item with its answers from every step, and sends its old steps to the list', async () => {
    const journey = createRepeaterJourney(LINEAR_JOURNEY)
    journey.setBusinesses([completeBusiness(BUSINESS_1), completeBusiness(BUSINESS_2)])

    const removed = await journey.dispatch(
      `/grant/other-businesses/${BUSINESS_2}/confirm-delete`,
      post({ action: 'delete', confirm: true })
    )

    expect(removed.location).toBe(LIST)
    expect(journey.state().otherBusinesses).toEqual([completeBusiness(BUSINESS_1)])
    expect((await journey.dispatch(`/grant/business-irrigated-land/${BUSINESS_2}`)).location).toBe(LIST)
  })
})

describe('a saved item that no longer fits the form', () => {
  it.each([
    ['an answer that is no longer valid', { irrigatedArea: 99999 }],
    ['an answer to a question that is no longer asked', { removedQuestion: 'Old answer' }],
    ['a question that has been added since', { cropsIrrigated: undefined }]
  ])('stops Continue and Check answers for %s, until every step is saved again', async (_label, answers) => {
    const journey = createRepeaterJourney(LINEAR_JOURNEY)
    journey.setBusinesses([
      completeBusiness(BUSINESS_1),
      { ...completeBusiness(BUSINESS_2), businessName: 'West Farm Ltd', ...answers }
    ])

    const checkAnswers = await journey.dispatch('/grant/summary')
    expect(checkAnswers.location).toBe('/grant/other-businesses')
    expect((await journey.dispatch(checkAnswers.location)).location).toBe(LIST)

    const blocked = await journey.dispatch(LIST, continueFromList)
    expect(blocked.viewName).toBe('repeat-list-table')
    expect(blocked.viewModel.errors).toEqual([
      expect.objectContaining({ text: 'Complete or remove West Farm Ltd', href: '#item-2' })
    ])
    expect(blocked.viewModel.listTable.rows).toHaveLength(2)

    await submitEveryStep(journey, blocked.viewModel.listTable.rows[1].actions[0].href)

    expect(journey.state().otherBusinesses).toEqual([completeBusiness(BUSINESS_1), completeBusiness(BUSINESS_2)])
    expect((await journey.dispatch(LIST, continueFromList)).location).toBe('/grant/summary')
    expect((await journey.dispatch('/grant/summary')).viewName).toBe('check-responses-page')
  })

  it('names the item after its number when it has no answer in the first column', async () => {
    const journey = createRepeaterJourney(LINEAR_JOURNEY)
    journey.setBusinesses([
      completeBusiness(BUSINESS_1),
      { ...completeBusiness(BUSINESS_2), businessName: '', irrigatedArea: 99999 }
    ])

    const blocked = await journey.dispatch(LIST, continueFromList)

    expect(blocked.viewModel.errors.map(({ text }) => text)).toEqual(['Complete or remove business 2'])
  })
})

describe('a multi-page repeater in the journey', () => {
  it('continues from the list to Check answers, which shows every step in one card per item', async () => {
    const journey = createRepeaterJourney(LINEAR_JOURNEY)
    journey.setBusinesses([completeBusiness(BUSINESS_1)])

    const continued = await journey.dispatch(LIST, continueFromList)
    expect(continued.location).toBe('/grant/summary')

    const checkAnswers = await journey.dispatch(continued.location)
    const [topLevelAnswers, businessCard] = checkAnswers.viewModel.checkAnswers[0].answerGroups
    expect(topLevelAnswers.rows.map(({ key }) => key.text)).toEqual(['Project name', 'Number of businesses'])
    expect(businessCard.card.title).toEqual({ text: 'Business 1' })
    expect(businessCard.rows.map(({ key }) => key.text)).toEqual([
      'Business name',
      'Postcode',
      'Crops to be irrigated',
      'Land to be irrigated'
    ])
    expect(checkAnswers.viewModel.context.relevantState).toEqual({
      projectName: 'Test project',
      numberOfBusinesses: 'TWO_TO_THREE',
      otherBusinesses: [completeBusiness(BUSINESS_1)]
    })
    expect((await journey.dispatch(checkAnswers.viewModel.backLink.href)).location).toBe(LIST)
  })

  it('asks for businesses only when the condition on the repeat page is met', async () => {
    const journey = createRepeaterJourney(LINEAR_JOURNEY)
    journey.setState({ numberOfBusinesses: 'NONE' })

    const checkAnswers = await journey.dispatch('/grant/summary')
    expect(checkAnswers.viewName).toBe('check-responses-page')
    expect(checkAnswers.viewModel.context.relevantState).toEqual({
      projectName: 'Test project',
      numberOfBusinesses: 'NONE'
    })

    journey.setState({ numberOfBusinesses: 'ONE' })
    expect((await journey.dispatch('/grant/summary')).location).toBe(LIST)
  })
})

describe.each([LINEAR_JOURNEY, TASK_LIST_JOURNEY])('multi-page repeater needing at least 2 items, on %s', (example) => {
  it('saves the first item while the list is still too short', async () => {
    const journey = createRepeaterJourney(example, withMinimum(2))

    const details = await journey.dispatch(`/grant/other-businesses/${BUSINESS_1}`, post(detailsAnswers))
    expect((await journey.dispatch(details.location)).viewModel.errors).toEqual([])
    const crops = await journey.dispatch(details.location, post(cropsAnswers))
    const land = await journey.dispatch(crops.location, post(landAnswers))

    expect(land.location).toBe(LIST)
    expect(journey.state().otherBusinesses).toEqual([completeBusiness(BUSINESS_1)])
  })

  it('asks for the minimum on the list and before Check answers, until it is met', async () => {
    const journey = createRepeaterJourney(example, withMinimum(2))
    journey.setBusinesses([completeBusiness(BUSINESS_1)])

    const blocked = await journey.dispatch(LIST, continueFromList)
    expect(blocked.viewModel.errors.map(({ text }) => text)).toEqual(['You must add at least 2 businesses'])
    expect((await journey.dispatch('/grant/summary')).location).toBe(LIST)

    journey.setBusinesses([completeBusiness(BUSINESS_1), completeBusiness(BUSINESS_2)])
    expect((await journey.dispatch(LIST, continueFromList)).statusCode).toBe(303)
    expect((await journey.dispatch('/grant/summary')).viewName).toBe('check-responses-page')
  })
})

describe('multi-page repeater in a task list with the forms engine', () => {
  const taskStatuses = (journey) =>
    buildTaskListData(journey.taskViewModel, journey.model, journey.state()).flatMap(({ items }) =>
      items.map(({ title, status }) => [title.text, status.tag.text])
    )

  it('keeps the task not started until the first item is saved, and lists no task for the item pages', async () => {
    const journey = createRepeaterJourney(TASK_LIST_JOURNEY)

    const details = await journey.dispatch(`/grant/other-businesses/${BUSINESS_1}`, post(detailsAnswers))
    await journey.dispatch(details.location, post(cropsAnswers))

    expect(taskStatuses(journey)).toEqual([
      ['Project name', 'Completed'],
      ['Number of businesses', 'Completed'],
      ['Business details', 'Not started'],
      ['Check your answers', 'Cannot start yet'],
      ['Confirm and send', 'Cannot start yet']
    ])
  })

  it('completes the task once an item is saved, and returns to the task list', async () => {
    const journey = createRepeaterJourney(TASK_LIST_JOURNEY)

    const land = await submitEveryStep(journey, `/grant/other-businesses/${BUSINESS_1}`)

    expect(land.location).toBe(LIST)
    expect((await journey.dispatch(LIST)).viewModel.backLink).toEqual({
      href: '/grant/number-of-businesses',
      text: 'Back'
    })
    expect((await journey.dispatch(LIST, continueFromList)).location).toBe('/grant/tasks')
    expect(taskStatuses(journey)).toContainEqual(['Business details', 'Completed'])
  })

  it('shows the task as in progress while a saved item no longer fits the form', async () => {
    const journey = createRepeaterJourney(TASK_LIST_JOURNEY)
    journey.setBusinesses([completeBusiness(BUSINESS_1), detailsOnlyBusiness(BUSINESS_2)])
    await journey.dispatch(LIST)

    expect(taskStatuses(journey)).toContainEqual(['Business details', 'In progress'])
  })

  it('shows the section as in progress when the task list hides its questions', async () => {
    const journey = createRepeaterJourney(TASK_LIST_JOURNEY, (definition) => {
      withMinimum(2)(definition)
      definition.metadata.tasklist.showQuestions = false
    })
    const sectionStatus = () => taskStatuses(journey).find(([title]) => title === 'Other businesses')
    journey.setState({ numberOfBusinesses: undefined })
    expect(sectionStatus()).toEqual(['Other businesses', 'Not started'])

    journey.setState({ numberOfBusinesses: 'TWO_TO_THREE' })
    journey.setBusinesses([completeBusiness(BUSINESS_1)])
    await journey.dispatch(LIST)
    expect(sectionStatus()).toEqual(['Other businesses', 'In progress'])

    journey.setBusinesses([completeBusiness(BUSINESS_1), completeBusiness(BUSINESS_2)])
    expect(sectionStatus()).toEqual(['Other businesses', 'Completed'])
  })

  it('keeps a single-page repeater without config.list as not started while its list is too short', async () => {
    const journey = createRepeaterJourney(TASK_LIST_JOURNEY, (definition) => {
      withMinimum(2)(definition)
      singlePageCardList(definition)
    })
    journey.setBusinesses([detailsOnlyBusiness(BUSINESS_1)])

    expect(taskStatuses(journey)).toContainEqual(['Business details', 'Not started'])
  })

  it('keeps the task in progress until the list has its minimum number of items', async () => {
    const journey = createRepeaterJourney(TASK_LIST_JOURNEY, withMinimum(2))
    journey.setBusinesses([completeBusiness(BUSINESS_1)])

    await journey.dispatch(LIST, continueFromList)
    expect(taskStatuses(journey)).toContainEqual(['Business details', 'In progress'])

    journey.setBusinesses([completeBusiness(BUSINESS_1), completeBusiness(BUSINESS_2)])
    expect(taskStatuses(journey)).toContainEqual(['Business details', 'Completed'])
  })
})
