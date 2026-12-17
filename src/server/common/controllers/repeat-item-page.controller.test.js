// @vitest-environment node
// Imported first: it loads the engine before the controllers that extend it.
import {
  LINEAR_EXAMPLE,
  TASK_LIST_EXAMPLE,
  VEHICLE_1,
  VEHICLE_2,
  completeVehicle,
  createRepeaterJourney,
  detailsOnlyVehicle,
  loadExampleDefinition,
  useAnswers
} from '../helpers/multi-page-repeat.test-helpers.js'
import { FormModel } from '@defra/forms-engine-plugin/engine/models/FormModel.js'
import RepeatItemPageController from './repeat-item-page.controller.js'

vi.unmock('@defra/forms-model')
vi.mock('@defra/forms-engine-plugin/controllers/QuestionPageController.js', () =>
  vi.importActual('@defra/forms-engine-plugin/engine/pageControllers/QuestionPageController.js')
)
vi.mock('@defra/forms-engine-plugin/controllers/SummaryPageController.js', () =>
  vi.importActual('@defra/forms-engine-plugin/engine/pageControllers/SummaryPageController.js')
)

const post = (payload) => ({ method: 'post', payload })

describe('RepeatItemPageController with the forms engine', () => {
  describe('whether an item is complete for the page', () => {
    const { model } = createRepeaterJourney(LINEAR_EXAMPLE)
    const usePage = model.pageMap.get('/vehicle-use')
    const costPage = model.pageMap.get('/vehicle-cost')
    const { vehicleCostNotes, ...withoutOptionalAnswerSaved } = completeVehicle(VEHICLE_1)

    it.each([
      ['every answer saved and valid', usePage, completeVehicle(VEHICLE_1), true],
      ['an optional answer saved as empty', costPage, completeVehicle(VEHICLE_1), true],
      ['no answers saved for the page', usePage, detailsOnlyVehicle(VEHICLE_1), false],
      ['a required answer missing', usePage, { ...completeVehicle(VEHICLE_1), vehicleUses: undefined }, false],
      ['a number outside its limits', usePage, { ...completeVehicle(VEHICLE_1), vehicleHoursPerWeek: 9999 }, false],
      ['an option no longer offered', usePage, { ...completeVehicle(VEHICLE_1), vehicleUses: ['REMOVED'] }, false],
      ['an optional question never saved', costPage, withoutOptionalAnswerSaved, false],
      ['an invalid answer on another page only', costPage, { ...completeVehicle(VEHICLE_1), vehicleUses: [] }, true]
    ])('with %s', (_label, page, item, complete) => {
      expect(page.isItemComplete(item)).toBe(complete)
    })
  })

  it('shows the answers and number of the item being changed', async () => {
    const journey = createRepeaterJourney(LINEAR_EXAMPLE)
    journey.setVehicles([detailsOnlyVehicle(VEHICLE_1), { ...completeVehicle(VEHICLE_2), vehicleHoursPerWeek: 40 }])

    const first = await journey.dispatch(`/grant/vehicle-use/${VEHICLE_1}`)
    const second = await journey.dispatch(`/grant/vehicle-use/${VEHICLE_2}`)

    expect(first.viewModel.sectionTitle).toBe('Vehicle 1')
    expect(first.viewModel.context.payload.vehicleHoursPerWeek).toBeUndefined()
    expect(second.viewModel.sectionTitle).toBe('Vehicle 2')
    expect(second.viewModel.context.payload).toMatchObject({ vehicleUses: ['CROPS'], vehicleHoursPerWeek: 40 })
  })

  it('saves answers into the item only, leaving other items and top-level state alone', async () => {
    const journey = createRepeaterJourney(LINEAR_EXAMPLE)
    journey.setVehicles([completeVehicle(VEHICLE_1), detailsOnlyVehicle(VEHICLE_2)])

    await journey.dispatch(`/grant/vehicle-use/${VEHICLE_2}`, post({ ...useAnswers, vehicleUses: ['WOODLAND'] }))

    expect(journey.state().vehicles).toEqual([
      completeVehicle(VEHICLE_1),
      { ...detailsOnlyVehicle(VEHICLE_2), vehicleUses: ['WOODLAND'], vehicleHoursPerWeek: 10 }
    ])
    expect(journey.state()).not.toHaveProperty('vehicleUses')
  })

  it('shows the page again with errors and saves nothing when the answers are invalid', async () => {
    const journey = createRepeaterJourney(LINEAR_EXAMPLE)
    journey.setVehicles([detailsOnlyVehicle(VEHICLE_1)])

    const result = await journey.dispatch(
      `/grant/vehicle-use/${VEHICLE_1}`,
      post({ ...useAnswers, vehicleHoursPerWeek: '500' })
    )

    expect(result.viewName).toBe('index')
    expect(result.viewModel.errors).toHaveLength(1)
    expect(result.viewModel.sectionTitle).toBe('Vehicle 1')
    expect(result.viewModel.backLink.href).toBe(`/grant/vehicles/${VEHICLE_1}`)
    expect(journey.state().vehicles).toEqual([detailsOnlyVehicle(VEHICLE_1)])
  })

  it('links Back to where the user came from when changing an answer', async () => {
    const journey = createRepeaterJourney(LINEAR_EXAMPLE)
    journey.setVehicles([completeVehicle(VEHICLE_1)])

    const page = await journey.dispatch(`/grant/vehicle-cost/${VEHICLE_1}?returnUrl=%2Fgrant%2Fvehicles%2Fsummary`)

    expect(page.viewModel.backLink).toEqual({ text: 'Back', href: '/grant/vehicles/summary' })
  })

  it('links Back to the previous page, keeping where to go afterwards, when adding an item', async () => {
    const journey = createRepeaterJourney(LINEAR_EXAMPLE)
    journey.setVehicles([detailsOnlyVehicle(VEHICLE_1)])

    const page = await journey.dispatch(`/grant/vehicle-use/${VEHICLE_1}?returnUrl=%2Fgrant%2Fsummary`)

    expect(page.viewModel.backLink.href).toBe(`/grant/vehicles/${VEHICLE_1}?returnUrl=%2Fgrant%2Fsummary`)
  })

  it('keeps the item caption with the task section title in a task list', async () => {
    const journey = createRepeaterJourney(TASK_LIST_EXAMPLE)
    journey.setVehicles([detailsOnlyVehicle(VEHICLE_1)])

    const page = await journey.dispatch(`/grant/vehicle-use/${VEHICLE_1}`)

    expect(page.viewModel.sectionTitle).toBe('Vehicles: Vehicle 1')
    expect(page.viewModel.backLink.href).toBe(`/grant/vehicles/${VEHICLE_1}`)
  })

  it('raises no error outside the request when a later page stops the model being built', async () => {
    const uncaughtException = vi.fn()
    process.on('uncaughtException', uncaughtException)

    expect(
      () =>
        new FormModel(loadExampleDefinition(LINEAR_EXAMPLE), { basePath: 'grant' }, {}, { RepeatItemPageController })
    ).toThrow('Page controller CheckResponsesPageController does not exist')
    await new Promise(setImmediate)

    process.off('uncaughtException', uncaughtException)
    expect(uncaughtException).not.toHaveBeenCalled()
  })
})
