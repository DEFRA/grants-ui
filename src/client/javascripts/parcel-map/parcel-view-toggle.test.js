// @vitest-environment jsdom
// @ts-nocheck
import { initParcelSelectPage } from './parcel-select-page.js'
import { PARCEL_VIEW_STORAGE_KEY, PARCEL_SELECTION_STORAGE_KEY } from './parcel-view-toggle.js'
import {
  EVENT_READY,
  EVENT_ERROR,
  EVENT_SELECTION,
  ERROR_REASON_UNAVAILABLE,
  ERROR_REASON_NO_PARCELS,
  PARCEL_DETAILS_DEBOUNCE_MS,
  PARCEL_DETAILS_LOADING_DELAY_MS,
  PARCEL_DETAILS_LOADING_MIN_DURATION_MS
} from './config.js'
import { createPageRenderer } from '~/src/server/common/test-helpers/component-helpers.js'

const PARCEL_A = 'SO3757-3184'
const PARCEL_B = 'SO3757-3185'
const renderPage = createPageRenderer(
  import.meta.url,
  'map-select-parcel.html',
  {
    pageTitle: 'Select a land parcel',
    formAction: '/select-land-parcel',
    enabledLandActions: ['CLIG3'],
    parcels: [PARCEL_A, PARCEL_B].map((id) => ({
      id,
      reference: id.replace('-', ' '),
      area: '12.3456 ha',
      areaHa: 12.3456
    })),
    totalArea: '24.6912',
    parcelAreas: JSON.stringify([
      [PARCEL_A, 12.3456],
      [PARCEL_B, 12.3456]
    ])
  },
  ['src/server/common/map/views']
)

function setup(overrides = {}, { lastEvent, beforeInit } = {}) {
  // Replacing the document simulates navigation, which discards its timers.
  vi.clearAllTimers()
  const $ = renderPage(overrides)
  document.title = $('title').text()
  document.body.innerHTML = $('body').html()
  const details = document.getElementById('selected-parcel-details')
  if (details) {
    details.scrollIntoView = vi.fn()
  }
  const map = document.getElementById('parcel-map')
  let ready = false
  let mapIds = []
  const emit = (ids) =>
    map.dispatchEvent(
      new CustomEvent(EVENT_SELECTION, {
        detail: { selectedParcels: ids.map((id) => ({ id })) }
      })
    )
  map.selectParcels = vi.fn((ids) => {
    if (ready) {
      mapIds = ids
      emit(ids)
    }
  })
  map.clearSelection = vi.fn(() => {
    if (ready) {
      mapIds = []
      emit([])
    }
  })
  map.resize = vi.fn()
  map.highlightSelection = vi.fn()
  map.focusParcel = vi.fn()
  map.focusParcels = vi.fn()
  map.zoomOutToParcelArea = vi.fn()
  map.highlightInspection = vi.fn()
  if (lastEvent) {
    map.getLastEvent = (type) => (lastEvent.type === type ? lastEvent : null)
  }
  beforeInit?.()
  initParcelSelectPage(map)
  return {
    map,
    ready: (metaIndex = { [PARCEL_A]: { areaHa: 12.3456 } }) => {
      ready = true
      map.dispatchEvent(
        new CustomEvent(EVENT_READY, {
          detail: { parcelIds: [PARCEL_A, PARCEL_B], metaIndex }
        })
      )
    },
    selectOnMap: (ids) => {
      mapIds = ids
      emit(ids)
    },
    mapIds: () => mapIds
  }
}

function setupList(overrides = {}) {
  window.localStorage.setItem(PARCEL_VIEW_STORAGE_KEY, 'list')
  return setup(overrides)
}

// JSDOM cannot navigate. Allow the production handler to run, capture whether
// it permits a real navigation, then simulate the destination's fresh document.
const clickToggle = () => {
  const link = document.getElementById('parcel-view-toggle')
  let navigates = false
  link.addEventListener(
    'click',
    (event) => {
      navigates = !event.defaultPrevented
      event.preventDefault()
    },
    { once: true }
  )
  link.click()
  return navigates
}
const toggle = (overrides) => (clickToggle() ? setup(overrides) : undefined)
const list = () => document.getElementById('land-parcels')
const radio = (id) => list().querySelector(`input[value="${id}"]`)
const submittedIds = () => new FormData(document.getElementById('parcel-select-form')).getAll('landParcels')
const flush = () => vi.advanceTimersByTimeAsync(PARCEL_DETAILS_DEBOUNCE_MS)
const noticeResponse = (items = ['site of special scientific interest (SSSI) consent'], actionCount = 2) => ({
  ok: true,
  json: async () => ({ intro: items.length ? 'Some actions require:' : '', items, actionCount })
})

describe('parcel map and list views', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    window.history.replaceState(null, '', '/')
    window.localStorage.clear()
    window.sessionStorage.clear()
    global.fetch = vi.fn().mockResolvedValue(noticeResponse())
  })
  afterEach(() => {
    window.history.replaceState(null, '', '/')
    vi.clearAllTimers()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('defaults to the map and uses a real GET navigation to the standard-width list', () => {
    setup()
    const link = document.getElementById('parcel-view-toggle')
    expect(list().hidden).toBe(true)
    expect(document.body.classList.contains('map-select-parcel--map')).toBe(true)
    expect(document.getElementById('parcel-view-toggle-text').textContent).toBe('Show as a list')
    expect(link.dataset.targetView).toBe('list')
    expect(link.href).toBe(new URL(window.location.pathname + window.location.search, window.location.origin).href)
    link.focus()
    expect(clickToggle()).toBe(true)
    // Nothing is switched or initialised in the old document before navigation.
    expect(list().hidden).toBe(true)
    expect(window.localStorage.getItem(PARCEL_VIEW_STORAGE_KEY)).toBe('list')
    setup()
    expect(list().hidden).toBe(false)
    expect(document.body.classList.contains('map-select-parcel--map')).toBe(false)
    expect(document.getElementById('parcel-map-view').hidden).toBe(true)
    expect(document.getElementById('parcel-view-toggle-text').textContent).toBe('Show as a map')
    expect(document.getElementById('parcel-view-toggle').dataset.targetView).toBe('map')
    expect(document.activeElement).not.toBe(link)
    expect(window.localStorage.getItem(PARCEL_VIEW_STORAGE_KEY)).toBe('list')
  })

  it.each(['map', 'list'])('mentions both options in the hint when JavaScript enhances the %s view', (view) => {
    window.localStorage.setItem(PARCEL_VIEW_STORAGE_KEY, view)
    setup()
    expect(document.getElementById('parcel-selection-map-hint').hidden).toBe(false)
    expect(document.getElementById('parcel-selection-hint').textContent.replace(/\s+/g, ' ').trim()).toBe(
      'Select a parcel from the map or the list of your parcels.'
    )
  })

  it('restores the preference on future visits and saves switching back to the map', () => {
    setup()
    toggle()
    setup()
    expect(list().hidden).toBe(false)
    toggle()
    expect(window.localStorage.getItem(PARCEL_VIEW_STORAGE_KEY)).toBe('map')
    setup()
    expect(list().hidden).toBe(true)
  })

  it('saves the map preference and selection before navigation without activating the old map', () => {
    const page = setupList()
    radio(PARCEL_A).click()
    expect(clickToggle()).toBe(true)
    expect(window.localStorage.getItem(PARCEL_VIEW_STORAGE_KEY)).toBe('map')
    expect(JSON.parse(window.sessionStorage.getItem(PARCEL_SELECTION_STORAGE_KEY)).ids).toEqual([PARCEL_A])
    expect(page.map.resize).not.toHaveBeenCalled()
    expect(page.map.hasAttribute('defer-loading')).toBe(true)
  })

  it('consumes the temporary selection once without leaving it selected on unrelated later visits', () => {
    setup()
    toggle()
    radio(PARCEL_B).click()
    toggle()
    expect(submittedIds()).toEqual([PARCEL_B])
    expect(window.sessionStorage.getItem(PARCEL_SELECTION_STORAGE_KEY)).toBeNull()
    setup()
    expect(submittedIds()).toEqual([])
  })

  it('uses the current journey URL, retains its query and drops any fragment for the document navigation', () => {
    const path = '/another-grant/select-parcel?origin=confirm-land-and-actions'
    window.history.replaceState(null, '', `${path}#land-parcels`)
    setup()
    const link = document.getElementById('parcel-view-toggle')
    expect(link.href).toBe(new URL(path, window.location.origin).href)
    expect(link.hash).toBe('')
    expect(clickToggle()).toBe(true)
    expect(JSON.parse(window.sessionStorage.getItem(PARCEL_SELECTION_STORAGE_KEY)).path).toBe(path)
  })

  it.each([
    '//external.example/select-parcel?origin=confirm-land-and-actions',
    '/javascript:alert(1)?next=javascript:alert(1)',
    '/select-parcel?next=%22%3E%3Cscript%3Ealert(1)%3C/script%3E'
  ])('keeps the toggle on the current origin and path for %s', (path) => {
    window.history.replaceState(null, '', window.location.origin + path + '#land-parcels')
    setup()
    const link = document.getElementById('parcel-view-toggle')
    expect(link.origin).toBe(window.location.origin)
    expect(link.protocol).toBe(window.location.protocol)
    expect(link.pathname).toBe(window.location.pathname)
    expect(link.search).toBe(window.location.search)
    expect(link.hash).toBe('')
  })

  it.each([
    ['malformed JSON', 'invalid'],
    ['a different journey', JSON.stringify({ path: '/other-grant/select-parcel', ids: [PARCEL_B] })],
    ['invalid selection data', JSON.stringify({ path: '/', ids: PARCEL_B })],
    ['null data', 'null']
  ])('ignores %s without replacing a server-rendered selection', (_, saved) => {
    window.sessionStorage.setItem(PARCEL_SELECTION_STORAGE_KEY, saved)
    setup({ selectedParcelIds: [PARCEL_A] })
    expect(submittedIds()).toEqual([PARCEL_A])
    expect(window.sessionStorage.getItem(PARCEL_SELECTION_STORAGE_KEY)).toBeNull()
  })

  it('restores only available parcels, ignoring unknown or invalid stored IDs', () => {
    window.sessionStorage.setItem(
      PARCEL_SELECTION_STORAGE_KEY,
      JSON.stringify({ path: '/', ids: ['UNKNOWN-0000', null, 123, PARCEL_B] })
    )
    setup()
    expect(submittedIds()).toEqual([PARCEL_B])
  })

  it('carries an empty selection rather than restoring a previous server selection', () => {
    window.sessionStorage.setItem(PARCEL_SELECTION_STORAGE_KEY, JSON.stringify({ path: '/', ids: [] }))
    setup({ selectedParcelIds: [PARCEL_A] })
    expect(submittedIds()).toEqual([])
    expect(radio(PARCEL_A).checked).toBe(false)
  })

  it('restores map preference and selection when returning from the task list', () => {
    setupList()
    radio(PARCEL_A).click()
    toggle()
    document.body.innerHTML = '<h1>Task list</h1>'
    const page = setup({ selectedParcelIds: [PARCEL_A] })
    expect(list().hidden).toBe(true)
    expect(document.getElementById('parcel-map-view').hidden).toBe(false)
    expect(window.localStorage.getItem(PARCEL_VIEW_STORAGE_KEY)).toBe('map')
    page.ready()
    expect(page.mapIds()).toEqual([PARCEL_A])
  })

  it('retains the selection in both directions and submits exactly one value', () => {
    let page = setup()
    page.ready()
    page.selectOnMap([PARCEL_A])
    expect(submittedIds()).toEqual([PARCEL_A])
    toggle()
    expect(radio(PARCEL_A).checked).toBe(true)
    expect(submittedIds()).toEqual([PARCEL_A])
    radio(PARCEL_B).click()
    expect(submittedIds()).toEqual([PARCEL_B])
    page = toggle()
    page.ready()
    expect(page.mapIds()).toEqual([PARCEL_B])
    expect(submittedIds()).toEqual([PARCEL_B])
    toggle()
    expect(radio(PARCEL_B).checked).toBe(true)
  })

  it('keeps a selection made in the list before the map is ready', () => {
    setupList({ selectedParcelIds: [PARCEL_A] })
    radio(PARCEL_B).click()
    const page = toggle()
    page.ready()
    expect(page.mapIds()).toEqual([PARCEL_B])
    expect(submittedIds()).toEqual([PARCEL_B])
  })

  it('ignores late map selection events while the user is in the list', () => {
    const page = setupList()
    radio(PARCEL_B).click()
    page.selectOnMap([PARCEL_A])
    expect(submittedIds()).toEqual([PARCEL_B])
    const returnedPage = toggle()
    returnedPage.ready()
    expect(returnedPage.mapIds()).toEqual([PARCEL_B])
  })

  it('shows only selected parcel details and announces the information without moving focus', async () => {
    setupList()
    expect([...list().querySelectorAll('[data-parcel-details]')].every((panel) => panel.hidden)).toBe(true)
    radio(PARCEL_A).focus()
    radio(PARCEL_A).click()
    await flush()
    expect(list().querySelector(`[data-parcel-details="${PARCEL_A}"]`).hidden).toBe(false)
    expect(list().querySelector(`[data-parcel-details="${PARCEL_B}"]`).hidden).toBe(true)
    expect(document.activeElement).toBe(radio(PARCEL_A))
    expect(document.getElementById('parcel-list-status').textContent).toContain('SSSI')
  })

  it('does not fetch extra details on entry or while switching views without a selection', () => {
    const page = setup()
    page.ready()
    toggle()
    toggle()
    expect(global.fetch).not.toHaveBeenCalled()
  })

  it('keeps the map deferred when the saved preference is the list', () => {
    const page = setupList()
    expect(page.map.hasAttribute('defer-loading')).toBe(true)
    expect(global.fetch).not.toHaveBeenCalled()
    const returnedPage = toggle()
    expect(page.map.hasAttribute('defer-loading')).toBe(true)
    expect(returnedPage.map.hasAttribute('defer-loading')).toBe(false)
  })

  it('keeps bulk counts for the map but fetches a radio selection independently', async () => {
    global.fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ intro: '', items: [] }) })
    const page = setup()
    page.ready({ [PARCEL_A]: { actionCount: 7 }, [PARCEL_B]: { actionCount: 9 } })
    page.selectOnMap([PARCEL_A])
    await flush()
    expect(global.fetch.mock.calls[0][0]).toBe(`/api/land-grants/actions/${PARCEL_A}/consents`)
    expect(document.getElementById('selected-parcel-actions').textContent).toBe('7')

    toggle()
    await flush()
    radio(PARCEL_B).click()
    await flush()
    expect(global.fetch.mock.calls.at(-1)[0]).toBe(
      `/api/land-grants/actions/${PARCEL_B}/consents?enabledLandActions=CLIG3`
    )
    const panel = list().querySelector(`[data-parcel-details="${PARCEL_B}"]`)
    expect(panel.querySelector('[data-parcel-action-count]').textContent).toBe('2')

    const returnedPage = toggle()
    returnedPage.ready({ [PARCEL_A]: { actionCount: 7 }, [PARCEL_B]: { actionCount: 9 } })
    await flush()
    expect(document.getElementById('selected-parcel-actions').textContent).toBe('9')
    expect(global.fetch).toHaveBeenCalledTimes(4)
  })

  it('fetches only the selected parcel on each reloaded view', async () => {
    setupList()
    radio(PARCEL_A).click()
    await flush()
    expect(global.fetch).toHaveBeenCalledExactlyOnceWith(
      `/api/land-grants/actions/${PARCEL_A}/consents?enabledLandActions=CLIG3`,
      expect.objectContaining({ method: 'POST' })
    )
    const panel = list().querySelector(`[data-parcel-details="${PARCEL_A}"]`)
    expect(panel.querySelector('[data-parcel-action-count]').textContent).toBe('2')
    expect(panel.querySelector('[data-parcel-requirements-row]').hidden).toBe(false)
    toggle()
    await flush()
    toggle()
    await flush()
    expect(global.fetch).toHaveBeenCalledTimes(3)
    expect(global.fetch.mock.calls.every(([url]) => url.includes(PARCEL_A))).toBe(true)
  })

  it('debounces the request while timing loading feedback from the selection', async () => {
    let resolveRequest
    global.fetch.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRequest = resolve
        })
    )
    setupList()
    radio(PARCEL_A).click()
    const panel = list().querySelector(`[data-parcel-details="${PARCEL_A}"]`)
    const status = panel.querySelector('[data-parcel-details-status]')
    expect(global.fetch).not.toHaveBeenCalled()
    expect(status.hidden).toBe(true)
    await vi.advanceTimersByTimeAsync(PARCEL_DETAILS_LOADING_DELAY_MS)
    expect(global.fetch).toHaveBeenCalledTimes(1)
    expect(status.hidden).toBe(false)
    resolveRequest(noticeResponse())
    await vi.advanceTimersByTimeAsync(PARCEL_DETAILS_LOADING_MIN_DURATION_MS - 1)
    expect(status.hidden).toBe(false)
    expect(panel.querySelector('[data-parcel-actions-row]').hidden).toBe(true)
    await vi.advanceTimersByTimeAsync(1)
    expect(status.hidden).toBe(true)
    expect(panel.querySelector('[data-parcel-action-count]').textContent).toBe('2')
  })

  it('restores the map selection in the list and never loads unselected parcels', async () => {
    const page = setup()
    page.ready()
    page.selectOnMap([PARCEL_A])
    await flush()
    toggle()
    await flush()
    const panel = list().querySelector(`[data-parcel-details="${PARCEL_A}"]`)
    expect(panel.querySelector('[data-parcel-action-count]').textContent).toBe('2')
    expect(global.fetch).toHaveBeenCalledTimes(2)
    expect(global.fetch.mock.calls[0][0]).toContain(PARCEL_A)
  })

  it('fetches only the settled parcel after rapid selection changes', async () => {
    setupList()
    for (const id of [PARCEL_A, PARCEL_B, PARCEL_A]) {
      radio(id).click()
      expect(submittedIds()).toEqual([id])
      expect(document.getElementById('map-select-continue').disabled).toBe(false)
      vi.advanceTimersByTime(PARCEL_DETAILS_DEBOUNCE_MS - 1)
      expect(global.fetch).not.toHaveBeenCalled()
    }
    await vi.advanceTimersByTimeAsync(1)
    expect(global.fetch).toHaveBeenCalledExactlyOnceWith(
      `/api/land-grants/actions/${PARCEL_A}/consents?enabledLandActions=CLIG3`,
      expect.objectContaining({ method: 'POST' })
    )
    expect(document.getElementById('parcel-list-status').textContent).toContain('SSSI')
  })

  it('never announces a superseded lookup that still responds', async () => {
    let resolveFirst
    global.fetch.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFirst = resolve
        })
    )
    setupList()
    radio(PARCEL_A).click()
    await flush()
    radio(PARCEL_B).click()
    await flush()
    resolveFirst(noticeResponse(['SSSI'], 0))
    await flush()
    expect(global.fetch).toHaveBeenCalledTimes(2)
    expect(global.fetch.mock.calls[1][0]).toContain(PARCEL_B)
    expect(document.getElementById('parcel-list-status').textContent).not.toContain('no actions available')
  })

  it.each([
    [0, 'There are no actions available for this land parcel. Select another land parcel to continue.'],
    [1, '1 available action.'],
    [3, '3 available actions.']
  ])('announces %i actions with the same wording as the page', async (actionCount, expected) => {
    global.fetch.mockResolvedValue(noticeResponse([], actionCount))
    setupList()
    radio(PARCEL_A).click()
    await flush()
    expect(document.getElementById('parcel-list-status').textContent).toBe(expected)
  })

  it('keeps Continue available when details fail and retries when the parcel is selected again', async () => {
    global.fetch.mockResolvedValueOnce({ ok: false })
    setupList()
    radio(PARCEL_A).click()
    await flush()
    expect(document.getElementById('map-select-continue').disabled).toBe(false)
    expect(list().querySelector('[data-parcel-details-status]').textContent).toContain('Continue to check them')
    radio(PARCEL_B).click()
    await flush()
    radio(PARCEL_A).click()
    await flush()
    expect(global.fetch).toHaveBeenCalledTimes(3)
    expect(list().querySelector('[data-parcel-action-count]').textContent).toBe('2')
  })

  it('preserves a rejected selection and targets validation links at the active view', () => {
    setup({ selectedParcelIds: [PARCEL_B], errors: [{ text: 'Select another parcel', href: '#land-parcels' }] })
    expect(document.querySelector('.govuk-error-summary a').getAttribute('href')).toBe('#parcel-map')
    toggle()
    expect(radio(PARCEL_B).checked).toBe(true)
    // The toggle GET clears the previous POST validation error.
    expect(document.querySelector('.govuk-error-summary')).toBeNull()
    expect(submittedIds()).toEqual([PARCEL_B])
  })

  it.each([false, true])(
    're-enables Continue after a failed server lookup when the map loads parcels with multiSelect=%s',
    async (multiSelect) => {
      const page = setup({
        multiSelect,
        parcels: [],
        errors: [{ text: 'Unable to load your land parcels. Try again later.' }]
      })
      const button = document.getElementById('map-select-continue')
      expect(button.disabled).toBe(true)
      expect(button.getAttribute('aria-disabled')).toBe('true')

      page.ready()

      expect(button.disabled).toBe(false)
      expect(button.getAttribute('aria-disabled')).toBe('false')
      const selectedIds = multiSelect ? [PARCEL_A, PARCEL_B] : [PARCEL_A]
      for (const id of selectedIds) {
        page.selectOnMap([id])
        if (multiSelect) {
          document.getElementById('parcel-map-choice-action').click()
        }
      }
      await flush()
      const submit = vi.fn((event) => event.preventDefault())
      document.getElementById('parcel-select-form').addEventListener('submit', submit)
      button.click()

      expect(submit).toHaveBeenCalledOnce()
      expect(submittedIds()).toEqual(selectedIds)
    }
  )

  it('re-enables Continue when the map loaded parcels before the page listener attached', () => {
    setup(
      { parcels: [] },
      {
        lastEvent: new CustomEvent(EVENT_READY, {
          detail: { parcelIds: [PARCEL_A], metaIndex: { [PARCEL_A]: { areaHa: 12.3456 } } }
        })
      }
    )

    const button = document.getElementById('map-select-continue')
    expect(button.disabled).toBe(false)
    expect(button.getAttribute('aria-disabled')).toBe('false')
  })

  it.each([
    ['an unavailable map', EVENT_ERROR, { reason: ERROR_REASON_UNAVAILABLE }],
    ['no parcels', EVENT_ERROR, { reason: ERROR_REASON_NO_PARCELS }],
    ['an empty parcel result', EVENT_READY, { parcelIds: [] }],
    ['a missing parcel result', EVENT_READY, {}]
  ])('keeps Continue disabled after a failed server lookup with %s', (_label, type, detail) => {
    const page = setup({ parcels: [] })

    page.map.dispatchEvent(new CustomEvent(type, { detail }))

    const button = document.getElementById('map-select-continue')
    expect(button.disabled).toBe(true)
    expect(button.getAttribute('aria-disabled')).toBe('true')
  })

  it('falls back to the list when the map fails, leaving Continue usable and the preference intact', () => {
    const page = setup()
    page.map.dispatchEvent(new CustomEvent(EVENT_ERROR, { detail: { reason: ERROR_REASON_UNAVAILABLE } }))
    expect(list().hidden).toBe(false)
    expect(document.getElementById('map-select-continue').disabled).toBe(false)
    radio(PARCEL_A).click()
    expect(submittedIds()).toEqual([PARCEL_A])
    expect(window.localStorage.getItem(PARCEL_VIEW_STORAGE_KEY)).toBeNull()
  })

  it('falls back to the list when the map failed before this script attached its listener', () => {
    setup({}, { lastEvent: new CustomEvent(EVENT_ERROR, { detail: { reason: ERROR_REASON_UNAVAILABLE } }) })
    expect(list().hidden).toBe(false)
    expect(document.getElementById('parcel-map-view').hidden).toBe(true)
  })

  it('allows toggling if storage reads and writes are blocked', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    setup()
    expect(list().hidden).toBe(true)
    toggle()
    expect(list().hidden).toBe(false)
    toggle()
    expect(list().hidden).toBe(true)
  })

  it('falls back in-page without losing a selection if only session storage is blocked', () => {
    setupList()
    radio(PARCEL_B).click()
    const setItem = Storage.prototype.setItem
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (key, value) {
      if (this === window.sessionStorage) {
        throw new Error('blocked')
      }
      return setItem.call(this, key, value)
    })
    expect(clickToggle()).toBe(false)
    expect(list().hidden).toBe(true)
    expect(submittedIds()).toEqual([PARCEL_B])
    expect(window.localStorage.getItem(PARCEL_VIEW_STORAGE_KEY)).toBe('map')
  })

  it('pages without submitting the form, keeps the selected radio and updates the URL and title', () => {
    window.history.replaceState(null, '', '/select-land-parcel?origin=confirm-land-and-actions')
    setup({
      showParcelList: true,
      parcelRange: { first: 1, last: 2, total: 2 },
      parcelPagination: { pageSize: 1 }
    })
    const form = document.getElementById('parcel-select-form')
    const submit = vi.fn((event) => event.preventDefault())
    form.addEventListener('submit', submit)
    radio(PARCEL_A).click()
    document.querySelector('.govuk-pagination__next a').click()

    expect(submit).not.toHaveBeenCalled()
    expect(window.location.search).toBe('?origin=confirm-land-and-actions&parcelPage=2')
    expect(new URL(form.action).search).toBe(window.location.search)
    expect(document.activeElement.textContent).toBe('Showing 2 to 2 of 2 parcels')
    expect(radio(PARCEL_A).closest('.parcel-list-item').hidden).toBe(true)
    expect(submittedIds()).toEqual([PARCEL_A])
    expect(document.title).toContain('(page 2 of 2)')
    expect(document.querySelector('#hidden-parcel-selection').textContent).toContain('SO3757 3184')

    const historyLength = window.history.length
    clickToggle()
    expect(document.title).not.toContain('(page 2 of 2)')
    expect(window.location.search).toBe('?origin=confirm-land-and-actions')
    clickToggle()
    expect(window.location.search).toBe('?origin=confirm-land-and-actions&parcelPage=2')
    expect(window.history.length).toBe(historyLength)
    expect(list().querySelector('#parcel-range').textContent).toBe('Showing 2 to 2 of 2 parcels')
    document.querySelector('.govuk-pagination__prev a').click()
    expect(radio(PARCEL_A).checked).toBe(true)
    expect(radio(PARCEL_A).closest('.parcel-list-item').hidden).toBe(false)
  })

  it('keeps the last list page when browser Back changes the URL while the map is open', () => {
    window.history.replaceState(null, '', '/select-land-parcel?origin=confirm-land-and-actions')
    setup({
      showParcelList: true,
      parcelRange: { first: 1, last: 2, total: 2 },
      parcelPagination: { pageSize: 1 }
    })
    document.querySelector('.govuk-pagination__next a').click()
    radio(PARCEL_B).click()
    clickToggle()

    window.history.replaceState(null, '', '/select-land-parcel?origin=confirm-land-and-actions&parcelPage=1')
    window.dispatchEvent(new window.PopStateEvent('popstate'))

    expect(list().hidden).toBe(true)
    expect(window.location.search).toBe('?origin=confirm-land-and-actions')
    clickToggle()
    expect(window.location.search).toBe('?origin=confirm-land-and-actions&parcelPage=2')
    expect(radio(PARCEL_B).closest('.parcel-list-item').hidden).toBe(false)
    expect(submittedIds()).toEqual([PARCEL_B])
  })

  it('restores the selection when loading a paginated URL in the same tab and clears it on submit', () => {
    const options = {
      showParcelList: true,
      parcelRange: { first: 1, last: 2, total: 2 },
      parcelPagination: { pageSize: 1 }
    }
    window.history.replaceState(null, '', '/?parcelPage=2')
    setup(options)
    radio(PARCEL_B).click()

    setup(options)
    expect(radio(PARCEL_B).checked).toBe(true)

    const form = document.getElementById('parcel-select-form')
    form.addEventListener('submit', (event) => event.preventDefault())
    form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }))

    setup(options)
    expect(submittedIds()).toEqual([])
  })

  it('restores a newer choice over the parcel seeded by the Change link', () => {
    const changeUrl = `/select-land-parcel?parcelId=${PARCEL_A}`
    const initialPage = { selectedParcelIds: [PARCEL_A], showParcelList: true }
    window.history.replaceState(null, '', changeUrl)
    setup(initialPage)
    expect(radio(PARCEL_A).checked).toBe(true)
    radio(PARCEL_B).click()

    const parcelId = new URLSearchParams(window.location.search).get('parcelId')
    expect(parcelId).toBe(PARCEL_B)
    setup({ ...initialPage, selectedParcelIds: [parcelId] })
    expect(radio(PARCEL_B).checked).toBe(true)
    expect(submittedIds()).toEqual([PARCEL_B])

    window.history.pushState(null, '', changeUrl)
    setup(initialPage)
    expect(radio(PARCEL_A).checked).toBe(true)
  })

  it('updates the pagination links and form action when changing a preselected parcel', () => {
    const changeUrl = `/select-land-parcel?parcelId=${PARCEL_A}&origin=confirm-land-and-actions`
    window.history.replaceState(null, '', changeUrl)
    setupList({
      formAction: changeUrl,
      selectedParcelIds: [PARCEL_A],
      parcelRange: { first: 1, last: 2, total: 2 },
      parcelPagination: { pageSize: 1 }
    })

    document.querySelector('.govuk-pagination__next a').click()
    radio(PARCEL_B).click()

    const previous = document.querySelector('.govuk-pagination__prev a')
    const previousUrl = new URL(previous.href)
    expect(previousUrl.searchParams.get('parcelId')).toBe(PARCEL_B)
    expect(previousUrl.searchParams.get('parcelPage')).toBe('1')
    const action = new URL(document.getElementById('parcel-select-form').action)
    expect(action.searchParams.get('parcelId')).toBe(PARCEL_B)
    expect(action.searchParams.get('origin')).toBe('confirm-land-and-actions')

    previous.click()
    expect(new URLSearchParams(window.location.search).get('parcelId')).toBe(PARCEL_B)
    expect(submittedIds()).toEqual([PARCEL_B])
  })

  it('updates the Change URL when a different parcel is selected on the map', () => {
    window.history.replaceState(null, '', `/select-land-parcel?parcelId=${PARCEL_A}`)
    const page = setup({ selectedParcelIds: [PARCEL_A] })
    page.ready()
    page.selectOnMap([PARCEL_A])
    expect(new URLSearchParams(window.location.search).get('parcelId')).toBe(PARCEL_A)

    page.selectOnMap([PARCEL_B])
    expect(new URLSearchParams(window.location.search).get('parcelId')).toBe(PARCEL_B)
    expect(submittedIds()).toEqual([PARCEL_B])
  })

  it('keeps a parcel selected before the single-page list is enhanced', () => {
    window.localStorage.setItem(PARCEL_VIEW_STORAGE_KEY, 'list')
    setup(
      {},
      {
        beforeInit() {
          radio(PARCEL_B).click()
        }
      }
    )

    expect(list().hidden).toBe(false)
    expect(radio(PARCEL_B).checked).toBe(true)
    expect(submittedIds()).toEqual([PARCEL_B])
  })

  it('keeps selections and focus if the applicant starts using the full list before enhancement', () => {
    setup(
      {
        multiSelect: true,
        selectedParcelIds: [PARCEL_A],
        parcelRange: { first: 1, last: 2, total: 2 },
        parcelPagination: { pageSize: 1 }
      },
      {
        beforeInit() {
          radio(PARCEL_B).checked = true
          radio(PARCEL_B).focus()
        }
      }
    )

    expect(list().hidden).toBe(false)
    expect(document.activeElement).toBe(radio(PARCEL_B))
    expect(radio(PARCEL_B).closest('.parcel-list-item').hidden).toBe(false)
    expect(submittedIds()).toEqual([PARCEL_A, PARCEL_B])
    expect(window.location.search).toBe('?parcelPage=2')
  })

  it('renders the shared parcel details when a parcel is selected in a paginated list', async () => {
    setup({
      showParcelList: true,
      parcelRange: { first: 1, last: 2, total: 2 },
      parcelPagination: { pageSize: 1 }
    })
    const details = document.getElementById(`${radio(PARCEL_A).id}-details`)
    expect(details.querySelector('[data-parcel-actions-row]')).toBeNull()

    radio(PARCEL_A).click()
    await vi.advanceTimersByTimeAsync(PARCEL_DETAILS_DEBOUNCE_MS + PARCEL_DETAILS_LOADING_MIN_DURATION_MS)

    expect(details.querySelector('[data-parcel-actions-row]')).not.toBeNull()
  })

  it('opens the page containing the preselected parcel when there is no explicit page number', () => {
    setup({
      showParcelList: true,
      parcelRange: { first: 1, last: 2, total: 2 },
      parcelPagination: { pageSize: 1 },
      selectedParcelIds: [PARCEL_B]
    })

    expect(radio(PARCEL_B).closest('.parcel-list-item').hidden).toBe(false)
    expect(submittedIds()).toEqual([PARCEL_B])
  })

  it('keeps checkbox selections between pages, after history navigation and when switching views', () => {
    window.history.replaceState(null, '', '/?parcelPage=2')
    const page = setup({
      showParcelList: true,
      parcelRange: { first: 1, last: 2, total: 2 },
      parcelPagination: { pageSize: 1 },
      selectedParcelIds: [PARCEL_A],
      multiSelect: true
    })
    radio(PARCEL_B).click()
    expect(submittedIds()).toEqual([PARCEL_A, PARCEL_B])
    expect(document.getElementById('parcel-selection-count').textContent).toBe('2 selected (24.6912 ha total)')
    expect(document.getElementById('hidden-parcel-selection')).toBeNull()

    window.history.replaceState(null, '', '/?parcelPage=1')
    window.dispatchEvent(new window.PopStateEvent('popstate'))
    expect(document.activeElement.textContent).toBe('Showing 1 to 1 of 2 parcels')
    expect(radio(PARCEL_A).checked).toBe(true)
    expect(submittedIds()).toEqual([PARCEL_A, PARCEL_B])

    expect(clickToggle()).toBe(false)
    page.ready()
    expect(submittedIds()).toEqual([PARCEL_A, PARCEL_B])
    expect(new FormData(document.getElementById('parcel-select-form')).has('parcelView')).toBe(false)

    expect(clickToggle()).toBe(false)
    expect(radio(PARCEL_A).checked).toBe(true)
    expect(submittedIds()).toEqual([PARCEL_A, PARCEL_B])
  })

  it('keeps a single list selection when parcel details are disabled', () => {
    setupList({ showParcelDetails: false })
    radio(PARCEL_A).click()

    expect(submittedIds()).toEqual([PARCEL_A])
    expect(list().querySelector('[data-parcel-details]')).toBeNull()
  })

  describe('multi-select', () => {
    const multi = { multiSelect: true, showParcelDetails: false }
    const action = () => document.getElementById('parcel-map-choice-action')
    const count = () => document.getElementById('parcel-selection-count').textContent
    const summary = () => document.getElementById('parcel-selection-summary')

    it('hides the summary on the map before a parcel is selected', () => {
      setup(multi)
      expect(summary().hidden).toBe(true)
    })

    it('updates the summary when a parcel is unchecked in the list', () => {
      setupList(multi)
      radio(PARCEL_A).click()
      radio(PARCEL_B).click()
      radio(PARCEL_A).click()

      expect(submittedIds()).toEqual([PARCEL_B])
      expect(count()).toBe('1 selected (12.3456 ha total)')
    })

    it('restores a selection when a cached ready event has no details', () => {
      setup({ ...multi, selectedParcelIds: [PARCEL_A] }, { lastEvent: new CustomEvent(EVENT_READY) })

      expect(count()).toBe('1 selected (12.3456 ha total)')
    })

    it('keeps the parcel card inside the fullscreen map until fullscreen closes', () => {
      const { map } = setup(multi)
      const card = document.getElementById('parcel-map-choice')
      const mapView = card.parentElement
      const fullscreen = map.appendChild(document.createElement('div'))
      let fullscreenElement = fullscreen
      Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => fullscreenElement })

      try {
        document.dispatchEvent(new Event('fullscreenchange'))
        expect(card.parentElement).toBe(fullscreen)
        fullscreenElement = null
        document.dispatchEvent(new Event('fullscreenchange'))
        expect(card.parentElement).toBe(mapView)
      } finally {
        delete document.fullscreenElement
      }
    })

    it('keeps an added parcel when its area is unavailable', () => {
      const page = setup({ ...multi, parcelAreas: '[]' })
      page.ready({})
      page.selectOnMap([PARCEL_B])

      expect(document.getElementById('parcel-map-choice-area').textContent).toBe('Not available')
      action().click()
      expect(submittedIds()).toEqual([PARCEL_B])
      expect(count()).toBe('1 selected (total area unavailable)')

      page.selectOnMap([PARCEL_B])
      document.getElementById('parcel-selection-clear').click()
      expect(document.getElementById('parcel-map-choice').hidden).toBe(true)
      expect(summary().hidden).toBe(true)
    })

    it('renders native checkboxes that submit when JavaScript is unavailable', () => {
      document.body.innerHTML = renderPage(multi)('body').html()
      expect(document.getElementById('parcel-view-toggle-container').hidden).toBe(true)
      expect(document.getElementById('parcel-map-view').hidden).toBe(true)
      radio(PARCEL_A).click()
      radio(PARCEL_B).click()
      expect(submittedIds()).toEqual([PARCEL_A, PARCEL_B])
    })

    it('shows action details with one checked parcel when the page enables details', async () => {
      setupList({ ...multi, showParcelDetails: true })
      radio(PARCEL_A).click()
      await flush()
      const panel = list().querySelector(`[data-parcel-details="${PARCEL_A}"]`)
      expect(panel.hidden).toBe(false)
      expect(panel.querySelector('[data-parcel-action-count]').textContent).toBe('2')

      radio(PARCEL_B).click()
      expect(panel.hidden).toBe(true)
      expect(submittedIds()).toEqual([PARCEL_A, PARCEL_B])
    })

    it('skips the details request on a compact multi-select page', async () => {
      setupList(multi)
      radio(PARCEL_A).click()
      await flush()
      expect(list().querySelector('[data-parcel-details]')).toBeNull()
      expect(globalThis.fetch).not.toHaveBeenCalled()
    })

    it('totals saved parcels that are absent from the list before the map loads', () => {
      setup({ ...multi, parcels: [], selectedParcelIds: [PARCEL_B] })

      expect(count()).toBe('1 selected (12.3456 ha total)')
    })

    it('shows trailing zeros in both the parcel card and the selection summary', () => {
      const page = setup({ ...multi, parcelAreas: JSON.stringify([[PARCEL_A, 1.5]]) })
      page.ready()
      page.selectOnMap([PARCEL_A])

      expect(document.getElementById('parcel-map-choice-area').textContent).toBe('1.5000 ha')
      action().click()
      expect(count()).toBe('1 selected (1.5000 ha total)')
    })

    it('adds, removes and closes a parcel card, syncing selection on a view switch', () => {
      let page = setup(multi)
      page.ready()
      page.selectOnMap([PARCEL_A])
      expect(action().textContent).toBe('Add parcel')
      expect(page.map.focusParcel).toHaveBeenCalledWith(
        PARCEL_A,
        document.getElementById('parcel-map-choice'),
        expect.any(AbortSignal)
      )
      expect(submittedIds()).toEqual([])
      document.getElementById('parcel-map-choice-close').click()
      expect(submittedIds()).toEqual([])
      page.selectOnMap([PARCEL_A])
      action().click()
      page.selectOnMap([PARCEL_B])
      action().click()
      expect(submittedIds()).toEqual([PARCEL_A, PARCEL_B])
      expect(count()).toBe('2 selected (24.6912 ha total)')
      expect(page.map.highlightSelection).toHaveBeenLastCalledWith([PARCEL_A, PARCEL_B])
      toggle(multi)
      expect([radio(PARCEL_A).checked, radio(PARCEL_B).checked]).toEqual([true, true])
      expect(submittedIds()).toEqual([PARCEL_A, PARCEL_B])
      page = toggle(multi)
      page.ready()
      expect(page.map.highlightSelection).toHaveBeenLastCalledWith([PARCEL_A, PARCEL_B])
      page.selectOnMap([PARCEL_A])
      expect(action().textContent).toBe('Remove parcel')
      action().click()
      expect(submittedIds()).toEqual([PARCEL_B])
      expect(count()).toBe('1 selected (12.3456 ha total)')
    })

    it('keeps several list selections when the map is switched in-page', () => {
      const page = setupList(multi)
      radio(PARCEL_A).click()
      radio(PARCEL_B).click()
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new Error('blocked')
      })
      expect(clickToggle()).toBe(false)
      page.ready()
      expect(page.map.highlightSelection).toHaveBeenLastCalledWith([PARCEL_A, PARCEL_B])
      expect(submittedIds()).toEqual([PARCEL_A, PARCEL_B])
    })

    it('preserves the map viewport when returning to an open parcel card from the paginated list', () => {
      const page = setup({
        ...multi,
        parcelRange: { first: 1, last: 2, total: 2 },
        parcelPagination: { pageSize: 1 }
      })
      page.ready()
      page.selectOnMap([PARCEL_A])
      expect(action().textContent).toBe('Add parcel')

      expect(clickToggle()).toBe(false)
      expect(radio(PARCEL_A).checked).toBe(false)
      expect(clickToggle()).toBe(false)

      expect(page.map.resize).toHaveBeenLastCalledWith({ fitParcels: false })
      expect(document.getElementById('parcel-map-choice').hidden).toBe(false)
      expect(page.map.highlightInspection).toHaveBeenLastCalledWith(PARCEL_A)
      expect(submittedIds()).toEqual([])
    })

    it('updates an open card when its parcel is removed from the summary', () => {
      const page = setup(multi)
      page.ready()
      page.selectOnMap([PARCEL_A])
      action().click()
      page.selectOnMap([PARCEL_A])
      expect(action().textContent).toBe('Remove parcel')

      document.querySelector('#parcel-selection-items [data-parcel-reference]').click()
      expect(submittedIds()).toEqual([PARCEL_A])
      document.querySelector('#parcel-selection-items button').click()

      expect(action().textContent).toBe('Add parcel')
      expect(action().classList.contains('govuk-button--secondary')).toBe(false)
      expect(submittedIds()).toEqual([])
      expect(page.map.focusParcels).not.toHaveBeenCalled()
      expect(page.map.zoomOutToParcelArea).toHaveBeenCalledOnce()
      expect(page.map.focusParcel.mock.lastCall[2].aborted).toBe(true)
      action().click()
      expect(submittedIds()).toEqual([PARCEL_A])

      page.selectOnMap([PARCEL_A])
      action().click()
      expect(document.querySelector('#parcel-selection-items button')).toBeNull()
      expect(submittedIds()).toEqual([])
      expect(document.getElementById('parcel-map-choice').hidden).toBe(false)
      expect(action().textContent).toBe('Add parcel')
      expect(action().classList.contains('govuk-button--secondary')).toBe(false)
      expect(page.map.highlightInspection).toHaveBeenLastCalledWith(PARCEL_A)
      expect(page.map.focusParcels).not.toHaveBeenCalled()
      expect(page.map.zoomOutToParcelArea).toHaveBeenCalledTimes(2)
    })

    it('keeps a selection when its list row is hidden and supports individual removal and clear all', () => {
      const page = setupList(multi)
      expect(summary().hidden).toBe(true)
      radio(PARCEL_A).click()
      expect(summary().hidden).toBe(false)
      radio(PARCEL_A).closest('.parcel-list-item').hidden = true
      radio(PARCEL_B).click()
      expect(submittedIds()).toEqual([PARCEL_A, PARCEL_B])
      document.querySelector('#parcel-selection-items button').click()
      expect(radio(PARCEL_A).checked).toBe(false)
      expect(submittedIds()).toEqual([PARCEL_B])
      expect(page.map.focusParcels).not.toHaveBeenCalled()
      document.getElementById('parcel-selection-clear').click()
      expect(radio(PARCEL_B).checked).toBe(false)
      expect(submittedIds()).toEqual([])
      expect(summary().hidden).toBe(true)
      expect(document.activeElement).toBe(document.getElementById('parcel-view-toggle'))
    })
  })

  describe('error summary links', () => {
    const errors = [{ text: 'Select a land parcel before you continue.', href: '#land-parcels' }]
    const errorLink = () => document.querySelector('.govuk-error-summary a')

    it('refocuses the map parcels from the map view without blocking the link moving focus', () => {
      const page = setup({ errors })
      let defaultPrevented
      errorLink().addEventListener('click', (event) => {
        defaultPrevented = event.defaultPrevented
      })
      errorLink().click()
      expect(page.map.focusParcels).toHaveBeenCalled()
      expect(defaultPrevented).toBe(false)
    })

    it('targets the list, without refocusing the map, from the list view', () => {
      const page = setupList({ errors })
      expect(errorLink().getAttribute('href')).toBe('#land-parcels')
      errorLink().click()
      expect(page.map.focusParcels).not.toHaveBeenCalled()
    })

    it('targets the search while no parcel matches it, then the active view again', () => {
      const page = setupList({ errors })
      const search = (query) => {
        document.getElementById('parcel-search-input').value = query
        document.getElementById('parcel-search-form').dispatchEvent(new Event('submit', { cancelable: true }))
      }

      search('INVALID999')
      expect(errorLink().getAttribute('href')).toBe('#parcel-search-input')
      search('')
      expect(errorLink().getAttribute('href')).toBe('#land-parcels')

      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new Error('blocked')
      })
      expect(clickToggle()).toBe(false)
      search('INVALID999')
      expect(errorLink().getAttribute('href')).toBe('#parcel-search-input')
      errorLink().click()
      expect(page.map.focusParcels).not.toHaveBeenCalled()
      search('')
      expect(errorLink().getAttribute('href')).toBe('#parcel-map')
    })

    it('refocuses the map after an in-page switch from a page that started in the list', () => {
      const page = setupList({ errors })
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new Error('blocked')
      })
      expect(clickToggle()).toBe(false)
      expect(errorLink().getAttribute('href')).toBe('#parcel-map')
      errorLink().click()
      expect(page.map.focusParcels).toHaveBeenCalled()
    })
  })
})
