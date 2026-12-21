// @vitest-environment node
// Imported first: it loads the engine before the controllers that extend it.
import {
  LINEAR_JOURNEY,
  TASK_LIST_JOURNEY,
  BUSINESS_1,
  BUSINESS_2,
  addOptionalNotes,
  completeBusiness,
  createRepeaterJourney,
  cropsAnswers,
  detailsOnlyBusiness,
  landAnswers
} from './multi-page-repeat.test-helpers.js'
import { evaluateTemplate } from '@defra/forms-engine-plugin/engine/helpers.js'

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
    const { model } = createRepeaterJourney(LINEAR_JOURNEY, addOptionalNotes)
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
    const journey = createRepeaterJourney(LINEAR_JOURNEY)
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
    const journey = createRepeaterJourney(LINEAR_JOURNEY)
    journey.setBusinesses([completeBusiness(BUSINESS_1), completeBusiness(BUSINESS_2)])

    await journey.dispatch(
      `/grant/business-irrigated-land/${BUSINESS_2}`,
      post({ ...landAnswers, irrigatedArea: '25' })
    )

    expect(journey.state().otherBusinesses).toEqual([
      completeBusiness(BUSINESS_1),
      { ...completeBusiness(BUSINESS_2), irrigatedArea: 25 }
    ])
    expect(journey.state()).not.toHaveProperty('irrigatedArea')
  })

  it('holds the answers of a step before the last one without saving them', async () => {
    const journey = createRepeaterJourney(LINEAR_JOURNEY)
    journey.setBusinesses([completeBusiness(BUSINESS_1)])
    const cropsPath = `/grant/business-crops/${BUSINESS_1}`

    await journey.dispatch(cropsPath, post({ ...cropsAnswers, cropsIrrigated: ['FIELD_SCALE_EDIBLE'] }))

    expect(journey.state().otherBusinesses).toEqual([completeBusiness(BUSINESS_1)])
    expect((await journey.dispatch(cropsPath)).viewModel.context.payload).toMatchObject({
      cropsIrrigated: ['FIELD_SCALE_EDIBLE']
    })
  })

  it('shows the page again with errors and saves nothing when the answers are invalid', async () => {
    const journey = createRepeaterJourney(LINEAR_JOURNEY)
    journey.setBusinesses([detailsOnlyBusiness(BUSINESS_1)])

    const result = await journey.dispatch(`/grant/business-crops/${BUSINESS_1}`, post({ action: 'validate' }))

    expect(result.viewName).toBe('index')
    expect(result.viewModel.errors).toHaveLength(1)
    expect(result.viewModel.sectionTitle).toBe('Business 1')
    expect(result.viewModel.backLink.href).toBe(`/grant/other-businesses/${BUSINESS_1}`)
    expect(journey.state().otherBusinesses).toEqual([detailsOnlyBusiness(BUSINESS_1)])
  })

  it('links Back to the previous page, keeping where to go afterwards', async () => {
    const journey = createRepeaterJourney(LINEAR_JOURNEY)
    journey.setBusinesses([completeBusiness(BUSINESS_1)])

    const page = await journey.dispatch(`/grant/business-irrigated-land/${BUSINESS_1}?returnUrl=%2Fgrant%2Fsummary`)

    expect(page.viewModel.backLink).toEqual({
      text: 'Back',
      href: `/grant/business-crops/${BUSINESS_1}?returnUrl=%2Fgrant%2Fsummary`
    })
  })

  it('uses the task section title alone as the caption of every step in a task list', async () => {
    const journey = createRepeaterJourney(TASK_LIST_JOURNEY)
    journey.setBusinesses([detailsOnlyBusiness(BUSINESS_1)])

    const newItem = await journey.dispatch(`/grant/other-businesses/${BUSINESS_2}`)
    const firstStep = await journey.dispatch(`/grant/other-businesses/${BUSINESS_1}`)
    const page = await journey.dispatch(`/grant/business-crops/${BUSINESS_1}`)

    expect(newItem.viewModel.sectionTitle).toBe('Other businesses')
    expect(firstStep.viewModel.sectionTitle).toBe('Other businesses')
    expect(page.viewModel.sectionTitle).toBe('Other businesses')
    expect(page.viewModel.backLink.href).toBe(`/grant/other-businesses/${BUSINESS_1}`)
  })

  it.each([LINEAR_JOURNEY, TASK_LIST_JOURNEY])(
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

  it('uses the item title as the page title of a page that has none', async () => {
    const journey = createRepeaterJourney(LINEAR_JOURNEY, (definition) => {
      addOptionalNotes(definition)
      definition.pages.find(({ path }) => path === '/business-irrigated-land').title = ''
    })
    journey.setBusinesses([completeBusiness(BUSINESS_1)])

    const { viewModel } = await journey.dispatch(`/grant/business-irrigated-land/${BUSINESS_1}`)

    expect(viewModel.pageTitle).toBe('Business')
  })
})
