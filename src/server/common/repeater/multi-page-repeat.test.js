// @vitest-environment node
// Imported first: it loads the engine before the controllers that extend it.
import {
  LINEAR_JOURNEY,
  BUSINESS_1,
  completeBusiness,
  createCardListJourney,
  detailsAnswers,
  landAnswers,
  loadExampleDefinition
} from './multi-page-repeat.test-helpers.js'
import { getRepeatListHref, mergeRepeatItemPageDefs } from './multi-page-repeat.js'
import { buildPrintViewModel } from '../helpers/print-application-service/print-application-service.js'

vi.unmock('@defra/forms-model')
vi.mock('@defra/forms-engine-plugin/controllers/QuestionPageController.js', () =>
  vi.importActual('@defra/forms-engine-plugin/engine/pageControllers/QuestionPageController.js')
)
vi.mock('@defra/forms-engine-plugin/controllers/SummaryPageController.js', () =>
  vi.importActual('@defra/forms-engine-plugin/engine/pageControllers/SummaryPageController.js')
)

const LIST = '/grant/other-businesses/summary'
const post = (payload) => ({ method: 'post', payload })

describe('answers an item keeps when its first step is saved', () => {
  it('drops a saved answer to a question that is no longer asked', async () => {
    const journey = createCardListJourney()
    journey.setBusinesses([{ ...completeBusiness(BUSINESS_1), removedQuestion: 'Old answer' }])

    await journey.dispatch(`/grant/other-businesses/${BUSINESS_1}`, post(detailsAnswers))

    expect(journey.state().otherBusinesses).toEqual([completeBusiness(BUSINESS_1)])
  })

  it('keeps every part of an address answered on an item page', async () => {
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
    const business = {
      ...completeBusiness(BUSINESS_1),
      siteAddress__addressLine1: '1 Farm Lane',
      siteAddress__addressLine2: null,
      siteAddress__town: 'York',
      siteAddress__county: null,
      siteAddress__postcode: 'YO1 1AA'
    }
    journey.setBusinesses([business])

    await journey.dispatch(`/grant/other-businesses/${BUSINESS_1}`, post(detailsAnswers))

    expect(journey.state().otherBusinesses).toEqual([business])
  })
})

describe('list of added items', () => {
  it('shows a number answered on an item page with the precision the user entered', async () => {
    const journey = createCardListJourney()
    journey.setBusinesses([{ ...completeBusiness(BUSINESS_1), irrigatedArea: undefined }])

    await journey.dispatch(
      `/grant/business-irrigated-land/${BUSINESS_1}`,
      post({ ...landAnswers, irrigatedArea: '2000.50' })
    )
    const list = await journey.dispatch(LIST)

    const land = list.viewModel.checkAnswers[0].summaryList.rows.find(({ key }) => key.text === 'Land to be irrigated')
    expect(land.value.text).toBe('2,000.50ha')
    expect(journey.state().otherBusinesses[0].irrigatedArea).toBe(2000.5)
  })

  it('offers Change on each answer and no Remove link for the only item', async () => {
    const journey = createCardListJourney()
    journey.setBusinesses([completeBusiness(BUSINESS_1)])

    const [{ summaryList }] = (await journey.dispatch(LIST)).viewModel.checkAnswers

    expect(summaryList.card.actions.items).toEqual([])
    expect(summaryList.rows.every(({ actions }) => actions.items[0].text === 'Change')).toBe(true)
  })
})

describe('getRepeatListHref', () => {
  const repeatPage = createCardListJourney().model.pageMap.get('/other-businesses')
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
    const definition = loadExampleDefinition(LINEAR_JOURNEY)

    const merged = mergeRepeatItemPageDefs(definition)

    expect(merged.pages.map(({ path }) => path)).not.toContain('/business-crops')
    expect(merged.pages.map(({ path }) => path)).not.toContain('/business-irrigated-land')
    expect(merged.pages.find(({ path }) => path === '/other-businesses').components.map(({ name }) => name)).toEqual([
      'businessName',
      'businessPostcode',
      'cropsIrrigated',
      'irrigatedArea'
    ])
    expect(definition.pages.find(({ path }) => path === '/other-businesses').components).toHaveLength(2)
  })

  it('leaves a definition without item pages as it is', () => {
    const definition = { pages: [{ path: '/start', components: [] }] }

    expect(mergeRepeatItemPageDefs(definition)).toBe(definition)
  })

  it('prints the answers from every step under each item', () => {
    const definition = loadExampleDefinition(LINEAR_JOURNEY)
    const state = { projectName: 'Test project', otherBusinesses: [completeBusiness(BUSINESS_1)] }

    const viewModel = buildPrintViewModel({
      definition,
      form: definition,
      answers: state,
      savedState: state,
      slug: 'grant',
      sessionData: {},
      submittedAt: '2026-11-12T10:00:00.000Z'
    })

    const businesses = viewModel.sections.flatMap(({ questions }) => questions).find(({ repeatItems }) => repeatItems)
    expect(businesses.repeatItems[0].questions.map(({ label }) => label)).toEqual([
      'Business name',
      'Postcode',
      'Crops to be irrigated',
      'Land to be irrigated'
    ])
  })
})
