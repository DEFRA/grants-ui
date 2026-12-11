import { FormModel } from '@defra/forms-engine-plugin/engine/models/FormModel.js'
import { submitGrantApplication } from '../common/services/grant-application/grant-application.service.js'
import { createPageRenderer } from '../common/test-helpers/component-helpers.js'
import DeclarationPageController from './declaration-page.controller.js'

vi.unmock('@defra/forms-model')
vi.mock('@defra/forms-engine-plugin/controllers/SummaryPageController.js', () =>
  vi.importActual('@defra/forms-engine-plugin/engine/pageControllers/SummaryPageController.js')
)
vi.mock('../common/helpers/state/persist-submission-helper.js')
vi.mock('../common/services/grant-application/grant-application.service.js')

const hiddenFields = { guidanceRead: true, isRenewal: false, guidanceTitle: 'Water & land' }
const payload = {
  action: 'send',
  crumb: 'test-crumb',
  consentOptional: 'CONSENT_OPTIONAL',
  guidanceRead: 'true',
  isRenewal: 'false',
  guidanceTitle: 'Water & land',
  agreement: ['unchecked', 'true']
}
const woodlandView = 'woodland-declaration-page.html'
const grantVersion = '2.1.0'

beforeEach(() => {
  vi.clearAllMocks()
  submitGrantApplication.mockResolvedValue({ status: 204 })
})

function createJourney({ pages = [], woodland = false, previousAnswers = {} } = {}) {
  const slug = woodland ? 'woodland' : 'test-grant'
  const model = new FormModel(
    {
      name: 'Test grant',
      engine: 'V2',
      sections: [],
      lists: [],
      conditions: [],
      startPage: pages[0]?.path ?? '/declaration',
      metadata: {
        version: '1.0.0',
        pageConfig: { '/declaration': { hiddenFields, showOptionalConsent: true } }
      },
      pages: [
        ...pages,
        {
          path: '/declaration',
          title: 'Declaration',
          controller: 'DeclarationPageController',
          view: woodland ? woodlandView : undefined,
          components: woodland
            ? []
            : [
                {
                  type: 'DeclarationField',
                  name: 'agreement',
                  title: 'Declaration',
                  content: 'Check to agree.',
                  options: {}
                }
              ]
        }
      ]
    },
    { basePath: slug },
    { formsService: { getFormMetadata: async () => ({}) } },
    { DeclarationPageController }
  )
  let state = { $$__referenceNumber: 'TEST-REF', ...previousAnswers }
  const cacheService = {
    getState: () => state,
    setState: (_request, update) => {
      state = update
      return state
    }
  }
  const server = { plugins: { 'forms-engine-plugin': { cacheService } } }
  return async (pagePath, payload, itemId) => {
    const path = `/${slug}${pagePath}${itemId ? `/${itemId}` : ''}`
    const request = {
      method: 'post',
      path,
      url: new URL(path, 'http://localhost'),
      params: { slug, path: pagePath.slice(1), itemId },
      query: {},
      payload,
      app: { model, grantVersion },
      auth: { credentials: { sbi: 'test-business', crn: 'test-customer' } },
      yar: { flash: () => [] },
      server
    }
    const page = model.pageMap.get(pagePath)
    return page.makePostRouteHandler()(request, model.getFormContext(request, state), {
      redirect: (location) => ({ location, code: (statusCode) => ({ location, statusCode }) }),
      view: (template, viewModel) => ({ template, viewModel })
    })
  }
}

it('submits native coordinates and null repeat answers under the saved grant version', async () => {
  const itemId = '50b295fa-c496-45ba-8c04-833d76affc67'
  const post = createJourney({
    pages: [
      {
        path: '/site',
        title: 'Site details',
        components: [
          { type: 'EastingNorthingField', name: 'grid', title: 'Easting and northing', options: {}, schema: {} },
          { type: 'LatLongField', name: 'latLong', title: 'Latitude and longitude', options: {}, schema: {} }
        ]
      },
      {
        path: '/items',
        title: 'Items',
        controller: 'RepeatPageController',
        repeat: { options: { name: 'items', title: 'Item' }, schema: { min: 1, max: 5 } },
        components: [{ type: 'TextField', name: 'note', title: 'Notes', options: { required: false } }]
      }
    ],
    previousAnswers: { items: [{ itemId, note: 'Old answer' }] }
  })
  await post('/site', {
    action: 'validate',
    grid__easting: '0',
    grid__northing: '180000',
    latLong__latitude: '51.51945',
    latLong__longitude: '-0.127758'
  })
  await post('/items', { action: 'validate', note: '' }, itemId)
  await post('/declaration', { ...payload, grid__easting: '1', unconfiguredFlag: 'true' })

  const [slug, submission] = submitGrantApplication.mock.calls[0]
  expect(slug).toBe('test-grant')
  expect(submission.metadata.configVersion).toBe(grantVersion)
  expect(submission.answers).toEqual({
    referenceNumber: 'TEST-REF',
    grid__easting: 0,
    grid__northing: 180000,
    latLong__latitude: 51.51945,
    latLong__longitude: -0.127758,
    items: [{ itemId, note: null }],
    agreement: ['true'],
    ...hiddenFields
  })
})

const postedHiddenFields = ($) =>
  Object.fromEntries(
    $('main input[type="hidden"]')
      .get()
      .map(({ attribs }) => [attribs.name, attribs.value])
  )

it.each(['unchecked', 'omitted'])('requires a fresh agreement when the posted checkbox is %s', async (checkbox) => {
  const post = createJourney({ previousAnswers: { agreement: true } })
  const fields = { ...payload, agreement: ['unchecked'] }
  if (checkbox === 'omitted') {
    delete fields.agreement
  }
  const invalid = await post('/declaration', fields)
  expect(invalid.template).toBe('declaration-page.html')
  expect(invalid.viewModel.errors).toEqual([expect.objectContaining({ name: 'agreement', href: '#agreement' })])
  const agreement = invalid.viewModel.components.find(({ model }) => model.name === 'agreement')
  expect(agreement.model.items).toEqual([expect.objectContaining({ value: 'true', checked: false })])
  expect(submitGrantApplication).not.toHaveBeenCalled()

  const result = await post('/declaration', payload)
  expect(result.location).toBe('/test-grant/confirmation')
  expect(submitGrantApplication.mock.calls[0][1].answers).toMatchObject({ ...hiddenFields, agreement: ['true'] })
})

it.each([
  { change: 'changed', guidanceRead: 'false' },
  { change: 'duplicated', guidanceRead: ['true', 'false'] },
  { change: 'omitted' }
])('rejects a $change hidden value', async ({ guidanceRead }) => {
  const post = createJourney()
  const fields = { ...payload, guidanceRead }
  if (guidanceRead === undefined) {
    delete fields.guidanceRead
  }
  expect(await post('/declaration', fields)).toEqual({ location: '/test-grant/declaration', statusCode: 303 })
  expect(submitGrantApplication).not.toHaveBeenCalled()
})

it('renders and validates the configured fields even with the Woodland view override', async () => {
  const post = createJourney({ woodland: true })
  const render = createPageRenderer(import.meta.url, woodlandView, {}, ['src/server/woodland/views'])
  const $ = render({ page: { def: { metadata: {} } }, declarationContent: { hiddenFields } })
  const fields = postedHiddenFields($)
  const invalid = await post('/declaration', { ...fields, isRenewal: 'true' })
  expect(invalid.location).toBe('/woodland/declaration')
  expect(submitGrantApplication).not.toHaveBeenCalled()

  await post('/declaration', { ...fields, applicationConfirmation: 'true' })
  const { answers } = submitGrantApplication.mock.calls[0][1]
  expect(answers).toMatchObject(hiddenFields)
  expect(answers).not.toHaveProperty('applicationConfirmation')
})
