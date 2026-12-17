// @vitest-environment node
// Imported first: it loads the engine before the controllers that extend it.
import { LINEAR_EXAMPLE, VEHICLE_1, completeVehicle, createRepeaterJourney } from './multi-page-repeat.test-helpers.js'
import { buildRepeatItemRow, getRepeatItemContext } from './repeat-item-rows.js'

vi.unmock('@defra/forms-model')
vi.mock('@defra/forms-engine-plugin/controllers/QuestionPageController.js', () =>
  vi.importActual('@defra/forms-engine-plugin/engine/pageControllers/QuestionPageController.js')
)
vi.mock('@defra/forms-engine-plugin/controllers/SummaryPageController.js', () =>
  vi.importActual('@defra/forms-engine-plugin/engine/pageControllers/SummaryPageController.js')
)

describe('buildRepeatItemRow', () => {
  const { model } = createRepeaterJourney(LINEAR_EXAMPLE, (definition) => {
    const costPage = definition.pages.find(({ path }) => path === '/vehicle-cost')
    costPage.components[0].shortDescription = 'Cost of {{ vehicleRegistration }}'
  })
  const context = { componentDefMap: model.componentDefMap, relevantState: { vehicleRegistration: 'Top-level value' } }

  const buildRow = (path, name, itemState, inputs) => {
    const page = model.pageMap.get(path)
    const field = page.collection.fields.find((candidate) => candidate.name === name)
    return buildRepeatItemRow({ page, field, itemState, itemContext: getRepeatItemContext(context, itemState), inputs })
  }

  it("names an item page answer using the item's own answers", () => {
    const row = buildRow('/vehicle-cost', 'vehicleCost', completeVehicle(VEHICLE_1))

    expect(row.key.text).toBe('Cost of AB12')
  })

  it('formats a number with the precision the user entered', () => {
    const vehicle = { ...completeVehicle(VEHICLE_1), vehicleCost: 2000.5 }

    expect(buildRow('/vehicle-cost', 'vehicleCost', vehicle, { vehicleCost: '2000.50' }).value.text).toBe('£2,000.50')
  })

  it('shows the option text for a list answer and Not provided for a blank optional answer', () => {
    const vehicle = completeVehicle(VEHICLE_1)

    expect(buildRow('/vehicles', 'vehicleType', vehicle).value.text).toBe('Tractor')
    expect(buildRow('/vehicle-cost', 'vehicleCostNotes', vehicle).value.text).toBe('Not provided')
  })
})
