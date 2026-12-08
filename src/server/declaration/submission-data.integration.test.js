import { readFileSync } from 'node:fs'
import { FormModel } from '@defra/forms-engine-plugin/engine/models/FormModel.js'
import { parse } from 'yaml'
import { StatePersistenceService } from '../common/services/state-persistence/state-persistence.service.js'
import DeclarationPageController from './declaration-page.controller.js'

vi.unmock('@defra/forms-model')
vi.mock('@defra/forms-engine-plugin/controllers/SummaryPageController.js', () =>
  vi.importActual('@defra/forms-engine-plugin/engine/pageControllers/SummaryPageController.js')
)
vi.mock('~/src/config/config.js', async (importOriginal) => {
  const { config } = await importOriginal()
  config.set('gas.apiEndpoint', 'https://gas.test')
  config.set('session.cache.apiEndpoint', 'https://backend.test')
  return { config }
})
vi.mock('../common/helpers/lock/lock-token.js', () => ({ mintLockToken: () => 'test-lock-token' }))
vi.mock('../common/helpers/auth/backend-auth-helper.js', () => ({ createApiHeadersForGrantsUiBackend: () => ({}) }))

afterEach(() => vi.unstubAllGlobals())

const GRANT_VERSION = '2.1.0'
const SAVED_AT = '2025-12-02T10:15:00.000Z'
const SBI = 'test-business'
const CRN = 'test-customer'
const LEGACY_ITEM_ID = 'fd1f5317-42c2-4b2c-8210-d8d039d08c45'
const EDITED_ITEM_ID = '50b295fa-c496-45ba-8c04-833d76affc67'

const EXAMPLE_FORM = new URL(
  '../../../compose/config-broker/example-grants/example-grant-with-auth/grants-ui/example-grant-with-auth.yaml',
  import.meta.url
)

function exampleDefinition() {
  const { schema, engine, name, pages } = parse(readFileSync(EXAMPLE_FORM, 'utf8'))
  const selectedPages = ['/yes-no-field', '/declaration-field', '/location-components', '/repeat-page', '/declaration']
  // The example scheme has only required repeater questions; also exercise an optional answer.
  pages
    .find(({ path }) => path === '/repeat-page')
    .components.push({
      type: 'TextField',
      name: 'repeatItemNote',
      title: 'Notes',
      id: '6f8bda70-14d1-47c3-a3f0-a37e63dca814',
      options: { required: false }
    })
  return {
    schema,
    engine,
    name,
    pages: pages.filter(({ path }) => selectedPages.includes(path))
  }
}

function journey(slug, definition, savedState) {
  const model = new FormModel(
    {
      sections: [],
      conditions: [],
      lists: [],
      startPage: definition.pages[0].path,
      ...definition,
      metadata: { version: '1.0.0', ...definition.metadata }
    },
    { basePath: slug },
    { formsService: { getFormMetadata: async () => ({}) } },
    { DeclarationPageController }
  )
  const server = { log: () => {}, cache: () => ({}) }
  const cacheService = new StatePersistenceService({ server })
  server.plugins = { 'forms-engine-plugin': { cacheService } }

  const writes = new Map()
  vi.stubGlobal('fetch', async (url, options) => {
    const { pathname } = new URL(url)
    const body = JSON.parse(options.body)
    writes.set(pathname, body)
    if (pathname === '/state/') {
      savedState = body.state
    }
    return new Response(null, { status: 204 })
  })

  return {
    writes,
    async post(path, payload = {}, itemId) {
      const page = model.pageMap.get(path)
      const requestPath = `/${slug}${path}${itemId ? `/${itemId}` : ''}`
      const request = {
        method: 'post',
        path: requestPath,
        url: new URL(requestPath, 'http://localhost'),
        params: { slug, path: path.slice(1), ...(itemId && { itemId }) },
        query: {},
        payload: { action: 'validate', ...payload },
        app: {
          model,
          stateWithDefinition: Promise.resolve({ state: { grantVersion: GRANT_VERSION, state: savedState } })
        },
        auth: { credentials: { sbi: SBI, crn: CRN, contactId: 'test-contact' } },
        yar: { flash: () => [] },
        server
      }
      const state = await cacheService.getState(request)
      const context = model.getFormContext(request, state)
      expect(context.errors ?? []).toEqual([])
      return page.makePostRouteHandler()(request, context, { redirect: (location) => ({ code: () => location }) })
    }
  }
}

function expectTimestamp(value) {
  expect(new Date(value).toISOString()).toBe(value)
}

test('resubmits the example grant with native coordinates, repeat identities and its resolved configuration version', async () => {
  const slug = 'example-grant-with-auth'
  const referenceNumber = 'EGWA-NEW-REF'
  const previousReferenceNumber = 'EGWA-OLD-REF'
  const legacyItem = {
    itemId: LEGACY_ITEM_ID,
    repeatItemName: 'Legacy item',
    repeatItemAmount: 10,
    repeatItemNote: null
  }
  const editedItem = {
    itemId: EDITED_ITEM_ID,
    repeatItemName: 'Edited item',
    repeatItemAmount: 12.5,
    repeatItemNote: null
  }
  const oldState = {
    $$__referenceNumber: referenceNumber,
    previousReferenceNumber,
    applicationStatus: 'REOPENED',
    submittedAt: SAVED_AT,
    additionalAnswers: { applicant: { business: { reference: 'FRN-TEST' } } },
    repeatItems: [
      legacyItem,
      { itemId: EDITED_ITEM_ID, repeatItemName: 'Draft item', repeatItemAmount: 15, repeatItemNote: 'Old answer' }
    ],
    mapLocationHints: { location: { text: 'UI-only hint', answer: '[0,180000]' } }
  }
  const form = journey(slug, exampleDefinition(), oldState)
  const geospatialField = [
    {
      id: 'a',
      type: 'Feature',
      properties: {
        description: 'Example location',
        coordinateGridReference: 'ST 00001',
        centroidGridReference: 'ST 00001'
      },
      geometry: { type: 'Point', coordinates: [-2.5723699, 53.2380485] }
    }
  ]
  await form.post('/yes-no-field', { yesNoField: 'false' })
  await form.post('/declaration-field', { declarationField: 'true' })
  await form.post('/location-components', {
    eastingNorthingField__easting: '0',
    eastingNorthingField__northing: '180000',
    eastingNorthingFieldDescription: '',
    osGridRefField: 'ST 678 678',
    nationalGridFieldNumberField: 'NG 1234 5678',
    latLongField__latitude: '51.51945',
    latLongField__longitude: '-0.127758',
    geospatialField: JSON.stringify(geospatialField)
  })
  await form.post(
    '/repeat-page',
    { repeatItemName: 'Edited item', repeatItemAmount: '12.5', repeatItemNote: '' },
    EDITED_ITEM_ID
  )
  await form.post('/declaration')

  const gasPayload = form.writes.get(`/grants/${slug}/applications`)
  const { submittedAt } = gasPayload.metadata
  expectTimestamp(submittedAt)
  expect(gasPayload).toStrictEqual({
    metadata: {
      clientRef: 'egwa-new-ref',
      previousClientRef: 'egwa-old-ref',
      configVersion: GRANT_VERSION,
      sbi: SBI,
      crn: CRN,
      frn: 'FRN-TEST',
      submittedAt
    },
    answers: {
      referenceNumber,
      applicant: oldState.additionalAnswers.applicant,
      yesNoField: false,
      declarationField: true,
      eastingNorthingField__easting: 0,
      eastingNorthingField__northing: 180000,
      eastingNorthingFieldDescription: null,
      osGridRefField: 'ST 678 678',
      nationalGridFieldNumberField: 'NG 1234 5678',
      latLongField__latitude: 51.51945,
      latLongField__longitude: -0.127758,
      geospatialField,
      repeatItems: [legacyItem, editedItem]
    }
  })
  const persisted = form.writes.get('/state/')
  expect(persisted).toMatchObject({
    grantVersion: GRANT_VERSION,
    state: {
      applicationStatus: 'SUBMITTED',
      submittedAt,
      submittedBy: CRN,
      mapLocationHints: oldState.mapLocationHints
    }
  })
  expect(persisted.state.repeatItems).toStrictEqual([legacyItem, editedItem])
  expect(form.writes.get('/submissions')).toStrictEqual({
    sbi: SBI,
    crn: CRN,
    grantCode: slug,
    grantVersion: GRANT_VERSION,
    referenceNumber,
    previousReferenceNumber,
    submittedAt
  })
})

test('submits only the current Woodland claim and leaves the application submission timestamp unchanged', async () => {
  const applicationRef = 'WMP-NEW-REF'
  const earlierClaim = { claimNumber: 'WMP-NEW-REF-C01', status: 'SUBMITTED', submittedAt: SAVED_AT }
  const currentClaim = {
    claimNumber: 'WMP-NEW-REF-C02',
    status: 'IN_PROGRESS',
    entitlementId: '643ecf0a462c4fa4aa51c711',
    totalClaimAmountPence: 0,
    totalEligibleArea: 24.95,
    unit: 'ha'
  }
  const form = journey(
    'woodland',
    {
      name: 'Woodland Management Plan claim',
      engine: 'V2',
      metadata: { pageConfig: { '/claim-declaration': { declarationType: 'claim' } } },
      pages: [{ path: '/claim-declaration', title: 'Confirm and send', controller: 'DeclarationPageController' }]
    },
    {
      $$__referenceNumber: applicationRef,
      previousReferenceNumber: 'WMP-OLD-REF',
      submittedAt: SAVED_AT,
      submittedBy: 'application-customer',
      centreGridReference: 'SP 4178 2432',
      claims: [earlierClaim, currentClaim],
      additionalAnswers: { applicant: { business: { reference: 'FRN-TEST' } } }
    }
  )
  await form.post('/claim-declaration')

  const gasPayload = form.writes.get('/grants/woodland/applications/wmp-new-ref/claims')
  const { submittedAt } = gasPayload.metadata
  expectTimestamp(submittedAt)
  expect(gasPayload).toStrictEqual({
    metadata: {
      grantCode: 'woodland',
      clientRef: 'wmp-new-ref',
      clientClaimRef: 'wmp-new-ref-c02',
      configVersion: GRANT_VERSION,
      sbi: SBI,
      crn: CRN,
      frn: 'FRN-TEST',
      submittedAt
    },
    claim: { entitlementId: currentClaim.entitlementId, totalClaimAmountPence: 0, quantity: 24.95 }
  })
  expect(form.writes.get('/state/').state).toMatchObject({
    applicationStatus: 'CLAIM_SUBMITTED',
    submittedAt: SAVED_AT,
    submittedBy: 'application-customer',
    claims: [earlierClaim, { ...currentClaim, status: 'SUBMITTED', submittedAt }]
  })
  expect(form.writes.has('/submissions')).toBe(false)
})
