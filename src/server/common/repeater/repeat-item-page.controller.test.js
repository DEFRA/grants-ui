// @vitest-environment node
// Imported first: it loads the engine before the controllers that extend it.
import {
  LINEAR_EXAMPLE,
  TASK_LIST_EXAMPLE,
  BUSINESS_1,
  BUSINESS_2,
  addOptionalNotes,
  completeBusiness,
  createCardListJourney,
  createRepeaterJourney,
  cropsAnswers,
  detailsOnlyBusiness,
  loadExampleDefinition
} from './multi-page-repeat.test-helpers.js'
import { FormModel } from '@defra/forms-engine-plugin/engine/models/FormModel.js'
import { evaluateTemplate } from '@defra/forms-engine-plugin/engine/helpers.js'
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
    const { model } = createCardListJourney(addOptionalNotes)
    const cropsPage = model.pageMap.get('/business-crops')
    const landPage = model.pageMap.get('/business-irrigated-land')
    const business = completeBusiness(BUSINESS_1)
    const withNotesSavedEmpty = { ...business, irrigationNotes: null }

    it.each([
      ['every answer saved and valid', cropsPage, business, true],
      ['an optional answer saved as empty', landPage, withNotesSavedEmpty, true],
      ['no answers saved for the page', cropsPage, detailsOnlyBusiness(BUSINESS_1), false],
      ['a required answer missing', landPage, { ...withNotesSavedEmpty, irrigatedArea: undefined }, false],
      ['a number outside its limits', landPage, { ...withNotesSavedEmpty, irrigatedArea: 99999 }, false],
      ['an option no longer offered', cropsPage, { ...business, cropsIrrigated: ['REMOVED'] }, false],
      ['an optional question never saved', landPage, business, false],
      ['an invalid answer on another page only', landPage, { ...withNotesSavedEmpty, cropsIrrigated: [] }, true]
    ])('with %s', (_label, page, item, complete) => {
      expect(page.isItemComplete(item)).toBe(complete)
    })
  })

  it('shows the answers and number of the item being changed', async () => {
    const journey = createCardListJourney()
    journey.setBusinesses([
      detailsOnlyBusiness(BUSINESS_1),
      { ...completeBusiness(BUSINESS_2), cropsIrrigated: ['SOFT_AND_CANE_FRUIT'] }
    ])

    const first = await journey.dispatch(`/grant/business-crops/${BUSINESS_1}`)
    const second = await journey.dispatch(`/grant/business-crops/${BUSINESS_2}`)

    expect(first.viewModel.sectionTitle).toBe('Business 1')
    expect(first.viewModel.context.payload.cropsIrrigated).toBeUndefined()
    expect(second.viewModel.sectionTitle).toBe('Business 2')
    expect(second.viewModel.context.payload).toMatchObject({ cropsIrrigated: ['SOFT_AND_CANE_FRUIT'] })
  })

  it('saves answers into the item only, leaving other items and top-level state alone', async () => {
    const journey = createCardListJourney()
    journey.setBusinesses([completeBusiness(BUSINESS_1), detailsOnlyBusiness(BUSINESS_2)])

    await journey.dispatch(
      `/grant/business-crops/${BUSINESS_2}`,
      post({ ...cropsAnswers, cropsIrrigated: ['FIELD_SCALE_EDIBLE'] })
    )

    expect(journey.state().otherBusinesses).toEqual([
      completeBusiness(BUSINESS_1),
      { ...detailsOnlyBusiness(BUSINESS_2), cropsIrrigated: ['FIELD_SCALE_EDIBLE'] }
    ])
    expect(journey.state()).not.toHaveProperty('cropsIrrigated')
  })

  it('shows the page again with errors and saves nothing when the answers are invalid', async () => {
    const journey = createCardListJourney()
    journey.setBusinesses([detailsOnlyBusiness(BUSINESS_1)])

    const result = await journey.dispatch(`/grant/business-crops/${BUSINESS_1}`, post({ action: 'validate' }))

    expect(result.viewName).toBe('index')
    expect(result.viewModel.errors).toHaveLength(1)
    expect(result.viewModel.sectionTitle).toBe('Business 1')
    expect(result.viewModel.backLink.href).toBe(`/grant/other-businesses/${BUSINESS_1}`)
    expect(journey.state().otherBusinesses).toEqual([detailsOnlyBusiness(BUSINESS_1)])
  })

  it('links Back to where the user came from when changing an answer', async () => {
    const journey = createCardListJourney()
    journey.setBusinesses([completeBusiness(BUSINESS_1)])

    const page = await journey.dispatch(
      `/grant/business-irrigated-land/${BUSINESS_1}?returnUrl=%2Fgrant%2Fother-businesses%2Fsummary`
    )

    expect(page.viewModel.backLink).toEqual({ text: 'Back', href: '/grant/other-businesses/summary' })
  })

  it('links Back to the previous page, keeping where to go afterwards, when adding an item', async () => {
    const journey = createCardListJourney()
    journey.setBusinesses([detailsOnlyBusiness(BUSINESS_1)])

    const page = await journey.dispatch(`/grant/business-crops/${BUSINESS_1}?returnUrl=%2Fgrant%2Fsummary`)

    expect(page.viewModel.backLink.href).toBe(`/grant/other-businesses/${BUSINESS_1}?returnUrl=%2Fgrant%2Fsummary`)
  })

  it('uses the task section title alone as the caption in a task list', async () => {
    const journey = createRepeaterJourney(TASK_LIST_EXAMPLE)
    journey.setBusinesses([detailsOnlyBusiness(BUSINESS_1)])

    const page = await journey.dispatch(`/grant/business-crops/${BUSINESS_1}`)

    expect(page.viewModel.sectionTitle).toBe('Other businesses')
    expect(page.viewModel.backLink.href).toBe(`/grant/other-businesses/${BUSINESS_1}`)
  })

  it.each([LINEAR_EXAMPLE, TASK_LIST_EXAMPLE])(
    'names the item being changed in the page title on %s',
    async (example) => {
      const journey = createRepeaterJourney(example)
      journey.setBusinesses([
        detailsOnlyBusiness(BUSINESS_1),
        { ...detailsOnlyBusiness(BUSINESS_2), businessName: 'West Farm Ltd' }
      ])

      const { viewModel } = await journey.dispatch(`/grant/business-crops/${BUSINESS_2}`)

      expect(evaluateTemplate(viewModel.pageTitle, viewModel.context)).toBe('Water use by West Farm Ltd')
    }
  )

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
