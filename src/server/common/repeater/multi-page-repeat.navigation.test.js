// @vitest-environment node
// Imported first: it loads the engine before the controllers that extend it.
import {
  LINEAR_JOURNEY,
  TASK_LIST_JOURNEY,
  BUSINESS_1,
  BUSINESS_2,
  completeBusiness,
  createCardListJourney,
  createRepeaterJourney,
  cropsAnswers,
  detailsAnswers,
  detailsOnlyBusiness,
  landAnswers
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
const post = (payload) => ({ method: 'post', payload })
const continueFromList = post({ action: 'continue' })
const listCards = async (journey) =>
  (await journey.dispatch(LIST)).viewModel.checkAnswers.map(({ summaryList }) => summaryList.card)

const withMinimum = (min) => (definition) => {
  definition.pages.find(({ path }) => path === '/other-businesses').repeat.schema.min = min
}

describe('multi-page repeater navigation with the forms engine', () => {
  it('walks a new item through each step and back to the list', async () => {
    const journey = createCardListJourney()

    const details = await journey.dispatch(`/grant/other-businesses/${BUSINESS_1}`, post(detailsAnswers))
    expect(details.location).toBe(`/grant/business-crops/${BUSINESS_1}`)
    const crops = await journey.dispatch(details.location, post(cropsAnswers))
    expect(crops.location).toBe(`/grant/business-irrigated-land/${BUSINESS_1}`)
    const land = await journey.dispatch(crops.location, post(landAnswers))
    expect(land.location).toBe(LIST)

    expect(journey.state().otherBusinesses).toEqual([completeBusiness(BUSINESS_1)])
  })

  it('links Back on a step to the previous step of the same item', async () => {
    const journey = createCardListJourney()
    journey.setBusinesses([completeBusiness(BUSINESS_1)])

    const land = await journey.dispatch(`/grant/business-irrigated-land/${BUSINESS_1}`)
    expect(land.viewModel.backLink.href).toBe(`/grant/business-crops/${BUSINESS_1}`)
    const crops = await journey.dispatch(land.viewModel.backLink.href)
    expect(crops.viewModel.backLink.href).toBe(`/grant/other-businesses/${BUSINESS_1}`)
    const details = await journey.dispatch(crops.viewModel.backLink.href)
    expect(details.viewModel.backLink.href).toBe('/grant/project-name')
  })

  it('keeps the answers from later steps when the first step is saved again', async () => {
    const journey = createCardListJourney()
    journey.setBusinesses([completeBusiness(BUSINESS_1), completeBusiness(BUSINESS_2)])
    await journey.dispatch(`/grant/other-businesses/${BUSINESS_1}`)

    const saved = await journey.dispatch(
      `/grant/other-businesses/${BUSINESS_1}`,
      post({ ...detailsAnswers, businessPostcode: 'WF1 2BB' })
    )

    expect(saved.location).toBe(LIST)
    expect(journey.state().otherBusinesses).toEqual([
      { ...completeBusiness(BUSINESS_1), businessPostcode: 'WF1 2BB' },
      completeBusiness(BUSINESS_2)
    ])
  })

  it('keeps the answers from later steps when the first request to a new model saves the first step', async () => {
    const journey = createCardListJourney()
    journey.setBusinesses([completeBusiness(BUSINESS_1)])

    await journey.dispatch(`/grant/other-businesses/${BUSINESS_1}`, post(detailsAnswers))

    expect(journey.state().otherBusinesses).toEqual([completeBusiness(BUSINESS_1)])
  })

  it('goes to the first unfinished step after an earlier step is saved', async () => {
    const journey = createCardListJourney()
    journey.setBusinesses([{ ...detailsOnlyBusiness(BUSINESS_1), cropsIrrigated: ['ARABLE'] }])

    const saved = await journey.dispatch(`/grant/other-businesses/${BUSINESS_1}`, post(detailsAnswers))

    expect(saved.location).toBe(`/grant/business-irrigated-land/${BUSINESS_1}`)
  })

  it('saves nothing when the user starts another item and leaves', async () => {
    const journey = createCardListJourney()
    journey.setBusinesses([completeBusiness(BUSINESS_1)])

    const added = await journey.dispatch(LIST, post({ action: 'add-another' }))
    await journey.dispatch(added.location)

    expect(added.location).toMatch(/^\/grant\/other-businesses\/[0-9a-f-]{36}$/)
    expect(journey.state().otherBusinesses).toEqual([completeBusiness(BUSINESS_1)])
  })

  it('tags an unfinished item, offers to continue it and stops the list Continue', async () => {
    const journey = createCardListJourney()
    journey.setBusinesses([completeBusiness(BUSINESS_1), detailsOnlyBusiness(BUSINESS_2)])

    const [finished, unfinished] = await listCards(journey)
    expect(finished.title).toEqual({ text: 'Business 1' })
    expect(unfinished.title.html).toContain('Incomplete')
    expect(unfinished.actions.items).toEqual([
      {
        text: 'Continue',
        href: `/grant/business-crops/${BUSINESS_2}?returnUrl=%2Fgrant%2Fother-businesses%2Fsummary`,
        classes: 'govuk-link--no-visited-state'
      },
      {
        text: 'Remove',
        href: `/grant/other-businesses/${BUSINESS_2}/confirm-delete`,
        classes: 'govuk-link--no-visited-state'
      }
    ])

    const blocked = await journey.dispatch(LIST, continueFromList)
    expect(blocked.viewName).toBe('repeat-list-summary')
    expect(blocked.viewModel.errors).toEqual([
      expect.objectContaining({ text: 'Complete or remove business 2', href: `#${unfinished.attributes.id}` })
    ])
  })

  it('does not offer to remove the only item when it stops the list Continue', async () => {
    const journey = createCardListJourney()
    journey.setBusinesses([detailsOnlyBusiness(BUSINESS_1)])

    const blocked = await journey.dispatch(LIST, continueFromList)

    expect(blocked.viewModel.errors).toEqual([expect.objectContaining({ text: 'Complete business 1' })])
  })

  it('finishes an unfinished item from its Continue link and returns to the list', async () => {
    const journey = createCardListJourney()
    journey.setBusinesses([detailsOnlyBusiness(BUSINESS_1)])
    const [card] = await listCards(journey)

    const crops = await journey.dispatch(card.actions.items[0].href, post(cropsAnswers))
    expect(crops.location).toBe(
      `/grant/business-irrigated-land/${BUSINESS_1}?returnUrl=%2Fgrant%2Fother-businesses%2Fsummary`
    )
    const land = await journey.dispatch(crops.location, post(landAnswers))
    expect(land.location).toBe(LIST)
  })

  it('sends Check answers to the list while an item is unfinished', async () => {
    const journey = createCardListJourney()
    journey.setBusinesses([detailsOnlyBusiness(BUSINESS_1)])

    const checkAnswers = await journey.dispatch('/grant/summary')
    expect(checkAnswers.location).toBe('/grant/other-businesses')
    expect((await journey.dispatch(checkAnswers.location)).location).toBe(LIST)
  })

  it('returns to the list after an answer is changed from the list', async () => {
    const journey = createCardListJourney()
    journey.setBusinesses([completeBusiness(BUSINESS_1)])
    const list = await journey.dispatch(LIST)
    const changeCrops = list.viewModel.checkAnswers[0].summaryList.rows.find(
      ({ key }) => key.text === 'Crops to be irrigated'
    ).actions.items[0].href

    expect((await journey.dispatch(changeCrops)).viewModel.backLink.href).toBe(LIST)
    const saved = await journey.dispatch(
      changeCrops,
      post({ ...cropsAnswers, cropsIrrigated: ['SOFT_AND_CANE_FRUIT'] })
    )

    expect(saved.location).toBe(LIST)
    expect(journey.state().otherBusinesses[0]).toEqual({
      ...completeBusiness(BUSINESS_1),
      cropsIrrigated: ['SOFT_AND_CANE_FRUIT']
    })
  })

  it('returns to Check answers through the list after a change', async () => {
    const journey = createCardListJourney()
    journey.setBusinesses([completeBusiness(BUSINESS_1)])
    const list = await journey.dispatch(LIST_FROM_CHECK_ANSWERS)
    const changeLand = list.viewModel.checkAnswers[0].summaryList.rows.find(
      ({ key }) => key.text === 'Land to be irrigated'
    ).actions.items[0].href

    const saved = await journey.dispatch(changeLand, post(landAnswers))
    expect(saved.location).toBe(LIST_FROM_CHECK_ANSWERS)
    expect((await journey.dispatch(saved.location, continueFromList)).location).toBe('/grant/summary')
  })

  it.each([
    ['an unknown item', `/grant/business-crops/${BUSINESS_2}`],
    ['no item', '/grant/business-crops']
  ])('sends a step opened for %s to the list', async (_label, path) => {
    const journey = createCardListJourney()
    journey.setBusinesses([completeBusiness(BUSINESS_1)])

    expect((await journey.dispatch(path)).location).toBe(LIST)
    expect((await journey.dispatch(path, post(cropsAnswers))).location).toBe(LIST)
    expect(journey.state().otherBusinesses).toEqual([completeBusiness(BUSINESS_1)])
  })

  it('removes an item with its answers from every step, and sends its old steps to the list', async () => {
    const journey = createCardListJourney()
    journey.setBusinesses([completeBusiness(BUSINESS_1), completeBusiness(BUSINESS_2)])

    const removed = await journey.dispatch(
      `/grant/other-businesses/${BUSINESS_2}/confirm-delete`,
      post({ action: 'delete', confirm: true })
    )

    expect(removed.location).toBe(LIST)
    expect(journey.state().otherBusinesses).toEqual([completeBusiness(BUSINESS_1)])
    expect((await journey.dispatch(`/grant/business-irrigated-land/${BUSINESS_2}`)).location).toBe(LIST)
  })

  it('treats a saved answer that is no longer valid as unfinished', async () => {
    const journey = createCardListJourney()
    journey.setBusinesses([{ ...completeBusiness(BUSINESS_1), irrigatedArea: 99999 }])

    expect((await journey.dispatch('/grant/summary')).location).toBe('/grant/other-businesses')
    const [card] = await listCards(journey)
    expect(card.title.html).toContain('Incomplete')
    expect(card.actions.items[0].href).toContain(`/grant/business-irrigated-land/${BUSINESS_1}`)
  })

  it('treats an item holding an answer to a removed question as unfinished until its first page is saved', async () => {
    const journey = createCardListJourney()
    journey.setBusinesses([{ ...completeBusiness(BUSINESS_1), removedQuestion: 'Old answer' }])

    expect((await journey.dispatch('/grant/summary')).location).toBe('/grant/other-businesses')
    const [card] = await listCards(journey)
    expect(card.title.html).toContain('Incomplete')

    const saved = await journey.dispatch(card.actions.items[0].href, post(detailsAnswers))

    expect(saved.location).toBe(LIST)
    expect(journey.state().otherBusinesses).toEqual([completeBusiness(BUSINESS_1)])
    expect((await journey.dispatch('/grant/summary')).viewName).toBe('check-responses-page')
  })

  it('keeps an item finished when it holds every part of an address answered on an item page', async () => {
    const journey = createCardListJourney((definition) => {
      definition.pages
        .find(({ path }) => path === '/business-crops')
        .components.push({
          type: 'UkAddressField',
          name: 'siteAddress',
          title: 'Where the water will be used',
          id: '9c1e5c0f-4f0e-4f0b-9d2e-6f2f1c0f7a11',
          options: { required: true }
        })
    })
    journey.setBusinesses([completeBusiness(BUSINESS_1)])
    const address = {
      siteAddress__addressLine1: '1 Farm Lane',
      siteAddress__town: 'York',
      siteAddress__postcode: 'YO1 1AA'
    }

    const blankParts = { siteAddress__uprn: '', siteAddress__addressLine2: '', siteAddress__county: '' }

    await journey.dispatch(`/grant/business-crops/${BUSINESS_1}`, post({ ...cropsAnswers, ...address, ...blankParts }))

    expect(journey.state().otherBusinesses[0]).toMatchObject(address)
    const [card] = await listCards(journey)
    expect(card.title).toEqual({ text: 'Business 1' })
  })

  it('shows a step that has only optional questions', async () => {
    const journey = createCardListJourney((definition) => {
      const landPage = definition.pages.find(({ path }) => path === '/business-irrigated-land')
      landPage.components[0].options.required = false
    })
    journey.setBusinesses([detailsOnlyBusiness(BUSINESS_1)])

    const crops = await journey.dispatch(`/grant/business-crops/${BUSINESS_1}`, post(cropsAnswers))
    expect(crops.location).toBe(`/grant/business-irrigated-land/${BUSINESS_1}`)
    const land = await journey.dispatch(crops.location, post({ action: 'validate', irrigatedArea: '' }))
    expect(land.location).toBe(LIST)
  })

  it('continues from the list to Check answers, which shows every step in one card per item', async () => {
    const journey = createCardListJourney()
    journey.setBusinesses([completeBusiness(BUSINESS_1)])

    const continued = await journey.dispatch(LIST, continueFromList)
    expect(continued.location).toBe('/grant/summary')

    const checkAnswers = await journey.dispatch(continued.location)
    const [projectAnswers, businessCard] = checkAnswers.viewModel.checkAnswers[0].answerGroups
    expect(projectAnswers.rows.map(({ key }) => key.text)).toEqual(['Project name'])
    expect(businessCard.card.title).toEqual({ text: 'Business 1' })
    expect(businessCard.rows.map(({ key }) => key.text)).toEqual([
      'Business name',
      'Postcode',
      'Crops to be irrigated',
      'Land to be irrigated'
    ])
    expect(checkAnswers.viewModel.context.relevantState).toEqual({
      projectName: 'Test project',
      otherBusinesses: [completeBusiness(BUSINESS_1)]
    })
    expect((await journey.dispatch(checkAnswers.viewModel.backLink.href)).location).toBe(LIST)
  })

  it('asks the item pages only when the condition on their repeat page is met', async () => {
    const journey = createCardListJourney((definition) => {
      const projectName = definition.pages.find(({ path }) => path === '/project-name').components[0]
      definition.conditions = [
        {
          id: '5f0f7f4e-3c5b-4d53-9a0b-1f3f6d2f9c11',
          displayName: 'Project shares water',
          items: [
            {
              id: '8a2d6c1e-7b1f-4a37-8a45-2d9e5b7c3f22',
              componentId: projectName.id,
              operator: 'is',
              type: 'StringValue',
              value: 'Shared'
            }
          ]
        }
      ]
      definition.pages.find(({ path }) => path === '/other-businesses').condition = definition.conditions[0].id
    })

    expect((await journey.dispatch('/grant/summary')).viewName).toBe('check-responses-page')

    await journey.dispatch('/grant/project-name', post({ action: 'validate', projectName: 'Shared' }))
    journey.setBusinesses([detailsOnlyBusiness(BUSINESS_1)])
    expect((await journey.dispatch('/grant/summary')).location).toBe('/grant/other-businesses')
  })
})

describe.each([
  ['the card list', () => createCardListJourney(withMinimum(2))],
  ['the table', () => createRepeaterJourney(LINEAR_JOURNEY, withMinimum(2))],
  ['a task list', () => createRepeaterJourney(TASK_LIST_JOURNEY, withMinimum(2))]
])('multi-page repeater needing at least 2 items, on %s', (_label, createJourney) => {
  it('finishes the first item while the list is still too short', async () => {
    const journey = createJourney()

    const details = await journey.dispatch(`/grant/other-businesses/${BUSINESS_1}`, post(detailsAnswers))
    expect((await journey.dispatch(details.location)).viewModel.errors).toEqual([])
    const crops = await journey.dispatch(details.location, post(cropsAnswers))
    const land = await journey.dispatch(crops.location, post(landAnswers))

    expect(land.location).toBe(LIST)
    expect(journey.state().otherBusinesses).toEqual([completeBusiness(BUSINESS_1)])
  })

  it('asks for the minimum on the list and before Check answers, until it is met', async () => {
    const journey = createJourney()
    journey.setBusinesses([completeBusiness(BUSINESS_1)])

    const blocked = await journey.dispatch(LIST, continueFromList)
    expect(blocked.viewModel.errors.map(({ text }) => text)).toEqual(['You must add at least 2 businesses'])
    expect((await journey.dispatch('/grant/summary')).location).toBe('/grant/other-businesses')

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

  it('keeps the task open while an item is unfinished, and lists no task for the item pages', async () => {
    const journey = createRepeaterJourney(TASK_LIST_JOURNEY)

    const details = await journey.dispatch(`/grant/other-businesses/${BUSINESS_1}`, post(detailsAnswers))

    expect(details.location).toBe(`/grant/business-crops/${BUSINESS_1}`)
    expect(taskStatuses(journey)).toEqual([
      ['Project name', 'Completed'],
      ['Business details', 'Not started'],
      ['Check your answers', 'Cannot start yet'],
      ['Confirm and send', 'Cannot start yet']
    ])
  })

  it('completes the task once every step of every item is answered, and returns to the task list', async () => {
    const journey = createRepeaterJourney(TASK_LIST_JOURNEY)
    journey.setBusinesses([detailsOnlyBusiness(BUSINESS_1)])

    const crops = await journey.dispatch(`/grant/business-crops/${BUSINESS_1}`, post(cropsAnswers))
    const land = await journey.dispatch(crops.location, post(landAnswers))
    expect(land.location).toBe(LIST)
    expect((await journey.dispatch(LIST)).viewModel.backLink).toEqual({
      href: '/grant/tasks',
      text: 'Back to task list'
    })
    expect((await journey.dispatch(LIST, continueFromList)).location).toBe('/grant/tasks')
    expect(taskStatuses(journey)).toContainEqual(['Business details', 'Completed'])
  })

  it('keeps the task open until the list has its minimum number of items', async () => {
    const journey = createRepeaterJourney(TASK_LIST_JOURNEY, withMinimum(2))
    journey.setBusinesses([completeBusiness(BUSINESS_1)])

    await journey.dispatch(LIST, continueFromList)
    expect(taskStatuses(journey)).toContainEqual(['Business details', 'Not started'])

    journey.setBusinesses([completeBusiness(BUSINESS_1), completeBusiness(BUSINESS_2)])
    expect(taskStatuses(journey)).toContainEqual(['Business details', 'Completed'])
  })

  it('keeps the answers from later steps when the first step is changed from the list', async () => {
    const journey = createRepeaterJourney(TASK_LIST_JOURNEY)
    journey.setBusinesses([completeBusiness(BUSINESS_1)])

    const saved = await journey.dispatch(
      `/grant/other-businesses/${BUSINESS_1}?returnUrl=%2Fgrant%2Fother-businesses%2Fsummary`,
      post(detailsAnswers)
    )

    expect(saved.location).toBe(`/grant/business-crops/${BUSINESS_1}?returnUrl=%2Fgrant%2Fother-businesses%2Fsummary`)
    expect(journey.state().otherBusinesses).toEqual([completeBusiness(BUSINESS_1)])
  })
})
