// @vitest-environment jsdom
// @ts-nocheck
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest'

vi.mock('@defra/interactive-map', () => ({ default: vi.fn() }))
vi.mock('@defra/interactive-map/providers/maplibre', () => ({
  default: vi.fn(() => ({
    load: async () => ({
      MapProvider: class {
        getFeaturesAtPoint() {
          return []
        }
      }
    })
  }))
}))
vi.mock('@defra/interactive-map/plugins/interact', () => ({
  default: vi.fn(() => ({ enable: vi.fn(), disable: vi.fn(), clear: vi.fn() }))
}))
vi.mock('@defra/interactive-map/plugins/search', () => ({
  default: vi.fn((options) => ({ id: 'search', ...options }))
}))
vi.mock('@defra/interactive-map/plugins/map-styles', () => ({
  default: vi.fn((options) => ({ id: 'mapStyles', handlesMapStyle: true, ...options }))
}))
import InteractiveMap from '@defra/interactive-map'
import createInteractPlugin from '@defra/interactive-map/plugins/interact'
import createSearchPlugin from '@defra/interactive-map/plugins/search'
import {
  LAYER_ID_FILL,
  LAYER_ID_OUTLINE,
  LAYER_ID_LABEL,
  PARCEL_ID_PROPERTY,
  SELECT_FEATURE_EVENT,
  SELECT_LISTENER_POLL_MS,
  SELECT_LISTENER_MAX_POLLS,
  EVENT_READY,
  EVENT_ERROR,
  EVENT_SELECTION,
  MSG_LOADING,
  SELECTION_SOURCE_MAP,
  SELECTION_SOURCE_SEARCH
} from './config.js'
import { makeMlMap, setMapScale } from './test-helpers.js'

const PARCELS_RESPONSE = {
  features: [
    { id: 'SD7148-9160', properties: { sheet_id: 'SD7148', parcel_id: '9160', areaHa: 2.5 } },
    { id: 'SD7148-9161', properties: { sheet_id: 'SD7148', parcel_id: '9161', areaHa: null } }
  ],
  bbox: { minLng: -2.5, minLat: 51.4, maxLng: -2.3, maxLat: 51.6 }
}

function makeFeature(sheetId, parcelId, numericId) {
  return {
    id: numericId ?? 1,
    properties: { sheet_id: sheetId, parcel_id: parcelId, id: `${sheetId}-${parcelId}` },
    geometry: { type: 'Point', coordinates: [0, 0] }
  }
}

function stubInteractiveMap({ mode = 'ready', ml, capture, once = false } = {}) {
  const impl = function () {
    this._handlers = {}
    // Mirrors the real EventBus: `events` is the listener map the element polls
    // to know whether the interact plugin has subscribed yet.
    this.eventBus = { events: this._handlers }
    this.on = vi.fn((event, cb) => {
      this._handlers[event] = this._handlers[event] ?? []
      this._handlers[event].push(cb)
    })
    this.destroy = vi.fn()
    this.toggleButtonState = vi.fn()
    this.addButton = vi.fn()
    this._emit = (event, payload) => {
      ;(this._handlers[event] ?? []).forEach((fn) => fn(payload))
    }
    this.emit = vi.fn(this._emit)
    capture?.(this)
    if (mode === 'ready') {
      Promise.resolve().then(() => {
        this._emit('map:ready', { map: ml })
        this._emit('map:stylechange')
      })
    } else if (mode === 'error') {
      Promise.resolve().then(() => this._emit('map:error'))
    }
  }
  if (once) {
    InteractiveMap.mockImplementationOnce(impl)
  } else {
    InteractiveMap.mockImplementation(impl)
  }
}

function fetchOk(body) {
  return vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve(body) })
}

function waitForEvent(el, eventName) {
  return new Promise((resolve) => el.addEventListener(eventName, resolve, { once: true }))
}

function lastMapInstance() {
  return InteractiveMap.mock.instances.at(-1)
}

// The interact plugin only subscribes to this from a React effect, well after
// EVENT_READY — tests that expect a selection to land have to stand that in.
function attachInteractListener() {
  lastMapInstance().on(SELECT_FEATURE_EVENT, () => {})
}

function emitSelectionChange(selectedFeatures) {
  lastMapInstance()._emit('interact:selectionchange', {
    selectedFeatures,
    selectedMarkers: [],
    contiguous: false
  })
}

async function mountElement(attrs = {}) {
  const el = document.createElement('parcel-map')
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, v)
  }
  document.body.appendChild(el)
  return el
}

async function mountReady(attrs = {}, body = PARCELS_RESPONSE) {
  global.fetch = fetchOk(body)
  const el = await mountElement(attrs)
  await waitForEvent(el, EVENT_READY)
  return el
}

describe('parcel-map web component', () => {
  let ml

  beforeEach(async () => {
    await import('./index.js')
    ml = makeMlMap()
    stubInteractiveMap({ ml })
  })

  afterEach(() => {
    document.body.innerHTML = ''
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  describe('lifecycle', () => {
    it('does not call the interact API while a deferred map is still loading', async () => {
      // The real plugin starts as a descriptor; its API is attached asynchronously.
      const plugin = {}
      createInteractPlugin.mockReturnValueOnce(plugin)
      let resolveData
      global.fetch = vi.fn(
        () =>
          new Promise((resolve) => {
            resolveData = resolve
          })
      )
      const el = await mountElement({ 'defer-loading': '' })
      const ready = waitForEvent(el, EVENT_READY)
      el.removeAttribute('defer-loading')
      expect(() => el.clearSelection()).not.toThrow()

      plugin.enable = vi.fn()
      plugin.clear = vi.fn()
      resolveData({ ok: true, json: async () => PARCELS_RESPONSE })
      await ready
      el.clearSelection()
      expect(plugin.clear).toHaveBeenCalledTimes(1)
    })

    it('does not load a deferred map until the map view is activated', async () => {
      global.fetch = fetchOk(PARCELS_RESPONSE)
      const el = await mountElement({ 'defer-loading': '' })
      expect(InteractiveMap).not.toHaveBeenCalled()
      expect(global.fetch).not.toHaveBeenCalled()

      const ready = waitForEvent(el, EVENT_READY)
      el.removeAttribute('defer-loading')
      await ready
      expect(global.fetch).toHaveBeenCalledTimes(1)
      expect(InteractiveMap).toHaveBeenCalledTimes(1)

      el.setAttribute('defer-loading', '')
      el.removeAttribute('defer-loading')
      expect(global.fetch).toHaveBeenCalledTimes(1)
    })

    it('dispatches parcel-map:ready when map and data load successfully', async () => {
      const el = await mountReady()
      expect(el.querySelector('[role="alert"]')).toBeNull()
    })

    it('attaches modifier wheel zoom when ready and removes it on disconnect', async () => {
      const el = await mountReady()
      const canvas = ml.getCanvas()
      const container = ml.getCanvasContainer()
      const hint = el.querySelector('.parcel-map-wheel-hint')
      expect(hint).not.toBeNull()
      expect(hint.hidden).toBe(false)
      expect(hint.previousElementSibling.id).toMatch(/^parcel-map-/)
      expect(hint.previousElementSibling.classList.contains('parcel-map__canvas')).toBe(true)
      expect(hint.parentElement.style.getPropertyValue('--parcel-map-height')).toBe('500px')
      expect(container.contains(hint)).toBe(false)

      canvas.dispatchEvent(new window.WheelEvent('wheel', { bubbles: true, deltaY: 100, ctrlKey: true }))
      expect(ml.scrollZoom.enable).toHaveBeenCalledOnce()

      el.remove()
      expect(el.querySelector('.parcel-map-wheel-hint')).toBeNull()
      canvas.dispatchEvent(new window.WheelEvent('wheel', { bubbles: true, deltaY: 100, ctrlKey: true }))
      expect(ml.scrollZoom.enable).toHaveBeenCalledOnce()
    })

    it('requests parcel metadata for the enabled actions on the map page', async () => {
      await mountReady({ 'data-enabled-land-actions': 'CLIG3, CSAM3' })

      expect(global.fetch).toHaveBeenCalledWith('/api/map/parcels?enabledLandActions=CLIG3&enabledLandActions=CSAM3')
    })

    it('getLastEvent replays the ready event for a listener that attaches late', async () => {
      const el = await mountReady()
      const replayed = el.getLastEvent(EVENT_READY)
      expect(replayed).not.toBeNull()
      expect(replayed.detail.parcelIds).toEqual(PARCELS_RESPONSE.features.map((f) => f.id))
    })

    it('getLastEvent returns null for an event type that has not fired', async () => {
      const el = await mountReady()
      expect(el.getLastEvent(EVENT_ERROR)).toBeNull()
    })

    it('getLastEvent replays the error event when the map fails to load', async () => {
      global.fetch = vi.fn().mockResolvedValue({ ok: false })
      const el = await mountElement()
      await waitForEvent(el, EVENT_ERROR)
      const replayed = el.getLastEvent(EVENT_ERROR)
      expect(replayed).not.toBeNull()
      expect(replayed.detail.reason).toBe('unavailable')
    })

    it.each([
      ['fetch returns not-ok', () => vi.fn().mockResolvedValue({ ok: false }), 'unavailable'],
      ['fetch throws', () => vi.fn().mockRejectedValue(new Error('network')), 'unavailable'],
      ['InteractiveMap emits map:error', () => stubInteractiveMap({ mode: 'error' }), 'unavailable'],
      ['the API returns no parcels', () => fetchOk({ features: [], bbox: null }), 'no-parcels']
    ])('dispatches parcel-map:error when %s', async (_name, setup, reason) => {
      global.fetch = fetchOk(PARCELS_RESPONSE)
      // A setup that returns a fetch stub installs it; map:error returns nothing.
      global.fetch = setup() ?? global.fetch

      const e = await waitForEvent(await mountElement(), EVENT_ERROR)

      expect(e.detail.reason).toBe(reason)
    })

    it('reports an unexpected failure during initialisation as the map being unavailable', async () => {
      global.fetch = vi.fn().mockResolvedValue({ ok: true, json: () => Promise.reject(new Error('bad json')) })
      const el = await mountElement()

      const e = await waitForEvent(el, EVENT_ERROR)

      expect(e.detail.reason).toBe('unavailable')
      expect(el.querySelector('[role="alert"]')).not.toBeNull()
    })

    it('replaces the skeleton with an error overlay after an error', async () => {
      global.fetch = vi.fn().mockResolvedValue({ ok: false })
      const el = await mountElement()
      await waitForEvent(el, EVENT_ERROR)

      expect(el.querySelector('[role="status"]')).toBeNull()
      expect(el.querySelector('[role="alert"]')).not.toBeNull()
      expect(el.querySelectorAll('div').length).toBe(1)
    })

    it('removes skeleton once ready', async () => {
      const el = await mountReady()
      expect(el.querySelector(`[aria-label="${MSG_LOADING}"]`)).toBeNull()
    })

    it('dispatches parcel-map:ready exactly once after a disconnect-while-loading then reconnect', async () => {
      global.fetch = fetchOk(PARCELS_RESPONSE)
      stubInteractiveMap({ mode: 'none', once: true })

      const el = await mountElement()
      el.remove() // disconnect mid-load must not leave a load in flight

      let readyCount = 0
      el.addEventListener(EVENT_READY, () => {
        readyCount++
      })
      document.body.appendChild(el) // reconnect → fresh load, second instance auto-readies

      await waitForEvent(el, EVENT_READY)
      await Promise.resolve()
      await Promise.resolve()
      expect(readyCount).toBe(1)
    })

    it('does not show the error overlay when maplibre emits an error after ready', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const el = await mountReady()

      ml._emit('error', new Error('basemap tile 404'))
      await Promise.resolve()

      expect(el.querySelector('[role="alert"]')).toBeNull()
    })

    it('removes every maplibre listener it added on teardown', async () => {
      const el = await mountReady()

      expect(ml.on.mock.calls.length).toBeGreaterThan(0)
      el.remove() // disconnect → teardown
      expect(ml.off).toHaveBeenCalledTimes(ml.on.mock.calls.length)
    })

    describe('load timeout', () => {
      beforeEach(() => {
        vi.useFakeTimers()
        vi.spyOn(console, 'error').mockImplementation(() => {})
        global.fetch = fetchOk(PARCELS_RESPONSE)
      })

      afterEach(() => {
        vi.useRealTimers()
      })

      it('dispatches an unavailable error when the map load times out', async () => {
        stubInteractiveMap({ mode: 'none', once: true })

        const el = await mountElement()
        const errorEvent = waitForEvent(el, EVENT_ERROR)
        await vi.advanceTimersByTimeAsync(10000)

        expect((await errorEvent).detail.reason).toBe('unavailable')
      })

      it('clears the load timeout when InteractiveMap emits map:error', async () => {
        stubInteractiveMap({ mode: 'error' })

        const el = await mountElement()
        await waitForEvent(el, EVENT_ERROR)

        expect(vi.getTimerCount()).toBe(0)
      })
    })
  })

  describe('map container', () => {
    it('publishes the map height as a CSS variable, so the search results list can be sized to it', async () => {
      global.fetch = fetchOk(PARCELS_RESPONSE)
      const el = await mountElement({ style: 'height:640px' })

      expect(el.querySelector('.parcel-map__wrapper').style.getPropertyValue('--parcel-map-height')).toBe('640px')
    })

    it('falls back to the default height when the element has none', async () => {
      global.fetch = fetchOk(PARCELS_RESPONSE)
      const el = await mountElement()

      expect(el.querySelector('.parcel-map__wrapper').style.getPropertyValue('--parcel-map-height')).toBe('500px')
    })
  })

  describe('inside the page form', () => {
    /** Mounts the map inside a form with a Continue button, as on the parcel page. */
    async function mountInForm() {
      global.fetch = fetchOk(PARCELS_RESPONSE)
      const form = document.createElement('form')
      const el = document.createElement('parcel-map')
      const continueButton = document.createElement('button')
      form.append(el, continueButton)
      document.body.appendChild(form)
      await waitForEvent(el, EVENT_READY)
      return { form, el, continueButton }
    }

    it('stops a vendor button without a type, such as a map style choice, from being a submit button', async () => {
      const { el } = await mountInForm()
      const styleButton = document.createElement('button')
      el.querySelector('.parcel-map__canvas').appendChild(styleButton)

      await vi.waitFor(() => expect(styleButton.type).toBe('button'))
    })

    it('leaves the page’s own Continue button as the one Enter activates', async () => {
      const { form, el, continueButton } = await mountInForm()
      const crossHair = document.createElement('button')
      el.querySelector('.parcel-map__canvas').appendChild(crossHair)

      await vi.waitFor(() => expect(form.querySelector('button:not([type="button"])')).toBe(continueButton))
      expect(continueButton.type).toBe('submit')
    })

    it('leaves the map search form’s own submit button working', async () => {
      const { el } = await mountInForm()
      const searchForm = document.createElement('form')
      const searchButton = document.createElement('button')
      searchButton.setAttribute('type', 'submit')
      const marker = document.createElement('button')
      searchForm.append(searchButton)
      el.querySelector('.parcel-map__canvas').append(searchForm, marker)
      const onSubmit = vi.fn((event) => event.preventDefault())
      searchForm.addEventListener('submit', onSubmit)
      await vi.waitFor(() => expect(marker.type).toBe('button'))

      searchButton.click()

      expect(onSubmit).toHaveBeenCalledTimes(1)
    })

    it('stops watching once the map is removed', async () => {
      const { el } = await mountInForm()
      el.remove()
      const button = document.createElement('button')
      el.appendChild(button)
      await Promise.resolve()

      expect(button.type).toBe('submit')
    })
  })

  describe('map size changes', () => {
    it('regroups the parcel badges', async () => {
      const labelSource = { setData: vi.fn(), setClusterOptions: vi.fn().mockResolvedValue(undefined) }
      ml.getSource.mockImplementation((id) => (id === 'parcels-labels' ? labelSource : null))
      await mountReady()

      lastMapInstance()._emit('map:sizechange')

      expect(labelSource.setClusterOptions).toHaveBeenCalledWith({ cluster: true, clusterRadius: 85 })
    })
  })

  describe('basemap style changes', () => {
    it('re-adds the parcel layers, labels and selection highlight the new style dropped', async () => {
      const labelSource = { setData: vi.fn() }
      ml.getSource.mockImplementation((id) => (id === 'parcels-labels' ? labelSource : null))
      await mountReady()
      emitSelectionChange([{ featureId: 'SD7148-9160' }])
      ml.addSource.mockClear()
      ml.addLayer.mockClear()
      ml.setPaintProperty.mockClear()
      labelSource.setData.mockClear()

      lastMapInstance()._emit('map:stylechange')

      expect(ml.addSource).toHaveBeenCalledWith('parcels', expect.objectContaining({ type: 'vector' }))
      expect(ml.addLayer.mock.calls.map(([layer]) => layer.id)).toEqual(
        expect.arrayContaining([LAYER_ID_FILL, LAYER_ID_OUTLINE, LAYER_ID_LABEL])
      )
      expect(labelSource.setData).toHaveBeenCalledWith(expect.objectContaining({ type: 'FeatureCollection' }))
      expect(ml.setPaintProperty).toHaveBeenCalledWith(LAYER_ID_FILL, 'fill-opacity', [
        'match',
        ['get', 'id'],
        ['SD7148-9160'],
        0.5,
        0.2
      ])
    })

    it('leaves the layers alone when the style change kept them', async () => {
      await mountReady()
      ml.getSource.mockReturnValue({ setData: vi.fn() })
      ml.addSource.mockClear()

      lastMapInstance()._emit('map:stylechange')

      expect(ml.addSource).not.toHaveBeenCalled()
    })

    it('stops restoring the layers once the map is torn down', async () => {
      const el = await mountReady()
      const map = lastMapInstance()
      map.off = vi.fn((event, cb) => {
        map._handlers[event] = (map._handlers[event] ?? []).filter((fn) => fn !== cb)
      })
      el.remove()
      ml.addSource.mockClear()

      map._emit('map:stylechange')

      expect(map.off).toHaveBeenCalledWith('map:stylechange', expect.any(Function))
      expect(ml.addSource).not.toHaveBeenCalled()
    })
  })

  describe('InteractiveMap options', () => {
    it('uses OS min zoom 7, no URL sync, and an accessible mapLabel', async () => {
      await mountReady()

      const [, options] = InteractiveMap.mock.calls.at(-1)
      expect(options.minZoom).toBe(7)
      expect(options.cooperativeGestures).toBe(true)
      expect(options.urlPosition).toBe('none')
      expect(options.mapLabel).toEqual(expect.stringContaining('land parcels'))
    })

    it('offers the OS basemap styles, and a key, in place of a fixed map style', async () => {
      await mountReady()

      const [containerId, options] = InteractiveMap.mock.calls.at(-1)
      expect(options.mapStyle).toBeUndefined()
      expect(options.plugins.map((plugin) => plugin.id)).toEqual(expect.arrayContaining(['mapStyles', 'parcelMapKey']))
      const stylesPlugin = options.plugins.find((plugin) => plugin.id === 'mapStyles')
      expect(stylesPlugin.mapStyles.map((style) => style.url)).toEqual([
        '/api/map/os-basemap?style=outdoor',
        '/api/map/os-basemap?style=dark',
        '/api/map/os-basemap?style=black-white'
      ])
      // Stable, so the vendor's remembered style and size apply on every visit.
      expect(containerId).toBe('parcel-map-canvas')
    })

    it.each([
      ['desktop', false, 1280, true, 'Hold the Ctrl key and scroll to zoom'],
      ['narrow desktop', false, 320, true, 'Hold the Ctrl key and scroll to zoom'],
      ['touch phone', true, 320, false, 'Use two fingers to move or zoom'],
      ['wide touch tablet', true, 1280, false, 'Use two fingers to move or zoom']
    ])('sets the initial controls and helper text for %s', async (_device, touch, width, expanded, message) => {
      vi.stubGlobal(
        'matchMedia',
        vi.fn(() => ({ matches: touch, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
      )
      vi.stubGlobal('innerWidth', width)
      vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32')
      const el = await mountReady()
      const map = lastMapInstance()
      map._emit('app:ready')

      expect(window.matchMedia).toHaveBeenCalledWith('(pointer: coarse)')
      expect(map.toggleButtonState).toHaveBeenCalledExactlyOnceWith('mapControls', 'expanded', expanded)
      expect(el.querySelector('.parcel-map-wheel-hint').textContent).toBe(message)
    })
  })

  describe('data fetching', () => {
    it('adds vector tile source when parcels are returned', async () => {
      await mountReady()
      expect(ml.addSource).toHaveBeenCalledWith('parcels', expect.objectContaining({ type: 'vector' }))
    })
  })

  describe('_addParcelsToMap', () => {
    it('calls fitBounds when bbox is present', async () => {
      await mountReady()
      expect(ml.fitBounds).toHaveBeenCalledWith(
        [
          [-2.5, 51.4],
          [-2.3, 51.6]
        ],
        expect.objectContaining({ padding: 40, animate: false })
      )
    })

    it('does not call fitBounds when bbox is null', async () => {
      await mountReady({}, { ...PARCELS_RESPONSE, bbox: null })
      expect(ml.fitBounds).not.toHaveBeenCalled()
    })

    it('adds fill, outline, label and cluster-badge layers', async () => {
      await mountReady()
      const layerIds = ml.addLayer.mock.calls.map((c) => c[0].id)
      expect(layerIds).toContain(LAYER_ID_FILL)
      expect(layerIds).toContain(LAYER_ID_OUTLINE)
      expect(layerIds).toContain(LAYER_ID_LABEL)
      expect(layerIds).toContain('parcels-label-cluster')
      expect(layerIds).toContain('parcels-label-cluster-count')
    })

    it('clusters the label source so labels too close together group into a count badge', async () => {
      await mountReady()
      const [, labelSourceSpec] = ml.addSource.mock.calls.find((c) => c[0] === 'parcels-labels')
      expect(labelSourceSpec).toMatchObject({ type: 'geojson', cluster: true })
    })

    it('resolves PARCEL_TILES_URL against location.origin', async () => {
      await mountReady()
      const [, sourceSpec] = ml.addSource.mock.calls[0]
      expect(sourceSpec.tiles[0]).toBe(`${globalThis.location.origin}/api/map/parcel-tiles/{z}/{x}/{y}`)
    })

    it('promotes the compound id so a parcel split across tiles renders once, not twice', async () => {
      await mountReady()
      const [, sourceSpec] = ml.addSource.mock.calls[0]
      expect(sourceSpec.promoteId).toBe('id')
    })
  })

  describe('interact plugin configuration', () => {
    it('creates the plugin for feature selection on the fill layer with compound id property', async () => {
      await mountReady()

      expect(createInteractPlugin).toHaveBeenCalledWith(
        expect.objectContaining({
          interactionModes: ['selectFeature'],
          multiSelect: false,
          deselectOnClickOutside: false,
          layers: [expect.objectContaining({ layerId: LAYER_ID_FILL, idProperty: 'id', labelProperty: 'id' })]
        })
      )
    })

    it('passes the plugin to the InteractiveMap constructor', async () => {
      await mountReady()

      const pluginInstance = createInteractPlugin.mock.results.at(-1).value
      const [, options] = InteractiveMap.mock.calls.at(-1)
      expect(options.plugins).toContain(pluginInstance)
    })

    it('adds the parcel search plugin, without a result marker, alongside it', async () => {
      await mountReady()

      const searchInstance = createSearchPlugin.mock.results.at(-1).value
      const [, options] = InteractiveMap.mock.calls.at(-1)
      expect(options.plugins).toContain(searchInstance)
      expect(createSearchPlugin).toHaveBeenCalledWith(
        expect.objectContaining({
          showMarker: false,
          noResultsMessage: 'No matching land parcels',
          searchErrorMessage: 'Search is unavailable',
          customDatasets: [expect.objectContaining({ name: 'parcels' })]
        })
      )
    })

    it('enables the plugin once parcels are on the map', async () => {
      await mountReady()

      const pluginInstance = createInteractPlugin.mock.results.at(-1).value
      expect(pluginInstance.enable).toHaveBeenCalled()
    })

    it('does not enable the plugin when the user has no parcels', async () => {
      global.fetch = fetchOk({ features: [], bbox: null })
      const el = await mountElement()
      await waitForEvent(el, EVENT_ERROR)

      const pluginInstance = createInteractPlugin.mock.results.at(-1).value
      expect(pluginInstance.enable).not.toHaveBeenCalled()
    })

    it('creates the plugin with multiSelect when the attribute is set', async () => {
      await mountReady({ 'multi-select': 'true' })

      expect(createInteractPlugin).toHaveBeenCalledWith(expect.objectContaining({ multiSelect: true }))
    })
  })

  describe('selection bridge', () => {
    it('dispatches parcel-map:selection with the plugin-selected parcel IDs, sourced from the map', async () => {
      const el = await mountReady()

      const selectionEvent = waitForEvent(el, EVENT_SELECTION)
      emitSelectionChange([{ featureId: 'SD7148-9160' }])
      const e = await selectionEvent
      expect(e.detail.selectedParcels.map((p) => p.id)).toEqual(['SD7148-9160'])
      expect(e.detail.source).toBe(SELECTION_SOURCE_MAP)
    })

    it('tags the selection event with the source selectParcels() was given, for that selection only', async () => {
      const el = await mountReady()
      attachInteractListener()

      const fromSearch = waitForEvent(el, EVENT_SELECTION)
      el.selectParcels(['SD7148-9160'], { source: SELECTION_SOURCE_SEARCH })
      await vi.waitFor(() => expect(lastMapInstance().emit).toHaveBeenCalled())
      emitSelectionChange([{ featureId: 'SD7148-9160' }])
      expect((await fromSearch).detail.source).toBe(SELECTION_SOURCE_SEARCH)

      const fromMap = waitForEvent(el, EVENT_SELECTION)
      emitSelectionChange([{ featureId: 'SD7148-9161' }])
      expect((await fromMap).detail.source).toBe(SELECTION_SOURCE_MAP)
    })

    it('selects the parcel picked from the search box without touching the page scroll', async () => {
      await mountReady()
      attachInteractListener()
      globalThis.scrollTo = vi.fn()

      lastMapInstance()._emit('search:match', { id: 'SD7148-9160' })

      await vi.waitFor(() =>
        expect(lastMapInstance().emit).toHaveBeenCalledWith(
          SELECT_FEATURE_EVENT,
          expect.objectContaining({ featureId: 'SD7148-9160' })
        )
      )
      expect(globalThis.scrollTo).not.toHaveBeenCalled()
    })

    it('dispatches selectedParcels with the feature id and properties', async () => {
      const el = await mountReady()

      const selectionEvent = waitForEvent(el, EVENT_SELECTION)
      emitSelectionChange([
        { featureId: 'SD7148-9160', properties: { areaHa: 1.5, sheet_id: 'SD7148', parcel_id: '9160' } }
      ])
      const e = await selectionEvent
      expect(e.detail.selectedParcels).toEqual([
        { id: 'SD7148-9160', areaHa: 1.5, sheet_id: 'SD7148', parcel_id: '9160' }
      ])
    })

    it('dispatches an empty selection when multi-select clears it', async () => {
      const el = await mountReady({ 'multi-select': 'true' })

      const first = waitForEvent(el, EVENT_SELECTION)
      emitSelectionChange([{ featureId: 'SD7148-9160' }, { featureId: 'SD7148-9161' }])
      await first

      const cleared = waitForEvent(el, EVENT_SELECTION)
      emitSelectionChange([])
      const e = await cleared
      expect(e.detail.selectedParcels).toEqual([])
    })

    it('re-selects the same parcel instead of dispatching empty when a single selection toggles off', async () => {
      const el = await mountReady()

      const first = waitForEvent(el, EVENT_SELECTION)
      emitSelectionChange([{ featureId: 'SD7148-9160', properties: { areaHa: 1.5 } }])
      await first

      // The vendor plugin toggles a re-clicked single selection off; the relay
      // should put it straight back rather than let this page-level event fire.
      let sawEmptySelection = false
      el.addEventListener(EVENT_SELECTION, (e) => {
        sawEmptySelection = sawEmptySelection || e.detail.selectedParcels.length === 0
      })
      emitSelectionChange([])

      expect(sawEmptySelection).toBe(false)
      expect(lastMapInstance().emit).toHaveBeenCalledWith(
        'interact:selectFeature',
        expect.objectContaining({ featureId: 'SD7148-9160', properties: { areaHa: 1.5 } })
      )
    })

    it('clears a single selection via clearSelection() without re-asserting it', async () => {
      const el = await mountReady()

      const first = waitForEvent(el, EVENT_SELECTION)
      emitSelectionChange([{ featureId: 'SD7148-9160' }])
      await first

      const cleared = waitForEvent(el, EVENT_SELECTION)
      el.clearSelection()
      emitSelectionChange([])
      const e = await cleared
      expect(e.detail.selectedParcels).toEqual([])
    })

    it('dispatches all selected IDs in multi-select', async () => {
      const el = await mountReady({ 'multi-select': 'true' })

      const selectionEvent = waitForEvent(el, EVENT_SELECTION)
      emitSelectionChange([{ featureId: 'SD7148-9160' }, { featureId: 'SD7148-9161' }])
      const e = await selectionEvent
      expect(e.detail.selectedParcels.map((p) => p.id)).toEqual(['SD7148-9160', 'SD7148-9161'])
    })

    it('calls setPaintProperty to highlight selected parcels', async () => {
      const el = await mountReady()

      const first = waitForEvent(el, EVENT_SELECTION)
      emitSelectionChange([{ featureId: 'SD7148-9160' }])
      await first

      expect(ml.setPaintProperty).toHaveBeenCalledWith(LAYER_ID_FILL, 'fill-opacity', expect.arrayContaining(['match']))
    })

    it('restores added and inspected parcel styling after the basemap style changes', async () => {
      const el = await mountReady({ 'multi-select': 'true' })
      el.highlightSelection(['SD7148-9160'])
      el.highlightInspection('SD7148-9160')
      ml.addLayer.mockClear()
      ml.setPaintProperty.mockClear()

      lastMapInstance()._emit('map:stylechange')

      expect(ml.addLayer).toHaveBeenCalledWith(
        expect.objectContaining({ id: LAYER_ID_FILL, paint: expect.objectContaining({ 'fill-color': '#1d70b8' }) })
      )
      expect(ml.setPaintProperty).toHaveBeenCalledWith(
        LAYER_ID_FILL,
        'fill-color',
        expect.arrayContaining(['case', ['==', ['get', 'id'], 'SD7148-9160'], '#ffdd00'])
      )
      expect(ml.setPaintProperty).toHaveBeenCalledWith(LAYER_ID_OUTLINE, 'line-color', expect.anything())
    })

    it('keeps added parcels highlighted while another parcel is inspected or its inspection is cleared', async () => {
      const el = await mountReady({ 'multi-select': 'true' })
      const added = ['SD7148-9160', 'SD7148-9161']
      el.highlightSelection(added)
      expect(ml.setPaintProperty).toHaveBeenCalledWith(LAYER_ID_OUTLINE, 'line-color', [
        'match',
        ['get', 'id'],
        added,
        '#003078',
        '#1d70b8'
      ])
      expect(ml.setPaintProperty).toHaveBeenLastCalledWith(
        LAYER_ID_FILL,
        'fill-opacity',
        expect.arrayContaining([added])
      )

      ml.setPaintProperty.mockClear()
      emitSelectionChange([{ featureId: 'SD7148-9162' }])
      emitSelectionChange([])
      expect(ml.setPaintProperty).not.toHaveBeenCalled()
    })

    it('uses the same base colour before adding and after removing a parcel in multi-select', async () => {
      const el = await mountReady({ 'multi-select': 'true' })
      expect(ml.addLayer).toHaveBeenCalledWith(
        expect.objectContaining({ id: LAYER_ID_FILL, paint: expect.objectContaining({ 'fill-color': '#1d70b8' }) })
      )

      el.highlightSelection(['SD7148-9160'])
      el.highlightSelection([])
      expect(ml.setPaintProperty).toHaveBeenCalledWith(LAYER_ID_OUTLINE, 'line-color', '#1d70b8')
      expect(ml.setPaintProperty.mock.calls.filter(([, property]) => property === 'fill-color').at(-1)).toEqual([
        LAYER_ID_FILL,
        'fill-color',
        '#1d70b8'
      ])
    })

    it('uses yellow fill and a black outline when inspecting an added parcel', async () => {
      const el = await mountReady({ 'multi-select': 'true' })
      const inspected = 'SD7148-9161'
      const added = ['SD7148-9160', inspected]
      el.highlightSelection(added)
      el.highlightInspection(inspected)
      expect(ml.setLayoutProperty).toHaveBeenLastCalledWith(LAYER_ID_OUTLINE, 'line-sort-key', [
        'case',
        ['==', ['get', 'id'], inspected],
        1,
        0
      ])

      expect(ml.setPaintProperty).toHaveBeenCalledWith(
        LAYER_ID_FILL,
        'fill-color',
        expect.arrayContaining(['case', ['==', ['get', 'id'], inspected], '#ffdd00'])
      )
      expect(ml.setPaintProperty).toHaveBeenLastCalledWith(
        LAYER_ID_FILL,
        'fill-opacity',
        expect.arrayContaining([1, expect.arrayContaining([added])])
      )
      expect(ml.setPaintProperty).toHaveBeenCalledWith(LAYER_ID_OUTLINE, 'line-color', [
        'case',
        ['==', ['get', 'id'], inspected],
        '#000000',
        ['match', ['get', 'id'], added, '#003078', '#1d70b8']
      ])

      ml.setPaintProperty.mockClear()
      el.highlightInspection()
      expect(ml.setLayoutProperty).toHaveBeenLastCalledWith(LAYER_ID_OUTLINE, 'line-sort-key', 0)
      expect(ml.setPaintProperty).toHaveBeenCalledWith(LAYER_ID_FILL, 'fill-color', '#1d70b8')
      expect(ml.setPaintProperty).toHaveBeenCalledWith(LAYER_ID_OUTLINE, 'line-color', [
        'match',
        ['get', 'id'],
        added,
        '#003078',
        '#1d70b8'
      ])
      expect(ml.setPaintProperty).toHaveBeenLastCalledWith(
        LAYER_ID_FILL,
        'fill-opacity',
        expect.arrayContaining(['match', added])
      )
    })

    it('selectParcels() emits an interact selection carrying the parcel properties', async () => {
      const el = await mountReady()
      attachInteractListener()

      el.selectParcels(['SD7148-9160'])

      expect(lastMapInstance().emit).toHaveBeenCalledWith(SELECT_FEATURE_EVENT, {
        featureId: 'SD7148-9160',
        layerId: LAYER_ID_FILL,
        idProperty: PARCEL_ID_PROPERTY,
        properties: expect.objectContaining({ id: 'SD7148-9160', areaHa: 2.5 })
      })
    })

    it('selectParcels() ignores ids the map does not know about', async () => {
      const el = await mountReady()
      attachInteractListener()

      el.selectParcels(['XX0000-0000'])

      expect(lastMapInstance().emit).not.toHaveBeenCalled()
    })

    it('selectParcels() takes only the first id in single-select', async () => {
      const el = await mountReady()
      attachInteractListener()

      el.selectParcels(['SD7148-9160', 'SD7148-9161'])

      expect(lastMapInstance().emit).toHaveBeenCalledTimes(1)
    })

    it('selectParcels() selects every known id in multi-select', async () => {
      const el = await mountReady({ 'multi-select': 'true' })
      attachInteractListener()

      el.selectParcels(['SD7148-9160', 'SD7148-9161'])

      expect(lastMapInstance().emit).toHaveBeenCalledTimes(2)
    })

    it('selectParcels() leaves a parcel that is already selected alone, so a search pick does not toggle it off', async () => {
      const el = await mountReady({ 'multi-select': 'true' })
      attachInteractListener()
      emitSelectionChange([{ featureId: 'SD7148-9160' }])

      el.selectParcels(['SD7148-9160', 'SD7148-9161'], { source: SELECTION_SOURCE_SEARCH })

      expect(lastMapInstance().emit).toHaveBeenCalledTimes(1)
      expect(lastMapInstance().emit).toHaveBeenCalledWith(
        SELECT_FEATURE_EVENT,
        expect.objectContaining({ featureId: 'SD7148-9161' })
      )
    })

    it('selectParcels() emits once for a repeated id in multi-select', async () => {
      const el = await mountReady({ 'multi-select': 'true' })
      attachInteractListener()

      el.selectParcels(['SD7148-9160', 'SD7148-9160'])

      expect(lastMapInstance().emit).toHaveBeenCalledTimes(1)
    })

    it('selectParcels() is a no-op before the map is ready', async () => {
      global.fetch = fetchOk(PARCELS_RESPONSE)
      const el = await mountElement()

      expect(() => el.selectParcels(['SD7148-9160'])).not.toThrow()
      expect(lastMapInstance().emit).not.toHaveBeenCalled()
    })

    describe('selectParcels() waiting for the interact plugin', () => {
      let el

      beforeEach(async () => {
        el = await mountReady()
        vi.useFakeTimers()
      })

      afterEach(() => {
        vi.useRealTimers()
      })

      it('holds the emit until the plugin subscribes', () => {
        // Mirrors the real timing: the plugin's React effect has not run yet, so
        // an emit now would be dropped by the event bus.
        el.selectParcels(['SD7148-9160'])
        expect(lastMapInstance().emit).not.toHaveBeenCalled()

        attachInteractListener()
        vi.advanceTimersByTime(SELECT_LISTENER_POLL_MS)

        expect(lastMapInstance().emit).toHaveBeenCalledWith(SELECT_FEATURE_EVENT, expect.anything())
      })

      it('emits anyway once the wait runs out', () => {
        el.selectParcels(['SD7148-9160'])
        vi.advanceTimersByTime(SELECT_LISTENER_POLL_MS * SELECT_LISTENER_MAX_POLLS)

        expect(lastMapInstance().emit).toHaveBeenCalledWith(SELECT_FEATURE_EVENT, expect.anything())
      })

      it('does not leave a search source armed when the plugin never subscribed', async () => {
        el.selectParcels(['SD7148-9160'], { source: SELECTION_SOURCE_SEARCH })
        vi.advanceTimersByTime(SELECT_LISTENER_POLL_MS * SELECT_LISTENER_MAX_POLLS)

        const fromMap = waitForEvent(el, EVENT_SELECTION)
        emitSelectionChange([{ featureId: 'SD7148-9161' }])
        expect((await fromMap).detail.source).toBe(SELECTION_SOURCE_MAP)
      })

      it('stops waiting when the element is torn down', () => {
        el.selectParcels(['SD7148-9160'])
        el.remove()
        attachInteractListener()
        vi.advanceTimersByTime(SELECT_LISTENER_POLL_MS * SELECT_LISTENER_MAX_POLLS)

        expect(lastMapInstance().emit).not.toHaveBeenCalled()
      })

      it('replaces a pending selection with the latest list selection', () => {
        el.selectParcels(['SD7148-9160'])
        el.selectParcels(['SD7148-9161'])
        attachInteractListener()
        vi.advanceTimersByTime(SELECT_LISTENER_POLL_MS * SELECT_LISTENER_MAX_POLLS)
        expect(lastMapInstance().emit).toHaveBeenCalledExactlyOnceWith(
          SELECT_FEATURE_EVENT,
          expect.objectContaining({ featureId: 'SD7148-9161' })
        )
      })

      it('cancels a pending selection when the user clears it', () => {
        el.selectParcels(['SD7148-9160'])
        el.clearSelection()
        attachInteractListener()
        vi.advanceTimersByTime(SELECT_LISTENER_POLL_MS * SELECT_LISTENER_MAX_POLLS)
        expect(lastMapInstance().emit).not.toHaveBeenCalled()
      })
    })

    it('does not show a parcel tooltip on hover in multi-select', async () => {
      const el = await mountReady({ 'multi-select': 'true' })

      ml._emitLayer('mousemove', LAYER_ID_FILL, {
        features: [makeFeature('SD7148', '9160')],
        lngLat: { lng: 0, lat: 0 }
      })

      expect(el.querySelector('[role="tooltip"]')).toBeNull()
    })

    it('hides the tooltip when the selection is cleared', async () => {
      const el = await mountReady()

      // Show the tooltip via a parcel hover first
      ml._emitLayer('mousemove', LAYER_ID_FILL, {
        features: [makeFeature('SD7148', '9160')],
        lngLat: { lng: 0, lat: 0 }
      })
      const tooltip = el.querySelector('[role="tooltip"]')
      expect(tooltip.hidden).toBe(false)

      const cleared = waitForEvent(el, EVENT_SELECTION)
      emitSelectionChange([{ featureId: 'SD7148-9160' }])
      el.clearSelection()
      emitSelectionChange([])
      await cleared

      expect(tooltip.hidden).toBe(true)
    })
  })

  describe('focusParcel', () => {
    const id = 'SD7148-9160'
    const bbox = { minLng: -3, minLat: 54, maxLng: -2, maxLat: 55 }

    it.each([
      ['beside the card', 800, 350, 200, { left: 390, top: 40 }],
      ['below the card', 320, 280, 200, { left: 40, top: 240 }],
      ['centred when neither side has room', 320, 280, 470, { left: 40, top: 40 }]
    ])('fits the parcel %s', async (_name, width, cardRight, cardBottom, expectedPadding) => {
      const el = await mountReady()
      const card = document.createElement('section')
      ml.getContainer().getBoundingClientRect = () => ({ left: 0, top: 0, right: width, bottom: 500, width })
      card.getBoundingClientRect = () => ({ right: cardRight, bottom: cardBottom, width: cardRight })
      const camera = { center: [-2.5, 54.5], zoom: 16 }
      ml.cameraForBounds.mockReturnValue(camera)
      global.fetch = fetchOk({ bbox })
      const { signal } = new AbortController()

      await el.focusParcel(id, card, signal)

      expect(global.fetch).toHaveBeenCalledWith(expect.stringContaining(id), { signal })
      expect(ml.cameraForBounds).toHaveBeenCalledWith(
        [
          [-3, 54],
          [-2, 55]
        ],
        { padding: { right: 40, bottom: 40, ...expectedPadding }, maxZoom: 18 }
      )
      expect(ml.easeTo).toHaveBeenCalledWith(camera)
    })

    it('measures an enlarged map as it appears on the page', async () => {
      const el = await mountReady()
      const card = document.createElement('section')
      setMapScale(ml, 2)
      card.getBoundingClientRect = () => ({ right: 280, bottom: 200, width: 280 })
      global.fetch = fetchOk({ bbox })

      await el.focusParcel(id, card, new AbortController().signal)

      expect(ml.cameraForBounds).toHaveBeenCalledWith(expect.any(Array), {
        padding: { left: 160, right: 20, top: 20, bottom: 20 },
        maxZoom: 18
      })
    })

    it.each(['cancelled', 'disconnected', 'missing bounds', 'hidden map', 'hidden card', 'no camera'])(
      'leaves the camera alone when %s',
      async (condition) => {
        const el = await mountReady()
        const card = document.createElement('section')
        const request = new AbortController()
        ml.getContainer().getBoundingClientRect = () => ({
          left: 0,
          top: 0,
          right: 800,
          bottom: 500,
          width: condition === 'hidden map' ? 0 : 800
        })
        card.getBoundingClientRect = () => ({ right: 300, bottom: 200, width: condition === 'hidden card' ? 0 : 300 })
        global.fetch = vi.fn(async () => {
          if (condition === 'cancelled') {
            request.abort()
          }
          if (condition === 'disconnected') {
            el.remove()
          }
          return { ok: true, json: async () => (condition === 'missing bounds' ? {} : { bbox }) }
        })

        await el.focusParcel(id, card, request.signal)

        expect(ml.easeTo).not.toHaveBeenCalled()
        expect(ml.cameraForBounds).toHaveBeenCalledTimes(condition === 'no camera' ? 1 : 0)
      }
    )

    it('skips the lookup before the map is ready', async () => {
      const el = await mountElement({ 'defer-loading': '' })
      global.fetch = vi.fn()

      await el.focusParcel(id, document.createElement('section'), new AbortController().signal)

      expect(global.fetch).not.toHaveBeenCalled()
    })
  })

  it.each([
    [17, 15],
    [12, 11]
  ])('zooms out locally from %i to %i', async (currentZoom, expectedZoom) => {
    const el = await mountReady()
    ml.getZoom.mockReturnValue(currentZoom)

    el.zoomOutToParcelArea()

    expect(ml.easeTo).toHaveBeenLastCalledWith({ zoom: expectedZoom })
  })

  describe('focusParcels', () => {
    it('re-fits the viewport to the parcels bounding box', async () => {
      const el = await mountReady()
      ml.fitBounds.mockClear()

      el.focusParcels()

      expect(ml.fitBounds).toHaveBeenCalledWith(
        [
          [-2.5, 51.4],
          [-2.3, 51.6]
        ],
        expect.objectContaining({ animate: false })
      )
    })

    it('is a no-op before the map is ready', async () => {
      global.fetch = fetchOk(PARCELS_RESPONSE)
      const el = await mountElement()

      expect(() => el.focusParcels()).not.toThrow()
      expect(ml.fitBounds).not.toHaveBeenCalled()
    })

    it('is a no-op after the element is torn down', async () => {
      const el = await mountReady()
      el.remove()
      ml.fitBounds.mockClear()

      el.focusParcels()

      expect(ml.fitBounds).not.toHaveBeenCalled()
    })
  })

  describe('tooltip', () => {
    it('renders parcel ID and area in tooltip on hover', async () => {
      const el = await mountReady()

      ml._emitLayer('mousemove', LAYER_ID_FILL, {
        features: [makeFeature('SD7148', '9160')],
        lngLat: { lng: 0, lat: 0 }
      })

      const tooltip = el.querySelector('[role="tooltip"]')
      expect(tooltip).not.toBeNull()
      expect(tooltip.innerHTML).toContain('SD7148 9160')
      expect(tooltip.innerHTML).toContain('2.5000 ha')
      expect(tooltip.innerHTML).not.toContain('Available actions')
    })

    it('shows "Unknown" area when areaHa is null', async () => {
      const el = await mountReady()

      ml._emitLayer('mousemove', LAYER_ID_FILL, {
        features: [makeFeature('SD7148', '9161')],
        lngLat: { lng: 0, lat: 0 }
      })

      const tooltip = el.querySelector('[role="tooltip"]')
      expect(tooltip.innerHTML).toContain('Unknown')
    })
  })
})
