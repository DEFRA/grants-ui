// @vitest-environment node
// Imported first: it loads the engine before the controllers that extend it.
import {
  LINEAR_EXAMPLE,
  VEHICLE_1,
  completeVehicle,
  costAnswers,
  createRepeaterJourney,
  detailsAnswers,
  loadExampleDefinition
} from './multi-page-repeat.test-helpers.js'
import { getRepeatListHref, mergeRepeatItemPageDefs } from './multi-page-repeat.js'
import { buildPrintViewModel } from './print-application-service/print-application-service.js'

vi.unmock('@defra/forms-model')
vi.mock('@defra/forms-engine-plugin/controllers/QuestionPageController.js', () =>
  vi.importActual('@defra/forms-engine-plugin/engine/pageControllers/QuestionPageController.js')
)
vi.mock('@defra/forms-engine-plugin/controllers/SummaryPageController.js', () =>
  vi.importActual('@defra/forms-engine-plugin/engine/pageControllers/SummaryPageController.js')
)

const LIST = '/grant/vehicles/summary'
const post = (payload) => ({ method: 'post', payload })

describe('answers an item keeps when its first step is saved', () => {
  it('drops a saved answer to a question that is no longer asked', async () => {
    const journey = createRepeaterJourney(LINEAR_EXAMPLE)
    journey.setVehicles([{ ...completeVehicle(VEHICLE_1), removedQuestion: 'Old answer' }])

    await journey.dispatch(`/grant/vehicles/${VEHICLE_1}`, post(detailsAnswers))

    expect(journey.state().vehicles).toEqual([completeVehicle(VEHICLE_1)])
  })

  it('keeps every part of an address answered on an item page', async () => {
    const journey = createRepeaterJourney(LINEAR_EXAMPLE, (definition) => {
      definition.pages
        .find(({ path }) => path === '/vehicle-use')
        .components.push({
          type: 'UkAddressField',
          name: 'vehicleAddress',
          title: 'Where the vehicle is kept',
          id: '9c1e5c0f-4f0e-4f0b-9d2e-6f2f1c0f7a11',
          options: { required: true }
        })
    })
    const vehicle = {
      ...completeVehicle(VEHICLE_1),
      vehicleAddress__addressLine1: '1 Farm Lane',
      vehicleAddress__addressLine2: null,
      vehicleAddress__town: 'York',
      vehicleAddress__county: null,
      vehicleAddress__postcode: 'YO1 1AA'
    }
    journey.setVehicles([vehicle])

    await journey.dispatch(`/grant/vehicles/${VEHICLE_1}`, post(detailsAnswers))

    expect(journey.state().vehicles).toEqual([vehicle])
  })
})

describe('list of added items', () => {
  it('shows a number answered on an item page with the precision the user entered', async () => {
    const journey = createRepeaterJourney(LINEAR_EXAMPLE)
    journey.setVehicles([{ ...completeVehicle(VEHICLE_1), vehicleCost: undefined }])

    await journey.dispatch(`/grant/vehicle-cost/${VEHICLE_1}`, post({ ...costAnswers, vehicleCost: '2000.50' }))
    const list = await journey.dispatch(LIST)

    const cost = list.viewModel.checkAnswers[0].summaryList.rows.find(({ key }) => key.text === 'Cost')
    expect(cost.value.text).toBe('£2,000.50')
    expect(journey.state().vehicles[0].vehicleCost).toBe(2000.5)
  })

  it('offers Change on each answer and no Remove link for the only item', async () => {
    const journey = createRepeaterJourney(LINEAR_EXAMPLE)
    journey.setVehicles([completeVehicle(VEHICLE_1)])

    const [{ summaryList }] = (await journey.dispatch(LIST)).viewModel.checkAnswers

    expect(summaryList.card.actions.items).toEqual([])
    expect(summaryList.rows.every(({ actions }) => actions.items[0].text === 'Change')).toBe(true)
  })
})

describe('getRepeatListHref', () => {
  const repeatPage = createRepeaterJourney(LINEAR_EXAMPLE).model.pageMap.get('/vehicles')
  const listFromCheckAnswers = `${LIST}?returnUrl=%2Fgrant%2Fsummary`

  it.each([
    ['no onward destination', undefined, LIST],
    ['an onward destination', '/grant/summary', listFromCheckAnswers],
    ['the list as the destination', LIST, LIST],
    ['the list carrying its own destination', listFromCheckAnswers, listFromCheckAnswers]
  ])('links to the list with %s', (_label, returnUrl, href) => {
    expect(getRepeatListHref(repeatPage, { query: { returnUrl } })).toBe(href)
  })
})

describe('mergeRepeatItemPageDefs', () => {
  it('moves item page questions onto their repeat page for print', () => {
    const definition = loadExampleDefinition(LINEAR_EXAMPLE)

    const merged = mergeRepeatItemPageDefs(definition)

    expect(merged.pages.map(({ path }) => path)).not.toContain('/vehicle-use')
    expect(merged.pages.map(({ path }) => path)).not.toContain('/vehicle-cost')
    expect(merged.pages.find(({ path }) => path === '/vehicles').components.map(({ name }) => name)).toEqual([
      'vehicleType',
      'vehicleRegistration',
      'vehicleUses',
      'vehicleHoursPerWeek',
      'vehicleCost',
      'vehicleCostNotes'
    ])
    expect(definition.pages.find(({ path }) => path === '/vehicles').components).toHaveLength(2)
  })

  it('leaves a definition without item pages as it is', () => {
    const definition = { pages: [{ path: '/start', components: [] }] }

    expect(mergeRepeatItemPageDefs(definition)).toBe(definition)
  })

  it('prints the answers from every step under each item', () => {
    const definition = loadExampleDefinition(LINEAR_EXAMPLE)
    const state = { projectName: 'Test project', vehicles: [completeVehicle(VEHICLE_1)] }

    const viewModel = buildPrintViewModel({
      definition,
      form: definition,
      answers: state,
      savedState: state,
      slug: 'grant',
      sessionData: {},
      submittedAt: '2026-11-12T10:00:00.000Z'
    })

    const vehicles = viewModel.sections.flatMap(({ questions }) => questions).find(({ repeatItems }) => repeatItems)
    expect(vehicles.repeatItems[0].questions.map(({ label }) => label)).toEqual([
      'Vehicle type',
      'Registration number',
      'Uses',
      'Hours each week',
      'Cost',
      'Cost notes (optional)'
    ])
  })
})
