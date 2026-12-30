// @vitest-environment node
// Imported first: it loads the engine before the controllers that extend it.
import {
  LINEAR_JOURNEY,
  BUSINESS_1,
  addOptionalNotes,
  completeBusiness,
  createRepeaterJourney
} from './multi-page-repeat.test-helpers.js'
import { buildRepeatItemRow, getRepeatItemContext } from './repeat-item-rows.js'

vi.unmock('@defra/forms-model')
vi.mock('@defra/forms-engine-plugin/controllers/QuestionPageController.js', () =>
  vi.importActual('@defra/forms-engine-plugin/engine/pageControllers/QuestionPageController.js')
)
vi.mock('@defra/forms-engine-plugin/controllers/SummaryPageController.js', () =>
  vi.importActual('@defra/forms-engine-plugin/engine/pageControllers/SummaryPageController.js')
)

describe('buildRepeatItemRow', () => {
  const { model } = createRepeaterJourney(LINEAR_JOURNEY, (definition) => {
    addOptionalNotes(definition)
    const landPage = definition.pages.find(({ path }) => path === '/business-irrigated-land')
    landPage.components[0].shortDescription = 'Land irrigated by {{ businessName }}'
  })
  const context = { componentDefMap: model.componentDefMap, relevantState: { businessName: 'Top-level value' } }

  const buildRow = (path, name, itemState, inputs) => {
    const page = model.pageMap.get(path)
    const field = page.collection.fields.find((candidate) => candidate.name === name)
    return buildRepeatItemRow({ page, field, itemState, itemContext: getRepeatItemContext(context, itemState), inputs })
  }

  it("names an item page answer using the item's own answers", () => {
    const row = buildRow('/business-irrigated-land', 'irrigatedArea', completeBusiness(BUSINESS_1))

    expect(row.key.text).toBe('Land irrigated by East Farm Ltd')
  })

  it('formats a number with the precision the user entered', () => {
    const business = { ...completeBusiness(BUSINESS_1), irrigatedArea: 2000.5 }

    expect(
      buildRow('/business-irrigated-land', 'irrigatedArea', business, { irrigatedArea: '2000.50' }).value.text
    ).toBe('2,000.50ha')
  })

  it('shows the option text for a list answer and Not provided for a blank optional answer', () => {
    const business = { ...completeBusiness(BUSINESS_1), irrigationNotes: null }

    expect(buildRow('/business-crops', 'cropsIrrigated', business).value.html).toContain('Arable crops')
    expect(buildRow('/business-irrigated-land', 'irrigationNotes', business).value.text).toBe('Not provided')
  })
})
