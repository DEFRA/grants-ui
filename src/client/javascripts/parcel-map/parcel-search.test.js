// @vitest-environment jsdom
// @ts-nocheck
import { initParcelSelectPage } from './parcel-select-page.js'
import { PARCEL_VIEW_STORAGE_KEY, PARCEL_SELECTION_STORAGE_KEY } from './parcel-view-toggle.js'
import { EVENT_READY, EVENT_SELECTION, PARCEL_SEARCH_DEBOUNCE_MS } from './config.js'
import { createPageRenderer } from '~/src/server/common/test-helpers/component-helpers.js'

const PARCEL_IDS = ['SD6351-8781', 'SO3757-3184', 'SO3757-3185']
const renderPage = createPageRenderer(
  import.meta.url,
  'map-select-parcel.html',
  {
    pageTitle: 'Select a land parcel',
    formAction: '/select-land-parcel',
    parcels: PARCEL_IDS.map((id) => ({ id, reference: id.replace('-', ' '), area: '1.0000 ha' })),
    parcelRange: { first: 1, last: 3, total: 3 },
    parcelSearch: { query: '', action: '/select-land-parcel', clearHref: '/select-land-parcel' }
  },
  ['src/server/common/map/views']
)

function setup(overrides = {}, beforeInit = () => {}) {
  vi.clearAllTimers()
  const $ = renderPage(overrides)
  document.title = $('title').text()
  document.body.innerHTML = $('body').html()
  beforeInit()
  const map = document.getElementById('parcel-map')
  map.selectParcels = vi.fn()
  map.clearSelection = vi.fn()
  map.resize = vi.fn()
  map.filterParcels = vi.fn()
  initParcelSelectPage(map)
  return map
}

const mapReady = (map) =>
  map.dispatchEvent(new CustomEvent(EVENT_READY, { detail: { parcelIds: PARCEL_IDS, metaIndex: {} } }))

const input = () => document.getElementById('parcel-search-input')
const type = (value) => {
  input().value = value
  input().dispatchEvent(new Event('input', { bubbles: true }))
}
const shownIds = () =>
  [...document.querySelectorAll('#land-parcels .parcel-list-item')]
    .filter((row) => !row.hasAttribute('data-search-excluded') && !row.hidden)
    .map((row) => row.querySelector('input').value)
const text = (id) => document.getElementById(id).textContent.replace(/\s+/g, ' ').trim()
const isHidden = (id) => document.getElementById(id).hidden
const formSearch = () => new URL(document.getElementById('parcel-select-form').action).searchParams.get('parcelSearch')
const submitSearch = () =>
  document.getElementById('parcel-search-form').dispatchEvent(new Event('submit', { cancelable: true }))

describe('land parcel search', () => {
  // Each setup initialises a page; remove its window listeners so an earlier
  // page's popstate handling cannot change the URL in a later test.
  let windowListeners
  beforeEach(() => {
    windowListeners = []
    const addEventListener = window.addEventListener.bind(window)
    vi.spyOn(window, 'addEventListener').mockImplementation((...args) => {
      windowListeners.push(args)
      addEventListener(...args)
    })
    vi.useFakeTimers()
    window.history.replaceState(null, '', '/select-land-parcel')
    window.localStorage.setItem(PARCEL_VIEW_STORAGE_KEY, 'list')
    window.sessionStorage.clear()
    global.fetch = vi.fn()
  })
  afterEach(() => {
    windowListeners.forEach((args) => window.removeEventListener(...args))
    window.history.replaceState(null, '', '/')
    window.localStorage.clear()
    vi.clearAllTimers()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('filters the list after the user pauses typing and keeps the query in the URL', () => {
    setup()
    type('so37')
    expect(shownIds()).toEqual(PARCEL_IDS)
    expect(isHidden('parcel-search-clear')).toBe(false)

    vi.advanceTimersByTime(PARCEL_SEARCH_DEBOUNCE_MS)

    expect(shownIds()).toEqual(['SO3757-3184', 'SO3757-3185'])
    expect(text('parcel-range')).toBe('Showing 1 to 2 of 2 parcels')
    expect(text('parcel-search-status')).toBe('2 land parcels found')
    expect(window.location.search).toBe('?parcelSearch=so37')
    expect(formSearch()).toBe('so37')
  })

  it('restarts the pause on each keystroke and ignores queries under 3 characters', () => {
    setup()
    type('so')
    vi.advanceTimersByTime(PARCEL_SEARCH_DEBOUNCE_MS)
    expect(shownIds()).toEqual(PARCEL_IDS)
    expect(window.location.search).toBe('?parcelSearch=so')

    type('so3')
    vi.advanceTimersByTime(PARCEL_SEARCH_DEBOUNCE_MS - 1)
    type('so 3757 3184')
    vi.advanceTimersByTime(PARCEL_SEARCH_DEBOUNCE_MS - 1)
    expect(shownIds()).toEqual(PARCEL_IDS)
    vi.advanceTimersByTime(1)
    expect(shownIds()).toEqual(['SO3757-3184'])
    expect(text('parcel-search-status')).toBe('1 land parcel found')
  })

  it('searches immediately on Enter or the Search button without leaving the page', () => {
    setup()
    input().value = '8781'
    const event = new Event('submit', { cancelable: true })
    document.getElementById('parcel-search-form').dispatchEvent(event)

    expect(event.defaultPrevented).toBe(true)
    expect(shownIds()).toEqual(['SD6351-8781'])
  })

  it('replaces the list with the no-match message and restores it from the clear link', () => {
    setup()
    input().value = 'INVALID999'
    submitSearch()

    expect(isHidden('parcel-search-empty')).toBe(false)
    expect(isHidden('parcel-views')).toBe(true)
    expect(text('parcel-search-status')).toBe('No matching land parcels')

    const click = new window.MouseEvent('click', { bubbles: true, cancelable: true })
    document.getElementById('parcel-search-empty-clear').dispatchEvent(click)

    expect(click.defaultPrevented).toBe(true)
    expect(input().value).toBe('')
    expect(document.activeElement).toBe(input())
    expect(isHidden('parcel-search-empty')).toBe(true)
    expect(isHidden('parcel-views')).toBe(false)
    expect(isHidden('parcel-search-clear')).toBe(true)
    expect(shownIds()).toEqual(PARCEL_IDS)
    expect(text('parcel-range')).toBe('Showing 1 to 3 of 3 parcels')
    expect(text('parcel-search-status')).toBe('')
    expect(window.location.search).toBe('')
    expect(formSearch()).toBeNull()
  })

  it('clears a matching search from the control inside the input', () => {
    window.history.replaceState(null, '', '/select-land-parcel?parcelSearch=3185')
    setup({
      parcelSearch: { query: '3185', action: '/select-land-parcel', clearHref: '/select-land-parcel' },
      formAction: '/select-land-parcel?parcelSearch=3185'
    })
    expect(shownIds()).toEqual(['SO3757-3185'])

    document.getElementById('parcel-search-clear').click()

    expect(shownIds()).toEqual(PARCEL_IDS)
    expect(window.location.search).toBe('')
    expect(formSearch()).toBeNull()
  })

  it('applies the value the browser restored into the input rather than the rendered query', () => {
    setup({}, () => {
      input().value = '3184'
    })

    expect(shownIds()).toEqual(['SO3757-3184'])
    expect(window.location.search).toBe('?parcelSearch=3184')
  })

  it('pages only the matches and returns to the first page when the search changes', () => {
    window.history.replaceState(null, '', '/select-land-parcel?parcelPage=3')
    setup({ showParcelList: true, parcelPagination: { pageSize: 1 } })
    expect(text('parcel-range')).toBe('Showing 3 to 3 of 3 parcels')

    type('so3757')
    vi.advanceTimersByTime(PARCEL_SEARCH_DEBOUNCE_MS)

    expect(shownIds()).toEqual(['SO3757-3184'])
    expect(text('parcel-range')).toBe('Showing 1 to 1 of 2 parcels')
    expect(window.location.search).toBe('?parcelPage=1&parcelSearch=so3757')
    expect(document.querySelectorAll('.govuk-pagination__list a')).toHaveLength(2)

    document.querySelector('.govuk-pagination__next a').click()
    expect(shownIds()).toEqual(['SO3757-3185'])
    expect(window.location.search).toBe('?parcelPage=2&parcelSearch=so3757')

    type('3185')
    vi.advanceTimersByTime(PARCEL_SEARCH_DEBOUNCE_MS)
    expect(isHidden('parcel-pagination-links')).toBe(true)
    expect(text('parcel-range')).toBe('Showing 1 to 1 of 1 parcels')
    expect(document.title).not.toContain('(page')
  })

  it('lists a ticked parcel the search hides on a single page, including when nothing matches', () => {
    setup()
    document.querySelector('input[name="landParcels"][value="SO3757-3184"]').click()
    expect(isHidden('hidden-parcel-selection')).toBe(true)

    type('8781')
    vi.advanceTimersByTime(PARCEL_SEARCH_DEBOUNCE_MS)
    expect(text('hidden-parcel-selection')).toBe('Selected but not shown: SO3757 3184')

    type('INVALID999')
    vi.advanceTimersByTime(PARCEL_SEARCH_DEBOUNCE_MS)
    expect(isHidden('parcel-views')).toBe(true)
    expect(isHidden('hidden-parcel-selection')).toBe(false)
    expect(text('hidden-parcel-selection')).toBe('Selected but not shown: SO3757 3184')
    expect(new FormData(document.getElementById('parcel-select-form')).getAll('landParcels')).toEqual(['SO3757-3184'])

    type('')
    vi.advanceTimersByTime(PARCEL_SEARCH_DEBOUNCE_MS)
    expect(isHidden('hidden-parcel-selection')).toBe(true)
  })

  it('counts only parcels the search hides from the map, and follows map selection changes', () => {
    window.localStorage.setItem(PARCEL_VIEW_STORAGE_KEY, 'map')
    const map = setup({ parcelPagination: { pageSize: 1 } })
    mapReady(map)
    const selectOnMap = (id) =>
      map.dispatchEvent(new CustomEvent(EVENT_SELECTION, { detail: { selectedParcels: [{ id }] } }))
    selectOnMap('SO3757-3185')
    expect(isHidden('hidden-parcel-selection')).toBe(true)

    type('3184')
    vi.advanceTimersByTime(PARCEL_SEARCH_DEBOUNCE_MS)
    expect(text('hidden-parcel-selection')).toBe('Selected but not shown: SO3757 3185')

    selectOnMap('SO3757-3184')
    expect(isHidden('hidden-parcel-selection')).toBe(true)
  })

  describe('multi-select', () => {
    const multi = { multiSelect: true, showParcelDetails: false }
    const tick = (id) => document.querySelector(`#land-parcels input[value="${id}"]`).click()
    const submitted = () => new FormData(document.getElementById('parcel-select-form')).getAll('landParcels')

    it('keeps ticked parcels the search hides in the selection summary, including when nothing matches', () => {
      setup(multi)
      tick('SD6351-8781')
      tick('SO3757-3184')

      type('8781')
      vi.advanceTimersByTime(PARCEL_SEARCH_DEBOUNCE_MS)
      expect(shownIds()).toEqual(['SD6351-8781'])
      expect(text('parcel-selection-items')).toBe('SD6351 8781 SO3757 3184')
      // The summary lists every selected parcel, so nothing is "selected but not shown".
      expect(document.getElementById('hidden-parcel-selection')).toBeNull()

      type('INVALID999')
      vi.advanceTimersByTime(PARCEL_SEARCH_DEBOUNCE_MS)
      expect(isHidden('parcel-views')).toBe(true)
      expect(text('parcel-selection-count')).toContain('2 selected')
      expect(submitted()).toEqual(['SD6351-8781', 'SO3757-3184'])

      type('')
      vi.advanceTimersByTime(PARCEL_SEARCH_DEBOUNCE_MS)
      expect(shownIds()).toEqual(PARCEL_IDS)
      expect(submitted()).toEqual(['SD6351-8781', 'SO3757-3184'])
    })

    it('pages only the matches of a search', () => {
      setup({ ...multi, showParcelList: true, parcelPagination: { pageSize: 1 } })
      type('so3757')
      vi.advanceTimersByTime(PARCEL_SEARCH_DEBOUNCE_MS)

      expect(shownIds()).toEqual(['SO3757-3184'])
      expect(text('parcel-range')).toBe('Showing 1 to 1 of 2 parcels')
    })

    it('narrows the map once it is ready and while the user types, keeping an open card in view', () => {
      window.localStorage.setItem(PARCEL_VIEW_STORAGE_KEY, 'map')
      window.history.replaceState(null, '', '/select-land-parcel?parcelSearch=so3757')
      const map = setup({ ...multi, parcelSearch: { query: 'so3757', action: '/select-land-parcel' } })
      mapReady(map)
      expect(map.filterParcels).toHaveBeenLastCalledWith(['SO3757-3184', 'SO3757-3185'], { animate: false })

      map.dispatchEvent(new CustomEvent(EVENT_SELECTION, { detail: { selectedParcels: [{ id: 'SO3757-3184' }] } }))
      expect(isHidden('parcel-map-choice')).toBe(false)
      type('3185')
      vi.advanceTimersByTime(PARCEL_SEARCH_DEBOUNCE_MS)
      expect(map.filterParcels).toHaveBeenLastCalledWith(['SO3757-3185'], { animate: true })
      expect(isHidden('parcel-map-choice')).toBe(false)

      type('INVALID999')
      vi.advanceTimersByTime(PARCEL_SEARCH_DEBOUNCE_MS)
      map.resize.mockClear()
      type('')
      vi.advanceTimersByTime(PARCEL_SEARCH_DEBOUNCE_MS)
      expect(map.resize).toHaveBeenCalledExactlyOnceWith({ fitParcels: false })
      expect(map.filterParcels).toHaveBeenLastCalledWith(null, { animate: false })
    })
  })

  it('lists a selected parcel the search hides with the selections on other pages', () => {
    setup({
      showParcelList: true,
      parcelPagination: { pageSize: 2 },
      selectedParcelIds: ['SD6351-8781']
    })
    type('so3757')
    vi.advanceTimersByTime(PARCEL_SEARCH_DEBOUNCE_MS)

    expect(text('hidden-parcel-selection')).toBe('Selected but not shown: SD6351 8781')
    expect(new FormData(document.getElementById('parcel-select-form')).getAll('landParcels')).toEqual(['SD6351-8781'])
  })

  it('follows the search carried by a history entry', () => {
    setup({ showParcelList: true, parcelPagination: { pageSize: 1 } })
    type('so3757')
    vi.advanceTimersByTime(PARCEL_SEARCH_DEBOUNCE_MS)

    window.history.replaceState(null, '', '/select-land-parcel?parcelPage=1')
    window.dispatchEvent(new window.PopStateEvent('popstate'))

    expect(input().value).toBe('')
    expect(shownIds()).toEqual(['SD6351-8781'])
    expect(text('parcel-range')).toBe('Showing 1 to 1 of 3 parcels')
  })

  it('applies a search still waiting for the pause before the view toggle or Continue reads it', () => {
    setup()
    type('3184')
    const link = document.getElementById('parcel-view-toggle')
    link.addEventListener('click', (event) => event.preventDefault(), { once: true })

    link.click()

    expect(new URL(link.href).search).toBe('?parcelSearch=3184')
    expect(shownIds()).toEqual(['SO3757-3184'])

    setup()
    type('8781')
    const form = document.getElementById('parcel-select-form')
    form.addEventListener('submit', (event) => event.preventDefault(), { once: true })

    form.requestSubmit()

    expect(formSearch()).toBe('8781')
  })

  it('returns to the page a history entry records when Back undoes a search', () => {
    setup({ showParcelList: true, parcelPagination: { pageSize: 1 } })
    document.querySelector('.govuk-pagination__next a').click()
    document.querySelector('.govuk-pagination__next a').click()
    type('so3757')
    vi.advanceTimersByTime(PARCEL_SEARCH_DEBOUNCE_MS)
    expect(window.location.search).toBe('?parcelPage=1&parcelSearch=so3757')

    // Back to the page 2 entry, which was made before the search.
    window.history.replaceState(null, '', '/select-land-parcel?parcelPage=2')
    window.dispatchEvent(new window.PopStateEvent('popstate'))

    expect(input().value).toBe('')
    expect(window.location.search).toBe('?parcelPage=2')
    expect(shownIds()).toEqual(['SO3757-3184'])
    expect(text('parcel-range')).toBe('Showing 2 to 2 of 3 parcels')
  })

  it('carries the current search through the reloading view toggle', () => {
    setup()
    type('3184')
    vi.advanceTimersByTime(PARCEL_SEARCH_DEBOUNCE_MS)
    const link = document.getElementById('parcel-view-toggle')
    link.addEventListener('click', (event) => event.preventDefault(), { once: true })

    link.click()

    expect(new URL(link.href).search).toBe('?parcelSearch=3184')
    expect(JSON.parse(window.sessionStorage.getItem(PARCEL_SELECTION_STORAGE_KEY)).path).toBe(
      '/select-land-parcel?parcelSearch=3184'
    )
  })

  it('narrows the map once it is ready and while the user types in the map view', () => {
    window.localStorage.setItem(PARCEL_VIEW_STORAGE_KEY, 'map')
    window.history.replaceState(null, '', '/select-land-parcel?parcelSearch=8781')
    const map = setup({
      parcelSearch: { query: '8781', action: '/select-land-parcel', clearHref: '/select-land-parcel' }
    })

    mapReady(map)
    expect(map.filterParcels).toHaveBeenLastCalledWith(['SD6351-8781'], { animate: false })

    type('so3757')
    vi.advanceTimersByTime(PARCEL_SEARCH_DEBOUNCE_MS)
    expect(map.filterParcels).toHaveBeenLastCalledWith(['SO3757-3184', 'SO3757-3185'], { animate: true })

    type('')
    vi.advanceTimersByTime(PARCEL_SEARCH_DEBOUNCE_MS)
    expect(map.filterParcels).toHaveBeenLastCalledWith(null, { animate: true })
  })

  it('leaves the hidden map alone while nothing matches, then resizes it before showing the matches', () => {
    window.localStorage.setItem(PARCEL_VIEW_STORAGE_KEY, 'map')
    const map = setup()
    mapReady(map)
    map.resize.mockClear()
    map.filterParcels.mockClear()

    type('INVALID999')
    vi.advanceTimersByTime(PARCEL_SEARCH_DEBOUNCE_MS)
    expect(map.resize).not.toHaveBeenCalled()
    expect(map.filterParcels).not.toHaveBeenCalled()

    type('3184')
    vi.advanceTimersByTime(PARCEL_SEARCH_DEBOUNCE_MS)
    expect(map.resize).toHaveBeenCalledOnce()
    // MapLibre would stop an animation on noticing the newly shown container.
    expect(map.filterParcels).toHaveBeenLastCalledWith(['SO3757-3184'], { animate: false })
    expect(map.resize.mock.invocationCallOrder[0]).toBeLessThan(map.filterParcels.mock.invocationCallOrder[0])
  })

  it('keeps the search and the selection when the list is switched to the map', () => {
    const map = setup({ showParcelList: true, parcelPagination: { pageSize: 2 } })
    mapReady(map)
    type('so3757')
    vi.advanceTimersByTime(PARCEL_SEARCH_DEBOUNCE_MS)
    document.querySelector('input[value="SO3757-3185"]').click()
    expect(map.filterParcels).not.toHaveBeenCalled()

    document.getElementById('parcel-view-toggle').click()

    expect(document.getElementById('parcel-map-view').hidden).toBe(false)
    expect(input().value).toBe('so3757')
    expect(map.filterParcels).toHaveBeenLastCalledWith(['SO3757-3184', 'SO3757-3185'], { animate: false })
    expect(map.selectParcels).toHaveBeenLastCalledWith(['SO3757-3185'])
    expect(new FormData(document.getElementById('parcel-select-form')).getAll('landParcels')).toEqual(['SO3757-3185'])
  })
})
