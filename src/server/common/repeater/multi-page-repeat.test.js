// @vitest-environment node
// Imported first: it loads the engine before the controllers that extend it.
import {
  LINEAR_JOURNEY,
  BUSINESS_1,
  completeBusiness,
  createRepeaterJourney,
  detailsAnswers,
  loadExampleDefinition,
  submitEveryStep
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

describe('answers an item keeps when its steps are saved again', () => {
  it('drops a saved answer to a question that is no longer asked', async () => {
    const journey = createRepeaterJourney(LINEAR_JOURNEY)
    journey.setBusinesses([{ ...completeBusiness(BUSINESS_1), removedQuestion: 'Old answer' }])

    await submitEveryStep(journey, `/grant/other-businesses/${BUSINESS_1}`)

    expect(journey.state().otherBusinesses).toEqual([completeBusiness(BUSINESS_1)])
  })

  it('keeps every part of an address answered on an item page when the first step is submitted', async () => {
    const journey = createRepeaterJourney(LINEAR_JOURNEY, (definition) => {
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
    const address = {
      siteAddress__addressLine1: '1 Farm Lane',
      siteAddress__addressLine2: null,
      siteAddress__town: 'York',
      siteAddress__county: null,
      siteAddress__postcode: 'YO1 1AA'
    }
    journey.setBusinesses([{ ...completeBusiness(BUSINESS_1), ...address }])

    const details = await journey.dispatch(`/grant/other-businesses/${BUSINESS_1}`, post(detailsAnswers))
    const crops = await journey.dispatch(details.location)

    expect(crops.viewModel.context.payload).toMatchObject({
      siteAddress__addressLine1: '1 Farm Lane',
      siteAddress__town: 'York',
      siteAddress__postcode: 'YO1 1AA'
    })
  })
})

describe('numbers answered for an item', () => {
  const areaColumn = (component) => ({ title: 'Area', component })
  const showAreas = (definition) => {
    const cropsPage = definition.pages.find(({ path }) => path === '/business-crops')
    const [irrigatedArea] = definition.pages.find(({ path }) => path === '/business-irrigated-land').components
    cropsPage.components.push({
      ...irrigatedArea,
      name: 'croppedArea',
      id: '4b7a1b0e-3f5e-4a52-9d57-6c0d9d2b8e13'
    })
    definition.pages.find(({ path }) => path === '/other-businesses').config.list.columns = [
      areaColumn('croppedArea'),
      areaColumn('irrigatedArea')
    ]
  }

  it('are shown with the precision the user entered, on any step', async () => {
    const journey = createRepeaterJourney(LINEAR_JOURNEY, showAreas)

    await submitEveryStep(journey, `/grant/other-businesses/${BUSINESS_1}`, {
      crops: { croppedArea: '1500.50' },
      land: { irrigatedArea: '2000.50' }
    })
    const list = await journey.dispatch(LIST)

    expect(list.viewModel.listTable.rows[0].cells.map(({ text }) => text)).toEqual(['1,500.50ha', '2,000.50ha'])
    expect(journey.state().otherBusinesses[0]).toMatchObject({ croppedArea: 1500.5, irrigatedArea: 2000.5 })
  })
})

describe('getRepeatListHref', () => {
  const repeatPage = createRepeaterJourney(LINEAR_JOURNEY).model.pageMap.get('/other-businesses')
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
