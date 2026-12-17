// @vitest-environment node
// Imported first: it loads the engine before the controllers that extend it.
import {
  LINEAR_EXAMPLE,
  TASK_LIST_EXAMPLE,
  VEHICLE_1,
  VEHICLE_2,
  completeVehicle,
  costAnswers,
  createRepeaterJourney,
  detailsAnswers,
  detailsOnlyVehicle,
  useAnswers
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

const LIST = '/grant/vehicles/summary'
const LIST_FROM_CHECK_ANSWERS = `${LIST}?returnUrl=%2Fgrant%2Fsummary`
const post = (payload) => ({ method: 'post', payload })
const continueFromList = post({ action: 'continue' })
const listCards = async (journey) =>
  (await journey.dispatch(LIST)).viewModel.checkAnswers.map(({ summaryList }) => summaryList.card)

describe('multi-page repeater navigation with the forms engine', () => {
  it('walks a new item through each step and back to the list', async () => {
    const journey = createRepeaterJourney(LINEAR_EXAMPLE)

    const details = await journey.dispatch(`/grant/vehicles/${VEHICLE_1}`, post(detailsAnswers))
    expect(details.location).toBe(`/grant/vehicle-use/${VEHICLE_1}`)
    const use = await journey.dispatch(details.location, post(useAnswers))
    expect(use.location).toBe(`/grant/vehicle-cost/${VEHICLE_1}`)
    const cost = await journey.dispatch(use.location, post(costAnswers))
    expect(cost.location).toBe(LIST)

    expect(journey.state().vehicles).toEqual([completeVehicle(VEHICLE_1)])
  })

  it('links Back on a step to the previous step of the same item', async () => {
    const journey = createRepeaterJourney(LINEAR_EXAMPLE)
    journey.setVehicles([completeVehicle(VEHICLE_1)])

    const cost = await journey.dispatch(`/grant/vehicle-cost/${VEHICLE_1}`)
    expect(cost.viewModel.backLink.href).toBe(`/grant/vehicle-use/${VEHICLE_1}`)
    const use = await journey.dispatch(cost.viewModel.backLink.href)
    expect(use.viewModel.backLink.href).toBe(`/grant/vehicles/${VEHICLE_1}`)
    const details = await journey.dispatch(use.viewModel.backLink.href)
    expect(details.viewModel.backLink.href).toBe('/grant/project-name')
  })

  it('keeps the answers from later steps when the first step is saved again', async () => {
    const journey = createRepeaterJourney(LINEAR_EXAMPLE)
    journey.setVehicles([completeVehicle(VEHICLE_1), completeVehicle(VEHICLE_2)])
    await journey.dispatch(`/grant/vehicles/${VEHICLE_1}`)

    const saved = await journey.dispatch(
      `/grant/vehicles/${VEHICLE_1}`,
      post({ ...detailsAnswers, vehicleRegistration: 'ZZ99' })
    )

    expect(saved.location).toBe(LIST)
    expect(journey.state().vehicles).toEqual([
      { ...completeVehicle(VEHICLE_1), vehicleRegistration: 'ZZ99' },
      completeVehicle(VEHICLE_2)
    ])
  })

  it('keeps the answers from later steps when the first request to a new model saves the first step', async () => {
    const journey = createRepeaterJourney(LINEAR_EXAMPLE)
    journey.setVehicles([completeVehicle(VEHICLE_1)])

    await journey.dispatch(`/grant/vehicles/${VEHICLE_1}`, post(detailsAnswers))

    expect(journey.state().vehicles).toEqual([completeVehicle(VEHICLE_1)])
  })

  it('goes to the first unfinished step after an earlier step is saved', async () => {
    const journey = createRepeaterJourney(LINEAR_EXAMPLE)
    journey.setVehicles([{ ...detailsOnlyVehicle(VEHICLE_1), vehicleUses: ['CROPS'], vehicleHoursPerWeek: 10 }])

    const saved = await journey.dispatch(`/grant/vehicles/${VEHICLE_1}`, post(detailsAnswers))

    expect(saved.location).toBe(`/grant/vehicle-cost/${VEHICLE_1}`)
  })

  it('saves nothing when the user starts another item and leaves', async () => {
    const journey = createRepeaterJourney(LINEAR_EXAMPLE)
    journey.setVehicles([completeVehicle(VEHICLE_1)])

    const added = await journey.dispatch(LIST, post({ action: 'add-another' }))
    await journey.dispatch(added.location)

    expect(added.location).toMatch(/^\/grant\/vehicles\/[0-9a-f-]{36}$/)
    expect(journey.state().vehicles).toEqual([completeVehicle(VEHICLE_1)])
  })

  it('tags an unfinished item, offers to continue it and stops the list Continue', async () => {
    const journey = createRepeaterJourney(LINEAR_EXAMPLE)
    journey.setVehicles([completeVehicle(VEHICLE_1), detailsOnlyVehicle(VEHICLE_2)])

    const [finished, unfinished] = await listCards(journey)
    expect(finished.title).toEqual({ text: 'Vehicle 1' })
    expect(unfinished.title.html).toContain('Incomplete')
    expect(unfinished.actions.items).toEqual([
      {
        text: 'Continue',
        href: `/grant/vehicle-use/${VEHICLE_2}?returnUrl=%2Fgrant%2Fvehicles%2Fsummary`,
        classes: 'govuk-link--no-visited-state'
      },
      {
        text: 'Remove',
        href: `/grant/vehicles/${VEHICLE_2}/confirm-delete`,
        classes: 'govuk-link--no-visited-state'
      }
    ])

    const blocked = await journey.dispatch(LIST, continueFromList)
    expect(blocked.viewName).toBe('repeat-list-summary')
    expect(blocked.viewModel.errors).toEqual([
      expect.objectContaining({ text: 'Complete or remove vehicle 2', href: `#${unfinished.attributes.id}` })
    ])
  })

  it('does not offer to remove the only item when it stops the list Continue', async () => {
    const journey = createRepeaterJourney(LINEAR_EXAMPLE)
    journey.setVehicles([detailsOnlyVehicle(VEHICLE_1)])

    const blocked = await journey.dispatch(LIST, continueFromList)

    expect(blocked.viewModel.errors).toEqual([expect.objectContaining({ text: 'Complete vehicle 1' })])
  })

  it('finishes an unfinished item from its Continue link and returns to the list', async () => {
    const journey = createRepeaterJourney(LINEAR_EXAMPLE)
    journey.setVehicles([detailsOnlyVehicle(VEHICLE_1)])
    const [card] = await listCards(journey)

    const use = await journey.dispatch(card.actions.items[0].href, post(useAnswers))
    expect(use.location).toBe(`/grant/vehicle-cost/${VEHICLE_1}?returnUrl=%2Fgrant%2Fvehicles%2Fsummary`)
    const cost = await journey.dispatch(use.location, post(costAnswers))
    expect(cost.location).toBe(LIST)
  })

  it('sends Check answers to the list while an item is unfinished', async () => {
    const journey = createRepeaterJourney(LINEAR_EXAMPLE)
    journey.setVehicles([detailsOnlyVehicle(VEHICLE_1)])

    const checkAnswers = await journey.dispatch('/grant/summary')
    expect(checkAnswers.location).toBe('/grant/vehicles')
    expect((await journey.dispatch(checkAnswers.location)).location).toBe(LIST)
  })

  it('returns to the list after an answer is changed from the list', async () => {
    const journey = createRepeaterJourney(LINEAR_EXAMPLE)
    journey.setVehicles([completeVehicle(VEHICLE_1)])
    const list = await journey.dispatch(LIST)
    const changeHours = list.viewModel.checkAnswers[0].summaryList.rows.find(
      ({ key }) => key.text === 'Hours each week'
    ).actions.items[0].href

    expect((await journey.dispatch(changeHours)).viewModel.backLink.href).toBe(LIST)
    const saved = await journey.dispatch(changeHours, post({ ...useAnswers, vehicleHoursPerWeek: '20' }))

    expect(saved.location).toBe(LIST)
    expect(journey.state().vehicles[0]).toEqual({ ...completeVehicle(VEHICLE_1), vehicleHoursPerWeek: 20 })
  })

  it('returns to Check answers through the list after a change', async () => {
    const journey = createRepeaterJourney(LINEAR_EXAMPLE)
    journey.setVehicles([completeVehicle(VEHICLE_1)])
    const list = await journey.dispatch(LIST_FROM_CHECK_ANSWERS)
    const changeCost = list.viewModel.checkAnswers[0].summaryList.rows.find(({ key }) => key.text === 'Cost').actions
      .items[0].href

    const saved = await journey.dispatch(changeCost, post(costAnswers))
    expect(saved.location).toBe(LIST_FROM_CHECK_ANSWERS)
    expect((await journey.dispatch(saved.location, continueFromList)).location).toBe('/grant/summary')
  })

  it.each([
    ['an unknown item', `/grant/vehicle-use/${VEHICLE_2}`],
    ['no item', '/grant/vehicle-use']
  ])('sends a step opened for %s to the list', async (_label, path) => {
    const journey = createRepeaterJourney(LINEAR_EXAMPLE)
    journey.setVehicles([completeVehicle(VEHICLE_1)])

    expect((await journey.dispatch(path)).location).toBe(LIST)
    expect((await journey.dispatch(path, post(useAnswers))).location).toBe(LIST)
    expect(journey.state().vehicles).toEqual([completeVehicle(VEHICLE_1)])
  })

  it('removes an item with its answers from every step, and sends its old steps to the list', async () => {
    const journey = createRepeaterJourney(LINEAR_EXAMPLE)
    journey.setVehicles([completeVehicle(VEHICLE_1), completeVehicle(VEHICLE_2)])

    const removed = await journey.dispatch(
      `/grant/vehicles/${VEHICLE_2}/confirm-delete`,
      post({ action: 'delete', confirm: true })
    )

    expect(removed.location).toBe(LIST)
    expect(journey.state().vehicles).toEqual([completeVehicle(VEHICLE_1)])
    expect((await journey.dispatch(`/grant/vehicle-cost/${VEHICLE_2}`)).location).toBe(LIST)
  })

  it('treats a saved answer that is no longer valid as unfinished', async () => {
    const journey = createRepeaterJourney(LINEAR_EXAMPLE)
    journey.setVehicles([{ ...completeVehicle(VEHICLE_1), vehicleHoursPerWeek: 9999 }])

    expect((await journey.dispatch('/grant/summary')).location).toBe('/grant/vehicles')
    const [card] = await listCards(journey)
    expect(card.title.html).toContain('Incomplete')
    expect(card.actions.items[0].href).toContain(`/grant/vehicle-use/${VEHICLE_1}`)
  })

  it('shows a step that has only optional questions', async () => {
    const journey = createRepeaterJourney(LINEAR_EXAMPLE, (definition) => {
      const costPage = definition.pages.find(({ path }) => path === '/vehicle-cost')
      costPage.components = costPage.components.filter(({ name }) => name === 'vehicleCostNotes')
    })
    journey.setVehicles([detailsOnlyVehicle(VEHICLE_1)])

    const use = await journey.dispatch(`/grant/vehicle-use/${VEHICLE_1}`, post(useAnswers))
    expect(use.location).toBe(`/grant/vehicle-cost/${VEHICLE_1}`)
    const notes = await journey.dispatch(use.location, post({ action: 'validate', vehicleCostNotes: '' }))
    expect(notes.location).toBe(LIST)
  })

  it('continues from the list to Check answers, which shows every step in one card per item', async () => {
    const journey = createRepeaterJourney(LINEAR_EXAMPLE)
    journey.setVehicles([completeVehicle(VEHICLE_1)])

    const continued = await journey.dispatch(LIST, continueFromList)
    expect(continued.location).toBe('/grant/summary')

    const checkAnswers = await journey.dispatch(continued.location)
    const [projectAnswers, vehicleCard] = checkAnswers.viewModel.checkAnswers[0].answerGroups
    expect(projectAnswers.rows.map(({ key }) => key.text)).toEqual(['Project name'])
    expect(vehicleCard.card.title).toEqual({ text: 'Vehicle 1' })
    expect(vehicleCard.rows.map(({ key }) => key.text)).toEqual([
      'Vehicle type',
      'Registration number',
      'Uses',
      'Hours each week',
      'Cost',
      'Cost notes (optional)'
    ])
    expect(checkAnswers.viewModel.context.relevantState).toEqual({
      projectName: 'Test project',
      vehicles: [completeVehicle(VEHICLE_1)]
    })
    expect((await journey.dispatch(checkAnswers.viewModel.backLink.href)).location).toBe(LIST)
  })

  it('asks the item pages only when the condition on their repeat page is met', async () => {
    const journey = createRepeaterJourney(LINEAR_EXAMPLE, (definition) => {
      const projectName = definition.pages.find(({ path }) => path === '/project-name').components[0]
      definition.conditions = [
        {
          id: '5f0f7f4e-3c5b-4d53-9a0b-1f3f6d2f9c11',
          displayName: 'Project has vehicles',
          items: [
            {
              id: '8a2d6c1e-7b1f-4a37-8a45-2d9e5b7c3f22',
              componentId: projectName.id,
              operator: 'is',
              type: 'StringValue',
              value: 'Vehicles'
            }
          ]
        }
      ]
      definition.pages.find(({ path }) => path === '/vehicles').condition = definition.conditions[0].id
    })

    expect((await journey.dispatch('/grant/summary')).viewName).toBe('check-responses-page')

    await journey.dispatch('/grant/project-name', post({ action: 'validate', projectName: 'Vehicles' }))
    journey.setVehicles([detailsOnlyVehicle(VEHICLE_1)])
    expect((await journey.dispatch('/grant/summary')).location).toBe('/grant/vehicles')
  })
})

describe('multi-page repeater in a task list with the forms engine', () => {
  const taskStatuses = (journey) =>
    buildTaskListData(journey.taskViewModel, journey.model, journey.state()).flatMap(({ items }) =>
      items.map(({ title, status }) => [title.text, status.tag.text])
    )

  it('keeps the task open while an item is unfinished, and lists no task for the item pages', async () => {
    const journey = createRepeaterJourney(TASK_LIST_EXAMPLE)

    const details = await journey.dispatch(`/grant/vehicles/${VEHICLE_1}`, post(detailsAnswers))

    expect(details.location).toBe(`/grant/vehicle-use/${VEHICLE_1}`)
    expect(taskStatuses(journey)).toEqual([
      ['Project name', 'Completed'],
      ['Vehicle details', 'Not started'],
      ['Check your answers', 'Cannot start yet'],
      ['Confirm and send', 'Cannot start yet']
    ])
  })

  it('completes the task once every step of every item is answered, and returns to the task list', async () => {
    const journey = createRepeaterJourney(TASK_LIST_EXAMPLE)
    journey.setVehicles([detailsOnlyVehicle(VEHICLE_1)])

    const use = await journey.dispatch(`/grant/vehicle-use/${VEHICLE_1}`, post(useAnswers))
    const cost = await journey.dispatch(use.location, post(costAnswers))
    expect(cost.location).toBe(LIST)
    expect((await journey.dispatch(LIST)).viewModel.backLink).toEqual({
      href: '/grant/tasks',
      text: 'Back to task list'
    })
    expect((await journey.dispatch(LIST, continueFromList)).location).toBe('/grant/tasks')
    expect(taskStatuses(journey)).toContainEqual(['Vehicle details', 'Completed'])
  })

  it('keeps the answers from later steps when the first step is changed from the list', async () => {
    const journey = createRepeaterJourney(TASK_LIST_EXAMPLE)
    journey.setVehicles([completeVehicle(VEHICLE_1)])

    const saved = await journey.dispatch(
      `/grant/vehicles/${VEHICLE_1}?returnUrl=%2Fgrant%2Fvehicles%2Fsummary`,
      post(detailsAnswers)
    )

    expect(saved.location).toBe(LIST)
    expect(journey.state().vehicles).toEqual([completeVehicle(VEHICLE_1)])
  })
})
