/* eslint-disable no-console */
// @ts-ignore — no type declarations shipped with this package
import InteractiveMap from '@defra/interactive-map'
// @ts-ignore — no type declarations shipped with this package
import maplibreProvider from '@defra/interactive-map/providers/maplibre'
// @ts-ignore — no type declarations shipped with this package
import createInteractPlugin from '@defra/interactive-map/plugins/interact'
import { withParcelMapProvider } from './helpers.js'
import { createParcelMapKeyPlugin } from './map-key.js'
import { createParcelMapStylesPlugin } from './map-styles.js'
import { attachWheelZoom } from './parcel-map-wheel-zoom.js'
import { createParcelSearchPlugin } from './search.js'
import {
  CANVAS_ID,
  CLASS_CANVAS,
  CLASS_WRAPPER,
  CSS_VAR_MAP_HEIGHT,
  EVENT_MAP_STYLE_CHANGE,
  MAP_LABEL,
  PARCEL_ID_PROPERTY,
  LAYER_ID_FILL,
  MAP_DEFAULT_HEIGHT,
  MAP_DEFAULT_CENTER,
  MAP_DEFAULT_ZOOM,
  MAP_MIN_ZOOM,
  MAP_LOAD_TIMEOUT_MS
} from './config.js'

/**
 * @import { Map as MLMap } from 'maplibre-gl'
 */

/**
 * Builds and inserts the map container alongside the loading skeleton.
 * @param {HTMLElement} host
 * @param {HTMLElement | null} skeleton
 */
function createMapContainer(host, skeleton) {
  const containerHeight = host.style.height || MAP_DEFAULT_HEIGHT
  const wrapper = document.createElement('div')
  wrapper.className = CLASS_WRAPPER
  wrapper.style.setProperty(CSS_VAR_MAP_HEIGHT, containerHeight)

  const mapEl = /** @type {HTMLDivElement} */ (document.createElement('div'))
  mapEl.id = CANVAS_ID
  mapEl.className = CLASS_CANVAS
  wrapper.appendChild(mapEl)

  if (skeleton) {
    skeleton.before(wrapper)
  } else {
    host.appendChild(wrapper)
  }

  return { containerHeight, wrapper, mapEl }
}

/**
 * Builds the map DOM, boots InteractiveMap with the interact, search, map
 * styles and map key plugins, and resolves the raw MapLibre instance once the
 * style is ready — or null on load failure or the load timeout.
 * @param {HTMLElement} host  the <parcel-map> element (DOM parent)
 * @param {{
 *   multiSelect: boolean,
 *   skeleton: HTMLElement | null,
 *   isLoading: () => boolean,
 *   cleanups: Array<() => void>
 * }} options
 * @returns {{
 *   mapEl: HTMLDivElement,
 *   mapInstance: InstanceType<typeof InteractiveMap>,
 *   interactPlugin: ReturnType<typeof createInteractPlugin>,
 *   ready: Promise<MLMap | null>
 * }}
 */
export function initMap(host, { multiSelect, skeleton, isLoading, cleanups }) {
  const touch = window.matchMedia?.('(pointer: coarse)').matches ?? false
  const { containerHeight, wrapper, mapEl } = createMapContainer(host, skeleton)

  // Handles feature selection accessibly: pointer clicks, a touch crosshair +
  // Select button, and a keyboard-navigable feature listbox.
  const interactPlugin = createInteractPlugin({
    interactionModes: ['selectFeature'],
    multiSelect,
    deselectOnClickOutside: false,
    layers: [
      {
        layerId: LAYER_ID_FILL,
        idProperty: PARCEL_ID_PROPERTY,
        labelProperty: PARCEL_ID_PROPERTY
      }
    ]
  })

  // map:ready gives us the raw MapLibre instance; map:stylechange is the
  // earliest point addSource/addLayer can safely be called.
  /** @type {MLMap | null} */
  let mlInstance = null

  const mapInstance = new InteractiveMap(mapEl.id, {
    behaviour: 'inline',
    mapLabel: MAP_LABEL,
    containerHeight,
    mapProvider: withParcelMapProvider(maplibreProvider()),
    plugins: [
      interactPlugin,
      createParcelSearchPlugin(),
      createParcelMapStylesPlugin(),
      createParcelMapKeyPlugin({ multiSelect })
    ],
    center: MAP_DEFAULT_CENTER,
    zoom: MAP_DEFAULT_ZOOM,
    minZoom: MAP_MIN_ZOOM,
    // Wheel zoom stays disabled until the modifier gate is attached on map:ready.
    scrollZoom: false,
    cooperativeGestures: true,
    urlPosition: 'none'
  })

  mapInstance.on('app:ready', () => {
    mapInstance.toggleButtonState('mapControls', 'expanded', !touch)
  })

  const ready = /** @type {Promise<MLMap | null>} */ (
    new Promise((resolve) => {
      const timeout = globalThis.setTimeout(() => resolve(null), MAP_LOAD_TIMEOUT_MS)

      mapInstance.on('map:error', (/** @type {unknown} */ err) => {
        console.error('[parcel-map] map failed to load', err)
        globalThis.clearTimeout(timeout)
        resolve(null)
      })

      mapInstance.on('map:ready', (/** @type {{ map: MLMap }} */ { map: m }) => {
        mlInstance = m
        attachWheelZoom(m, cleanups, wrapper, touch)
        const onError = (/** @type {unknown} */ err) => {
          console.error('[parcel-map] maplibre error', err)
          if (isLoading()) {
            globalThis.clearTimeout(timeout)
            resolve(null)
          }
        }
        m.on('error', onError)
        cleanups.push(() => m.off('error', onError))
      })
      mapInstance.on(EVENT_MAP_STYLE_CHANGE, () => {
        if (mlInstance && isLoading()) {
          globalThis.clearTimeout(timeout)
          resolve(mlInstance)
        }
      })
    })
  )

  return { mapEl, mapInstance, interactPlugin, ready }
}
