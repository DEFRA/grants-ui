// @ts-nocheck
import Joi from 'joi'
import { vi } from 'vitest'
import MapSelectPageController from './map-select-page.controller.js'
import { setupControllerMocks } from '~/src/__mocks__/controller-mocks.js'
import { fetchActionsForParcel, fetchParcels } from '~/src/server/land-grants/services/land-grants.service.js'
import { isNoActionsMockEnabled } from '~/src/server/common/helpers/mock-overrides.js'
import { getLandGrantsUserContext } from '~/src/server/land-grants/services/land-grants-user-context.js'
import { log, error, LogCodes } from '~/src/server/common/helpers/logging/log.js'
import { logUpstreamError } from '~/src/server/common/helpers/logging/upstream-error.js'
import { fetchAuthorisedParcelIds } from '~/src/server/land-grants/services/parcel-cache.js'

vi.mock('@defra/forms-engine-plugin/controllers/QuestionPageController.js', async () => {
  const { QuestionPageController } = await import('~/src/__mocks__/@defra/forms-engine-plugin-question.js')
  return {
    QuestionPageController: class extends QuestionPageController {
      collection = { formSchema: Joi.object() }
    }
  }
})

vi.mock('~/src/server/common/helpers/logging/upstream-error.js', () => ({ logUpstreamError: vi.fn() }))
vi.mock('~/src/server/land-grants/services/parcel-cache.js', () => ({ fetchAuthorisedParcelIds: vi.fn() }))

const PAGE_PATH = '/select-land-parcel'

const noEligibleActionsError = (parcelReference) =>
  `There are no actions available for parcel ${parcelReference}. Select another land parcel to continue.`

function makePageDef(path = PAGE_PATH) {
  return { path }
}

function makeModel(config = {}, metadata = {}) {
  return { def: { metadata: { pageConfig: { [PAGE_PATH]: config }, ...metadata } } }
}

vi.mock('~/src/server/task-list/task-list.helper.js', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    withTaskContext: (Base) => Base
  }
})

vi.mock('~/src/server/land-grants/services/land-grants.service.js', () => ({
  fetchActionsForParcel: vi.fn(),
  fetchParcels: vi.fn()
}))

vi.mock('~/src/server/common/helpers/mock-overrides.js', () => ({
  isNoActionsMockEnabled: vi.fn().mockReturnValue(false)
}))

vi.mock('~/src/server/land-grants/services/land-grants-user-context.js', () => ({
  getLandGrantsUserContext: vi.fn().mockReturnValue({ defraIdToken: 'token', sbi: '123456789' })
}))

function makeController(config = {}, metadata = {}) {
  const controller = new MapSelectPageController(makeModel(config, metadata), makePageDef())
  setupControllerMocks(controller)
  controller.pageDef = makePageDef()
  controller.getViewModel = vi.fn().mockReturnValue({ pageTitle: 'Select a land parcel' })
  controller.getHref = vi.fn((path) => path)
  return controller
}

function makeRequest(payload = {}, path = '/select-land-parcel') {
  return { payload, path, query: {}, auth: { credentials: { sbi: '123456789', token: 'token' } } }
}

function makeContext(state = {}) {
  return { state }
}

function makeH() {
  return {
    view: vi.fn().mockReturnValue('view-response'),
    redirect: vi.fn().mockReturnValue('redirect-response')
  }
}

const expectNoActionsError = (h, parcelReferences = ['SD7148 9160'], selectedParcelIds = ['SD7148-9160']) =>
  expect(h.view).toHaveBeenCalledWith(
    'map-select-parcel',
    expect.objectContaining({
      errors: parcelReferences.map((reference) => ({
        html: noEligibleActionsError(reference),
        href: '#land-parcels'
      })),
      selectedParcelIds
    })
  )

describe('MapSelectPageController', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    fetchParcels.mockResolvedValue([{ sheetId: 'SD7148', parcelId: '9160', area: { value: 1.5 }, actions: [] }])
    fetchAuthorisedParcelIds.mockResolvedValue(['SD7148-9160', 'SD7148-9161'])
    isNoActionsMockEnabled.mockReturnValue(false)
  })
  afterEach(() => vi.restoreAllMocks())

  describe('constructor', () => {
    it.each([
      ['defaults to false with no page config', {}, {}, false],
      ['is true when the page config sets it', { multiSelect: true }, {}, true],
      ['is false when the page config unsets it', { multiSelect: false }, {}, false],
      [
        'is forced false by grant-level singleParcelSubmission',
        { multiSelect: true },
        { singleParcelSubmission: true },
        false
      ],
      ['stays true when singleParcelSubmission is absent', { multiSelect: true }, {}, true]
    ])('multiSelect %s', (_name, config, metadata, expected) => {
      const controller = new MapSelectPageController(makeModel(config, metadata), makePageDef())
      expect(controller.multiSelect).toBe(expected)
    })

    it.each([
      ['defaults to [] when metadata omits it', {}, []],
      ['is ignored when metadata sets a non-array', { enabledLandActions: 'CLIG3' }, []],
      ['is taken from metadata', { enabledLandActions: ['CLIG3'] }, ['CLIG3']]
    ])('enabledLandActions %s', (_name, metadata, expected) => {
      const controller = new MapSelectPageController(makeModel({}, metadata), makePageDef())
      expect(controller.enabledLandActions).toEqual(expected)
    })
  })

  describe('parcel pagination', () => {
    function seedParcels(count) {
      fetchParcels.mockResolvedValue(
        Array.from({ length: count }, (_, index) => ({
          sheetId: 'SD7148',
          parcelId: String(9000 + index),
          area: { value: 1.5 }
        })).reverse()
      )
    }

    it.each([
      [20, undefined],
      [21, { pageSize: 20 }]
    ])('renders all %i parcels with pagination enabled only above the threshold', async (total, parcelPagination) => {
      seedParcels(total)
      const h = makeH()
      await makeController().handleGet(makeRequest(), makeContext(), h)
      const view = h.view.mock.lastCall[1]
      expect(view.parcels).toHaveLength(total)
      expect(view.parcelRange).toEqual({ first: 1, last: total, total })
      expect(view.parcelPagination).toEqual(parcelPagination)
    })

    it('passes the configured page size to the list', async () => {
      seedParcels(8)
      const h = makeH()
      await makeController({ parcelPageSize: 5 }).handleGet(makeRequest(), makeContext(), h)
      expect(h.view.mock.lastCall[1].parcelPagination).toEqual({ pageSize: 5 })
    })

    it.each([
      [{}, false],
      [{ parcelView: 'list' }, true]
    ])('keeps the active view on a rejected Continue with %j', async (payload, showParcelList) => {
      seedParcels(45)
      const request = { ...makeRequest(payload), method: 'post', query: { parcelPage: '2' } }
      const h = makeH()

      await makeController().handlePost(request, makeContext(), h)

      expect(h.view.mock.lastCall[1]).toMatchObject({
        parcelRange: { first: 1, last: 45, total: 45 },
        errors: [{ text: 'Select a land parcel before you continue.', href: '#land-parcels' }],
        showParcelList
      })
    })
  })

  describe('parcel search', () => {
    beforeEach(() => {
      fetchParcels.mockResolvedValue(
        ['SO3757-3184', 'SO3757-3185', 'SD6351-8781'].map((id) => {
          const [sheetId, parcelId] = id.split('-')
          return { sheetId, parcelId, area: { value: 1 } }
        })
      )
    })

    const search = (parcelSearch, request = makeRequest()) => ({
      ...request,
      query: { ...request.query, parcelSearch }
    })
    const excludedIds = (view) => view.parcels.filter((parcel) => parcel.excluded).map((parcel) => parcel.id)

    it('flags the parcels a search excludes and counts only the matches', async () => {
      const h = makeH()
      await makeController().handleGet(search(' so3757 '), makeContext(), h)
      const view = h.view.mock.lastCall[1]
      expect(view.parcels).toHaveLength(3)
      expect(excludedIds(view)).toEqual(['SD6351-8781'])
      expect(view.parcelRange).toEqual({ first: 1, last: 2, total: 2 })
      expect(view.parcelSearch).toEqual({
        query: 'so3757',
        action: '/select-land-parcel',
        origin: undefined,
        clearHref: '/select-land-parcel',
        noMatches: false
      })
      expect(view.formAction).toBe('/select-land-parcel?parcelSearch=so3757')
    })

    it('reports no matches with a clear link that keeps the confirmation-page origin', async () => {
      const h = makeH()
      const request = search('INVALID999', { ...makeRequest(), query: { origin: 'confirm-land-and-actions' } })
      await makeController().handleGet(request, makeContext(), h)
      const view = h.view.mock.lastCall[1]
      expect(view.parcelRange).toEqual({ first: 0, last: 0, total: 0 })
      expect(view.parcelSearch).toMatchObject({
        noMatches: true,
        origin: 'confirm-land-and-actions',
        clearHref: '/select-land-parcel?origin=confirm-land-and-actions'
      })
      expect(view.formAction).toBe('/select-land-parcel?parcelSearch=INVALID999&origin=confirm-land-and-actions')
    })

    it.each([['so'], [['SO3757']], [undefined]])('shows every parcel for the unsearchable query %j', async (query) => {
      const h = makeH()
      await makeController().handleGet(search(query), makeContext(), h)
      const view = h.view.mock.lastCall[1]
      expect(excludedIds(view)).toEqual([])
      expect(view.parcelRange.total).toBe(3)
      expect(view.parcelSearch.noMatches).toBe(false)
    })

    it('ignores characters beyond the longest searchable query', async () => {
      const h = makeH()
      await makeController().handleGet(search(`3184${'x'.repeat(200)}`), makeContext(), h)
      expect(h.view.mock.lastCall[1].parcelSearch.query).toHaveLength(100)
    })

    it('keeps the search and the pagination on a rejected Continue', async () => {
      const h = makeH()
      const request = { ...search('3185'), method: 'post' }
      await makeController({ parcelPageSize: 2 }).handlePost(request, makeContext(), h)
      expect(h.view.mock.lastCall[1]).toMatchObject({
        parcelRange: { first: 1, last: 1, total: 1 },
        parcelPagination: { pageSize: 2 },
        formAction: '/select-land-parcel?parcelSearch=3185',
        errors: [{ text: 'Select a land parcel before you continue.', href: '#land-parcels' }]
      })
    })

    it('links a rejected Continue to the search when nothing matches it', async () => {
      const h = makeH()
      const request = { ...search('INVALID999'), method: 'post' }
      await makeController().handlePost(request, makeContext(), h)
      expect(h.view.mock.lastCall[1]).toMatchObject({
        parcelSearch: { noMatches: true },
        errors: [{ text: 'Select a land parcel before you continue.', href: '#parcel-search-input' }]
      })
    })
  })

  describe('handleGet', () => {
    it('requests only basic parcel data before a parcel is selected', async () => {
      const h = makeH()
      await makeController().handleGet(
        makeRequest(),
        makeContext({
          selectedParcelIds: ['SD7148-9160'],
          multiSelectParcelIdsByPage: { [PAGE_PATH]: ['SD7148-9160'] }
        }),
        h
      )
      expect(fetchParcels).toHaveBeenCalledWith(expect.any(Object), expect.any(Object))
    })

    it('restores saved multi-select answers for this page and skips unavailable parcels', async () => {
      const h = makeH()
      const context = makeContext({
        selectedParcelIds: ['SD7148-9161'],
        multiSelectParcelIdsByPage: { [PAGE_PATH]: ['SD7148-9160', 'SD7148-9999'] }
      })

      await makeController({ multiSelect: true }).handleGet(makeRequest(), context, h)

      expect(h.view).toHaveBeenCalledWith(
        'map-select-parcel',
        expect.objectContaining({
          selectedParcelIds: ['SD7148-9160']
        })
      )
    })

    it('does not restore a single-select answer on the multi-select page', async () => {
      const h = makeH()
      const context = makeContext({
        selectedParcelId: 'SD7148-9160',
        selectedParcelIds: ['SD7148-9160']
      })

      await makeController({ multiSelect: true }).handleGet(makeRequest(), context, h)

      expect(h.view).toHaveBeenCalledWith('map-select-parcel', expect.objectContaining({ selectedParcelIds: [] }))
    })

    it('loads the list and totals on the server using the parcel service', async () => {
      const h = makeH()
      const request = makeRequest()
      await makeController().handleGet(request, makeContext(), h)
      expect(fetchParcels).toHaveBeenCalledExactlyOnceWith(request, expect.any(Object))
      expect(h.view).toHaveBeenCalledWith(
        'map-select-parcel',
        expect.objectContaining({
          parcels: [expect.objectContaining({ id: 'SD7148-9160', area: '1.5000 ha' })],
          totalArea: '1.5000'
        })
      )
    })

    it('renders the parcel-fetch failure and logs the upstream error without exposing its message', async () => {
      fetchParcels.mockRejectedValueOnce(new Error('upstream detail'))
      const h = makeH()
      await makeController().handleGet(makeRequest(), makeContext(), h)
      expect(h.view).toHaveBeenCalledWith(
        'map-select-parcel',
        expect.objectContaining({
          parcels: [],
          errors: [{ text: 'Unable to load your land parcels. Try again later.' }]
        })
      )
      expect(logUpstreamError).toHaveBeenCalledWith(
        expect.objectContaining({
          endpoint: 'Land parcels lookup',
          service: 'land-grants-api',
          errorMessage: 'upstream detail'
        }),
        expect.any(Object)
      )
    })

    it('logs the upstream status carried on the error code', async () => {
      fetchParcels.mockRejectedValueOnce(Object.assign(new Error('bad gateway'), { code: 502 }))
      await makeController().handleGet(makeRequest(), makeContext(), makeH())
      expect(logUpstreamError).toHaveBeenCalledWith(
        expect.objectContaining({ upstreamStatus: 502 }),
        expect.any(Object)
      )
    })

    it('renders the no-parcels error when the account has no land', async () => {
      fetchParcels.mockResolvedValueOnce([])
      const h = makeH()
      await makeController().handleGet(makeRequest(), makeContext(), h)
      expect(h.view).toHaveBeenCalledWith(
        'map-select-parcel',
        expect.objectContaining({
          parcels: [],
          errors: [{ text: 'No land parcels were found for your account.' }]
        })
      )
    })

    it.each([
      ['defaults multiSelect false and sets formAction from the path', {}, { multiSelect: false }],
      ['passes multiSelect true when the page config sets it', { multiSelect: true }, { multiSelect: true }]
    ])('renders the map view — %s', async (_name, config, expected) => {
      const h = makeH()

      await makeController(config).handleGet(makeRequest({}, '/my-path'), makeContext(), h)

      expect(h.view).toHaveBeenCalledWith(
        'map-select-parcel',
        expect.objectContaining({ ...expected, formAction: '/my-path' })
      )
    })

    it('starts a fresh selection without preselecting the last parcel from state', async () => {
      const h = makeH()

      await makeController().handleGet(makeRequest(), makeContext({ selectedParcelId: 'SD7148-9160' }), h)

      expect(h.view).toHaveBeenCalledWith(
        'map-select-parcel',
        expect.not.objectContaining({ selectedParcelIds: expect.anything() })
      )
    })

    it.each([
      ['SD7148-9160', ['SD7148-9160']],
      ['SD7148-9999', undefined]
    ])('only preselects the requested parcel %s if it is available', async (parcelId, selectedParcelIds) => {
      const h = makeH()
      const request = { ...makeRequest(), query: { parcelId } }

      await makeController().handleGet(request, makeContext(), h)

      expect(h.view.mock.lastCall[1].selectedParcelIds).toEqual(selectedParcelIds)
    })

    it('passes the grant journey enabled actions to the map view', async () => {
      const h = makeH()

      await makeController({}, { enabledLandActions: ['CLIG3', 'CSAM3'] }).handleGet(makeRequest(), makeContext(), h)

      expect(h.view).toHaveBeenCalledWith(
        'map-select-parcel',
        expect.objectContaining({ enabledLandActions: ['CLIG3', 'CSAM3'] })
      )
    })

    it('shows Cancel and preserves the confirmation-page origin in the form action when opened from there', async () => {
      const h = makeH()
      const request = makeRequest({}, '/select-land-parcel')
      request.query = { origin: 'confirm-land-and-actions' }

      await makeController().handleGet(request, makeContext(), h)

      expect(h.view).toHaveBeenCalledWith(
        'map-select-parcel',
        expect.objectContaining({
          formAction: '/select-land-parcel?origin=confirm-land-and-actions',
          cancelHref: '/confirm-land-and-actions'
        })
      )
    })

    it('does not show Cancel when opened as part of the normal journey', async () => {
      const h = makeH()

      await makeController().handleGet(makeRequest(), makeContext(), h)

      expect(h.view).toHaveBeenCalledWith('map-select-parcel', expect.objectContaining({ cancelHref: undefined }))
    })
  })

  describe('handlePost — validation', () => {
    it.each([
      ['no landParcels key', {}, {}, 'Select a land parcel before you continue.'],
      ['an empty string', { landParcels: '' }, {}, 'Select a land parcel before you continue.'],
      ['an empty array', { landParcels: [] }, {}, 'Select a land parcel before you continue.'],
      [
        'nothing selected in multi-select mode',
        {},
        { multiSelect: true },
        'Select at least one land parcel before you continue.'
      ]
    ])('re-renders with an error given %s', async (_name, payload, config, errorText) => {
      const controller = makeController(config)
      const h = makeH()

      await controller.handlePost(makeRequest(payload), makeContext(), h)

      expect(h.view).toHaveBeenCalledWith(
        'map-select-parcel',
        expect.objectContaining({ errors: [{ text: errorText, href: '#land-parcels' }] })
      )
      expect(controller.setState).not.toHaveBeenCalled()
    })

    it('keeps the validation error when the parcel list also fails to load', async () => {
      fetchParcels.mockRejectedValueOnce(new Error('upstream detail'))
      const h = makeH()

      await makeController().handlePost(makeRequest({}), makeContext(), h)

      expect(h.view).toHaveBeenCalledWith(
        'map-select-parcel',
        expect.objectContaining({
          errors: [
            { text: 'Select a land parcel before you continue.', href: '#land-parcels' },
            { text: 'Unable to load your land parcels. Try again later.' }
          ]
        })
      )
    })
  })

  describe('handlePost — action eligibility', () => {
    const withActions = { enabledLandActions: ['CLIG3', 'CSAM3'] }
    const unavailableFor = (code) => ({ code, isAvailable: false, availability: { value: 2.5, unit: 'ha' } })
    const savedActionsFor = (parcelId) => ({
      landParcels: { [parcelId]: { actionsObj: { CLIG3: { description: 'x', value: 1 } } } }
    })

    it('rejects every selected parcel without calling the API when the dev mock is on', async () => {
      isNoActionsMockEnabled.mockReturnValue(true)
      const controller = makeController({}, withActions)
      const h = makeH()

      await controller.handlePost(makeRequest({ landParcels: 'SD7148-9160' }), makeContext(), h)

      expect(fetchActionsForParcel).not.toHaveBeenCalled()
      expectNoActionsError(h)
      expect(controller.setState).not.toHaveBeenCalled()
    })

    it('skips the check entirely for grants without enabledLandActions, dev mock or not', async () => {
      isNoActionsMockEnabled.mockReturnValue(true)
      const controller = makeController()
      const h = makeH()

      await controller.handlePost(makeRequest({ landParcels: 'SD7148-9160' }), makeContext(), h)

      expect(fetchActionsForParcel).not.toHaveBeenCalled()
      expect(controller.setState).toHaveBeenCalled()
    })

    it('re-renders with the no-eligible-actions error, and logs it, when the parcel has none', async () => {
      fetchActionsForParcel.mockResolvedValue({ actions: [] })
      const controller = makeController({}, withActions)
      const h = makeH()

      await controller.handlePost(makeRequest({ landParcels: 'SD7148-9160' }), makeContext(), h)

      expect(fetchActionsForParcel).toHaveBeenCalledWith(
        { sheetId: 'SD7148', parcelId: '9160', enabledLandActions: ['CLIG3', 'CSAM3'] },
        expect.anything()
      )
      expect(log).toHaveBeenCalledWith(
        LogCodes.LAND_GRANTS.NO_ACTIONS_FOUND,
        { sheetId: 'SD7148', parcelId: '9160' },
        expect.anything()
      )
      expectNoActionsError(h)
      expect(controller.setState).not.toHaveBeenCalled()
      expect(controller.proceed).not.toHaveBeenCalled()
    })

    it('escapes the parcel id echoed into the error HTML', async () => {
      fetchActionsForParcel.mockResolvedValue({ actions: [] })
      const controller = makeController({}, withActions)
      const h = makeH()

      await controller.handlePost(makeRequest({ landParcels: '<img src=x>-9160' }), makeContext(), h)

      expect(h.view).toHaveBeenCalledWith(
        'map-select-parcel',
        expect.objectContaining({
          errors: [expect.objectContaining({ html: expect.stringContaining('&lt;img src&#x3d;x&gt; 9160') })]
        })
      )
    })

    it('proceeds when the parcel has eligible actions', async () => {
      fetchActionsForParcel.mockResolvedValue({ actions: [{ code: 'CLIG3', isAvailable: true }] })
      const controller = makeController({}, withActions)
      const h = makeH()

      await controller.handlePost(makeRequest({ landParcels: 'SD7148-9160' }), makeContext(), h)

      expect(controller.setState).toHaveBeenCalled()
      expect(controller.proceed).toHaveBeenCalledWith(expect.anything(), h, '/next-path?parcelId=SD7148-9160')
    })

    it('fails open, logging the failure, when the actions fetch throws', async () => {
      fetchActionsForParcel.mockRejectedValue(new Error('Land Grants API unavailable'))
      const controller = makeController({}, withActions)
      const h = makeH()

      await controller.handlePost(makeRequest({ landParcels: 'SD7148-9160' }), makeContext(), h)

      expect(error).toHaveBeenCalledWith(
        LogCodes.LAND_GRANTS.FETCH_ACTIONS_ERROR,
        expect.objectContaining({
          sbi: '123456789',
          sheetId: 'SD7148',
          parcelId: '9160',
          errorMessage: 'Land Grants API unavailable'
        }),
        expect.anything()
      )
      expect(controller.setState).toHaveBeenCalled()
      expect(controller.proceed).toHaveBeenCalled()
    })

    it('errors when any one of several multi-selected parcels has no actions', async () => {
      fetchActionsForParcel
        .mockResolvedValueOnce({ actions: [{ code: 'CLIG3', isAvailable: true }] })
        .mockResolvedValueOnce({ actions: [] })
      const controller = makeController({ multiSelect: true }, withActions)
      const h = makeH()

      await controller.handlePost(makeRequest({ landParcels: ['SD7148-9160', 'SD7148-9161'] }), makeContext(), h)

      expectNoActionsError(h, ['SD7148 9161'], ['SD7148-9160', 'SD7148-9161'])
      expect(controller.setState).not.toHaveBeenCalled()
    })

    it.each([
      [true, ['SD7148-9160', 'SD7148-9161']],
      [false, ['SD7148-9160']]
    ])('checks parcel authorisation when available actions are optional (authorised: %s)', async (authorised, ids) => {
      fetchAuthorisedParcelIds.mockResolvedValue(ids)
      const controller = makeController({ multiSelect: true, requireAvailableActions: false }, withActions)
      const h = makeH()
      const selectedIds = ['SD7148-9160', 'SD7148-9161']
      const request = makeRequest({ landParcels: selectedIds })

      await controller.handlePost(request, makeContext(), h)

      expect(fetchAuthorisedParcelIds).toHaveBeenCalledWith(request)
      expect(fetchActionsForParcel).not.toHaveBeenCalled()
      if (authorised) {
        expect(controller.setState).toHaveBeenCalledWith(
          request,
          expect.objectContaining({ selectedParcelIds: selectedIds })
        )
        expect(controller.proceed).toHaveBeenCalledWith(request, h, '/next-path')
      } else {
        expect(controller.setState).not.toHaveBeenCalled()
        expect(controller.proceed).not.toHaveBeenCalled()
      }
    })

    it('still rejects a parcel with no actions when a different parcel fetch fails', async () => {
      fetchActionsForParcel
        .mockRejectedValueOnce(new Error('Land Grants API unavailable'))
        .mockResolvedValueOnce({ actions: [] })
      const controller = makeController({ multiSelect: true }, withActions)
      const h = makeH()

      await controller.handlePost(makeRequest({ landParcels: ['SD7148-9160', 'SD7148-9161'] }), makeContext(), h)

      // The failure is logged against its own parcel, not the whole selection,
      // and it does not blanket-pass the parcel that genuinely has no actions.
      expect(error).toHaveBeenCalledWith(
        LogCodes.LAND_GRANTS.FETCH_ACTIONS_ERROR,
        expect.objectContaining({ sheetId: 'SD7148', parcelId: '9160' }),
        expect.anything()
      )
      expect(log).toHaveBeenCalledWith(
        LogCodes.LAND_GRANTS.NO_ACTIONS_FOUND,
        { sheetId: 'SD7148', parcelId: '9161' },
        expect.anything()
      )
      expectNoActionsError(h, ['SD7148 9161'], ['SD7148-9160', 'SD7148-9161'])
      expect(controller.setState).not.toHaveBeenCalled()
    })

    it('fails open, without calling the API, when the user context is unavailable', async () => {
      getLandGrantsUserContext.mockImplementationOnce(() => {
        throw new Error('Missing SBI in Land Grants user context')
      })
      const controller = makeController({}, withActions)
      const h = makeH()

      await controller.handlePost(makeRequest({ landParcels: 'SD7148-9160' }), makeContext(), h)

      expect(error).toHaveBeenCalledWith(
        LogCodes.LAND_GRANTS.FETCH_ACTIONS_ERROR,
        expect.objectContaining({
          sbi: '123456789',
          sheetId: '',
          parcelId: '',
          errorMessage: 'Missing SBI in Land Grants user context'
        }),
        expect.anything()
      )
      expect(fetchActionsForParcel).not.toHaveBeenCalled()
      expect(controller.setState).toHaveBeenCalled()
    })

    it('rejects a parcel whose actions are all unavailable despite having positive area', async () => {
      fetchActionsForParcel.mockResolvedValue({
        actions: [unavailableFor('CLIG3'), unavailableFor('CSAM3')]
      })
      const controller = makeController({}, withActions)
      const h = makeH()

      await controller.handlePost(makeRequest({ landParcels: 'SD7148-9160' }), makeContext(), h)

      expect(log).toHaveBeenCalledWith(
        LogCodes.LAND_GRANTS.NO_ACTIONS_FOUND,
        { sheetId: 'SD7148', parcelId: '9160' },
        expect.anything()
      )
      expectNoActionsError(h)
      expect(controller.setState).not.toHaveBeenCalled()
    })

    it('proceeds when an action is available even with zero area', async () => {
      fetchActionsForParcel.mockResolvedValue({
        actions: [unavailableFor('CLIG3'), { code: 'CSAM3', isAvailable: true, availability: { value: 0, unit: 'ha' } }]
      })
      const controller = makeController({}, withActions)
      const h = makeH()

      await controller.handlePost(makeRequest({ landParcels: 'SD7148-9160' }), makeContext(), h)

      expect(controller.setState).toHaveBeenCalled()
      expect(controller.proceed).toHaveBeenCalled()
    })

    it('rejects a parcel with only unavailable actions even when it has saved actions', async () => {
      fetchActionsForParcel.mockResolvedValue({ actions: [unavailableFor('CLIG3')] })
      const controller = makeController({ multiSelect: true }, withActions)
      const h = makeH()

      await controller.handlePost(
        makeRequest({ landParcels: 'SD7148-9160' }),
        makeContext(savedActionsFor('SD7148-9160')),
        h
      )

      expectNoActionsError(h)
      expect(controller.setState).not.toHaveBeenCalled()
    })

    it('rejects an unavailable parcel with saved actions in single-parcel-submission mode', async () => {
      // handlePost wipes landParcels here, so those saved actions would not
      // survive to the select-actions render.
      fetchActionsForParcel.mockResolvedValue({ actions: [unavailableFor('CLIG3')] })
      const controller = makeController({}, { ...withActions, singleParcelSubmission: true })
      const h = makeH()

      await controller.handlePost(
        makeRequest({ landParcels: 'SD7148-9160' }),
        makeContext(savedActionsFor('SD7148-9160')),
        h
      )

      expectNoActionsError(h)
      expect(controller.setState).not.toHaveBeenCalled()
    })

    it('fetches each parcel once when the same parcel is submitted twice', async () => {
      fetchActionsForParcel.mockResolvedValue({ actions: [{ code: 'CLIG3', isAvailable: true }] })
      const controller = makeController({ multiSelect: true }, withActions)
      const h = makeH()

      await controller.handlePost(makeRequest({ landParcels: ['SD7148-9160', 'SD7148-9160'] }), makeContext(), h)

      expect(fetchActionsForParcel).toHaveBeenCalledTimes(1)
      expect(controller.setState).toHaveBeenCalled()
    })
  })

  describe('handlePost — single-select success', () => {
    it('saves the parcel to state and appends ?parcelId to the redirect', async () => {
      const controller = makeController()
      const h = makeH()

      await controller.handlePost(makeRequest({ landParcels: 'SD7148-9160' }), makeContext(), h)

      expect(controller.setState).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          selectedParcelId: 'SD7148-9160',
          selectedParcelIds: ['SD7148-9160'],
          selectedParcelsDisplay: 'SD7148-9160'
        })
      )
      expect(controller.proceed).toHaveBeenCalledWith(expect.anything(), h, '/next-path?parcelId=SD7148-9160')
    })

    it('URL-encodes the parcel ID in the redirect', async () => {
      const controller = makeController()
      const h = makeH()

      await controller.handlePost(makeRequest({ landParcels: 'SD 71/48' }), makeContext(), h)

      expect(controller.proceed).toHaveBeenCalledWith(expect.anything(), h, '/next-path?parcelId=SD%2071%2F48')
    })

    it('carries the confirmation-page origin to select-actions', async () => {
      const controller = makeController()
      const h = makeH()
      const request = makeRequest({ landParcels: 'SD7148-9160' })
      request.query = { origin: 'confirm-land-and-actions' }

      await controller.handlePost(request, makeContext(), h)

      expect(controller.proceed).toHaveBeenCalledWith(
        expect.anything(),
        h,
        '/next-path?parcelId=SD7148-9160&origin=confirm-land-and-actions'
      )
    })

    it('handles array payload with one item', async () => {
      const controller = makeController()
      const h = makeH()

      await controller.handlePost(makeRequest({ landParcels: ['SD7148-9160'] }), makeContext(), h)

      expect(controller.setState).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ selectedParcelId: 'SD7148-9160' })
      )
    })
  })

  describe('handlePost — single-parcel-submission', () => {
    const existingParcels = { landParcels: { 'SD0000-0001': { size: {}, actionsObj: {} } } }

    it('clears existing landParcels object when a parcel is selected', async () => {
      const controller = makeController({}, { singleParcelSubmission: true })
      const h = makeH()

      await controller.handlePost(makeRequest({ landParcels: 'SD7148-9160' }), makeContext(existingParcels), h)

      expect(controller.setState).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ selectedParcelId: 'SD7148-9160', landParcels: {} })
      )
    })

    it('does not clear landParcels when singleParcelSubmission is not set', async () => {
      const controller = makeController()
      const h = makeH()

      await controller.handlePost(makeRequest({ landParcels: 'SD7148-9160' }), makeContext(existingParcels), h)

      expect(controller.setState).toHaveBeenCalledWith(expect.anything(), expect.objectContaining(existingParcels))
    })
  })

  describe('handlePost — multi-select success', () => {
    it('saves every parcel, omits selectedParcelId, and does not append ?parcelId', async () => {
      const controller = makeController({ multiSelect: true })
      const h = makeH()

      await controller.handlePost(makeRequest({ landParcels: ['SD7148-9160', 'SD7148-9161'] }), makeContext(), h)

      expect(controller.setState).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          selectedParcelIds: ['SD7148-9160', 'SD7148-9161'],
          multiSelectParcelIdsByPage: { [PAGE_PATH]: ['SD7148-9160', 'SD7148-9161'] },
          selectedParcelsDisplay: 'SD7148-9160, SD7148-9161'
        })
      )
      expect(controller.setState).toHaveBeenCalledWith(
        expect.anything(),
        expect.not.objectContaining({ selectedParcelId: expect.anything() })
      )
      expect(controller.proceed).toHaveBeenCalledWith(expect.anything(), h, '/next-path')
    })

    it('filters non-string values from array payload', async () => {
      const controller = makeController({ multiSelect: true })
      const h = makeH()

      await controller.handlePost(
        makeRequest({ landParcels: ['SD7148-9160', 123, null, 'SD7148-9161'] }),
        makeContext(),
        h
      )

      expect(controller.setState).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ selectedParcelIds: ['SD7148-9160', 'SD7148-9161'] })
      )
    })
  })

  it('keeps available selections and rejects an unavailable parcel before saving', async () => {
    const controller = makeController({ multiSelect: true })
    const h = makeH()

    const request = makeRequest({ landParcels: ['SD7148-9160', 'SD7148-9999'] })
    await controller.handlePost(request, makeContext(), h)

    expect(log).toHaveBeenCalledWith(
      LogCodes.LAND_GRANTS.UNAUTHORISED_PARCEL,
      { sbi: '123456789', selectedLandParcel: 'SD7148-9999', landParcelsForSbi: ['SD7148-9160', 'SD7148-9161'] },
      request
    )

    expect(controller.setState).not.toHaveBeenCalled()
    expect(h.view).toHaveBeenCalledWith(
      'map-select-parcel',
      expect.objectContaining({
        selectedParcelIds: ['SD7148-9160'],
        errors: [{ text: 'Select land parcels available to your business.', href: '#land-parcels' }]
      })
    )
  })

  it('logs a failed authorisation lookup and keeps the selection without saving it', async () => {
    fetchAuthorisedParcelIds.mockResolvedValue(null)
    const controller = makeController({ multiSelect: true })
    const selectedParcelIds = ['SD7148-9160', 'SD7148-9161']
    const request = { ...makeRequest({ landParcels: selectedParcelIds }), method: 'post' }
    const h = makeH()

    await controller.handlePost(request, makeContext(), h)

    expect(log).toHaveBeenCalledWith(
      LogCodes.LAND_GRANTS.PARCEL_AUTH_CHECK_FAILED,
      { sbi: '123456789', method: 'post', path: PAGE_PATH, requestedParcelIds: selectedParcelIds },
      request
    )
    expect(controller.setState).not.toHaveBeenCalled()
    expect(h.view).toHaveBeenCalledWith(
      'map-select-parcel',
      expect.objectContaining({
        selectedParcelIds,
        errors: [{ text: 'Unable to check your selected land parcels. Try again later.', href: '#land-parcels' }]
      })
    )
  })

  // These wrappers override base-class stubs that return a canned view/redirect,
  // so without this coverage the overrides could be deleted and every other test
  // here would still pass.
  describe('route handler wrappers', () => {
    it('makeGetRouteHandler delegates to handleGet', async () => {
      const controller = makeController()
      controller.handleGet = vi.fn().mockResolvedValue('get-response')
      const handler = controller.makeGetRouteHandler()

      const result = await handler('req', 'ctx', 'h')

      expect(controller.handleGet).toHaveBeenCalledWith('req', 'ctx', 'h')
      expect(result).toBe('get-response')
    })

    it('makePostRouteHandler delegates to handlePost', async () => {
      const controller = makeController()
      controller.handlePost = vi.fn().mockResolvedValue('post-response')
      const handler = controller.makePostRouteHandler()

      const result = await handler('req', 'ctx', 'h')

      expect(controller.handlePost).toHaveBeenCalledWith('req', 'ctx', 'h')
      expect(result).toBe('post-response')
    })
  })
})
