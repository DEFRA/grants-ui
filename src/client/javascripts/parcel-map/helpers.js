import {
  AREA_DECIMAL_PLACES,
  CLASS_OVERLAY,
  CLASS_OVERLAY_LABEL,
  CLASS_TOOLTIP_ROW,
  CLASS_TOOLTIP_TITLE,
  FILL_OPACITY_DEFAULT,
  FIT_BOUNDS_PADDING,
  LABEL_CLUSTER_COLOR,
  LABEL_CLUSTER_MAX_ZOOM,
  LABEL_CLUSTER_RADIUS,
  LABEL_CLUSTER_MEDIUM_MIN_COUNT,
  LABEL_CLUSTER_MEDIUM_RADIUS,
  LABEL_CLUSTER_LARGE_MIN_COUNT,
  LABEL_CLUSTER_LARGE_RADIUS,
  PARCEL_DETAIL_ZOOM,
  CLUSTER_EXPAND_MAX_ZOOM,
  LABEL_CLUSTER_TEXT_COLOR,
  LABEL_HALO_COLOR,
  LABEL_TEXT_COLOR,
  LAYER_ID_FILL,
  LAYER_ID_LABEL,
  LAYER_ID_LABEL_CLUSTER,
  LAYER_ID_LABEL_CLUSTER_COUNT,
  LAYER_ID_OUTLINE,
  LAYER_LINE_WIDTH,
  LAYER_TEXT_HALO_WIDTH,
  LAYER_TEXT_SIZE,
  MSG_LOADING,
  MSG_UNKNOWN_AREA,
  MSG_UNKNOWN_PARCEL,
  PARCEL_CLICK_TOLERANCE_PX,
  PARCEL_COLORS,
  PARCEL_ID_PROPERTY,
  PARCEL_TILES_URL,
  SEARCH_FIT_MAX_ZOOM,
  SOURCE_ID_PARCEL_LABELS,
  SOURCE_ID_PARCELS,
  TOOLTIP_FALLBACK_MAP_WIDTH,
  TOOLTIP_MAX_WIDTH,
  TOOLTIP_OFFSET_X,
  TOOLTIP_VERTICAL_OFFSET
} from './config.js'
import { formatParcelReference } from '../../../shared/format-parcel.js'
import { boundsToLngLatPairs } from './bounds.js'
import { getClusterRadius, getMapScale } from './map-scale.js'

/**
 * @import { MapGeoJSONFeature } from 'maplibre-gl'
 * @import { BBox } from './bounds.js'
 */

/**
 * @typedef {{ bounds?: BBox, sheet_id?: unknown, parcel_id?: unknown, areaHa?: unknown, actionCount?: unknown, [key: string]: unknown }} ParcelProperties
 * @typedef {{ id: string } & ParcelProperties} ParcelMeta
 * @typedef {Record<string, ParcelMeta>} MetaIndex
 */

/** @type {GeoJSON.FeatureCollection} */
const EMPTY_FEATURE_COLLECTION = { type: 'FeatureCollection', features: [] }

// Same PARCEL_ID_PROPERTY the interact plugin matches on, so label/colour/
// highlight logic can't disagree with what's selected.
/** @type {['get', string]} */
export const COMPOUND_ID_EXPR = ['get', PARCEL_ID_PROPERTY]

/**
 * Builds the fill and outline layer specs for the parcel vector-tile source.
 * `source-layer` is always `parcels` — the layer name inside the land-grants
 * vector tiles. Labels are a separate layer (see buildParcelLabelLayer) reading
 * from its own GeoJSON source, not this one.
 * @param {string | unknown[]} colorExpr  Solid colour or MapLibre expression
 */
export function buildParcelLayers(colorExpr) {
  const src = { source: SOURCE_ID_PARCELS, 'source-layer': SOURCE_ID_PARCELS }
  return {
    fill: {
      id: LAYER_ID_FILL,
      type: 'fill',
      minzoom: PARCEL_DETAIL_ZOOM,
      ...src,
      paint: {
        'fill-color': colorExpr,
        'fill-opacity': FILL_OPACITY_DEFAULT
      }
    },
    outline: {
      id: LAYER_ID_OUTLINE,
      type: 'line',
      minzoom: PARCEL_DETAIL_ZOOM,
      ...src,
      paint: {
        'line-color': colorExpr,
        'line-width': LAYER_LINE_WIDTH
      }
    }
  }
}

// Set by MapLibre's clustering on grouped points only — distinguishes a
// cluster badge from an individual parcel point.
/** @type {import('maplibre-gl').FilterSpecification} */
const IS_CLUSTER_FILTER = ['has', 'point_count']

/**
 * The parcel label symbol layer, reading from the deduplicated GeoJSON source
 * (see labels.js) rather than the vector tile source, which would
 * place one label per tile a parcel's geometry appears in. Filtered to
 * unclustered points — a clustered point gets the count badge instead (see
 * buildParcelLabelClusterLayers).
 * @returns {import('maplibre-gl').SymbolLayerSpecification}
 */
export function buildParcelLabelLayer() {
  // OS Maps sets no `glyphs` URL, so any font renders locally via MapLibre's
  // TinySDF fallback.
  const labelFont = 'Arial Regular'
  return /** @type {import('maplibre-gl').SymbolLayerSpecification} */ ({
    id: LAYER_ID_LABEL,
    minzoom: PARCEL_DETAIL_ZOOM,
    type: 'symbol',
    source: SOURCE_ID_PARCEL_LABELS,
    filter: /** @type {import('maplibre-gl').FilterSpecification} */ (['!', IS_CLUSTER_FILTER]),
    layout: {
      'text-field': ['get', 'label'],
      'text-font': [labelFont],
      'text-size': LAYER_TEXT_SIZE,
      'text-anchor': 'center'
    },
    paint: {
      'text-color': LABEL_TEXT_COLOR,
      'text-halo-color': LABEL_HALO_COLOR,
      'text-halo-width': LAYER_TEXT_HALO_WIDTH
    }
  })
}

/**
 * The clustered-parcels badge: a filled circle plus its count text, shown
 * below PARCEL_DETAIL_ZOOM. Unclustered points get a count of 1.
 * @returns {{ circle: import('maplibre-gl').CircleLayerSpecification, count: import('maplibre-gl').SymbolLayerSpecification }}
 */
export function buildParcelLabelClusterLayers() {
  const src = { source: SOURCE_ID_PARCEL_LABELS, maxzoom: PARCEL_DETAIL_ZOOM }
  return {
    circle: /** @type {import('maplibre-gl').CircleLayerSpecification} */ ({
      id: LAYER_ID_LABEL_CLUSTER,
      type: 'circle',
      ...src,
      paint: {
        'circle-color': LABEL_CLUSTER_COLOR,
        'circle-radius': [
          'step',
          ['coalesce', ['get', 'point_count'], 1],
          LABEL_CLUSTER_RADIUS,
          LABEL_CLUSTER_MEDIUM_MIN_COUNT,
          LABEL_CLUSTER_MEDIUM_RADIUS,
          LABEL_CLUSTER_LARGE_MIN_COUNT,
          LABEL_CLUSTER_LARGE_RADIUS
        ],
        'circle-stroke-width': 2,
        'circle-stroke-color': LABEL_HALO_COLOR
      }
    }),
    count: /** @type {import('maplibre-gl').SymbolLayerSpecification} */ ({
      id: LAYER_ID_LABEL_CLUSTER_COUNT,
      type: 'symbol',
      ...src,
      layout: {
        'text-field': ['to-string', ['coalesce', ['get', 'point_count'], 1]],
        'text-font': ['Arial Regular'],
        'text-size': LAYER_TEXT_SIZE,
        'text-allow-overlap': true,
        'text-ignore-placement': true
      },
      paint: {
        'text-color': LABEL_CLUSTER_TEXT_COLOR
      }
    })
  }
}

/**
 * Tailors the vendor map provider to the parcel map: hit-tests with a pixel
 * tolerance (small parcels are otherwise unclickable, and a cluster badge must
 * not also select the parcel behind it), and animates every fit, which the
 * vendor only does while MapLibre reports the style loaded.
 * Wrapped via `load()`: the library hands us a descriptor whose provider class
 * only exists once `load()` resolves.
 * @param {{ load: () => Promise<{ MapProvider: new (...args: never[]) => { map?: import('maplibre-gl').Map } }> }} descriptor
 */
export function withParcelMapProvider(descriptor) {
  const originalLoad = descriptor.load
  descriptor.load = async () => {
    const result = await originalLoad()
    class ParcelMapProvider extends result.MapProvider {
      /**
       * @param {{ x: number, y: number }} point
       * @param {{ radius?: number }} [options]
       */
      getFeaturesAtPoint(point, options) {
        if (this.map && this.map.getZoom() < PARCEL_DETAIL_ZOOM) {
          return []
        }
        if (
          this.map?.getLayer(LAYER_ID_LABEL_CLUSTER) &&
          this.map.queryRenderedFeatures([point.x, point.y], { layers: [LAYER_ID_LABEL_CLUSTER] }).length > 0
        ) {
          return []
        }
        // @ts-ignore — base method exists on the runtime provider
        const hits = super.getFeaturesAtPoint(point, options)
        if (hits.length > 0 || !this.map?.getLayer(LAYER_ID_FILL)) {
          return hits
        }
        const r = PARCEL_CLICK_TOLERANCE_PX
        const rendered = this.map.queryRenderedFeatures(
          [
            [point.x - r, point.y - r],
            [point.x + r, point.y + r]
          ],
          { layers: [LAYER_ID_FILL] }
        )
        return nearestFeatureToPoint(this.map, point, rendered)
      }

      /** @param {unknown} bounds  `[minLng, minLat, maxLng, maxLat]`, or null for a search result (framed by attachParcelSearch) */
      fitToBounds(bounds) {
        if (bounds === null) {
          return undefined
        }
        if (!this.map || !Array.isArray(bounds) || bounds.length !== 4) {
          // @ts-ignore — base method exists on the runtime provider
          return super.fitToBounds(bounds)
        }
        const [minLng, minLat, maxLng, maxLat] = bounds
        return fitToParcels(
          this.map,
          { minLng, minLat, maxLng, maxLat },
          { animate: true, maxZoom: SEARCH_FIT_MAX_ZOOM }
        )
      }
    }
    return { ...result, MapProvider: ParcelMapProvider }
  }
  return descriptor
}

/**
 * Picks the rendered feature whose on-screen bounding-box centre is closest
 * to the click point. Used when two or more adjacent parcels both land in
 * the tolerance box — without this, `queryRenderedFeatures` order (not
 * proximity) would decide which one gets selected.
 * @param {import('maplibre-gl').Map} map
 * @param {{ x: number, y: number }} point
 * @param {import('maplibre-gl').MapGeoJSONFeature[]} features
 * @returns {import('maplibre-gl').MapGeoJSONFeature[]}
 */
export function nearestFeatureToPoint(map, point, features) {
  if (features.length <= 1) {
    return features
  }
  const distSq = (/** @type {import('maplibre-gl').MapGeoJSONFeature} */ f) => {
    const box = f.geometry.type.includes('Polygon') ? getScreenBounds(map, f) : null
    if (!box) {
      return Infinity
    }
    const cx = (box.minX + box.maxX) / 2
    const cy = (box.minY + box.maxY) / 2
    return (point.x - cx) ** 2 + (point.y - cy) ** 2
  }
  return [[...features].sort((a, b) => distSq(a) - distSq(b))[0]]
}

/**
 * On-screen pixel bounding box of a polygon/multipolygon feature.
 * @param {import('maplibre-gl').Map} map
 * @param {import('maplibre-gl').MapGeoJSONFeature} feature
 */
export function getScreenBounds(map, feature) {
  const geometry = /** @type {import('geojson').Polygon | import('geojson').MultiPolygon} */ (feature.geometry)
  const { type, coordinates } = geometry
  const rings = type === 'Polygon' ? coordinates : coordinates.flat()
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const ring of rings) {
    for (const [lng, lat] of ring) {
      const { x, y } = map.project([lng, lat])
      minX = Math.min(minX, x)
      minY = Math.min(minY, y)
      maxX = Math.max(maxX, x)
      maxY = Math.max(maxY, y)
    }
  }
  return minX === Infinity ? null : { minX, minY, maxX, maxY }
}

/**
 * A full-bleed overlay panel with a centred label. Backs both the loading
 * skeleton (`role="status"`) and the error overlay (`role="alert"`) — same box,
 * different role and message.
 * @param {string} message
 * @param {{ role: string, ariaLabel?: string }} options
 * @returns {HTMLDivElement}
 */
export function buildOverlay(message, { role, ariaLabel }) {
  const el = /** @type {HTMLDivElement} */ (document.createElement('div'))
  el.setAttribute('role', role)
  if (ariaLabel) {
    el.setAttribute('aria-label', ariaLabel)
  }
  el.className = CLASS_OVERLAY
  const label = document.createElement('span')
  label.className = CLASS_OVERLAY_LABEL
  label.textContent = message
  el.appendChild(label)
  return el
}

/** @returns {HTMLDivElement} */
export function buildSkeleton() {
  return buildOverlay(MSG_LOADING, { role: 'status', ariaLabel: MSG_LOADING })
}

// Keep single-group holdings at parcel detail when resetting the map.
const singleGroupMaps = new WeakSet()

/** @param {import('maplibre-gl').Map} ml @param {BBox | null} bbox */
export function showSingleParcelGroup(ml, bbox) {
  singleGroupMaps.add(ml)
  fitToParcels(ml, bbox)
}

/**
 * Fits parcel bounds, defaulting to the holding's overview or single-group detail view.
 * @param {import('maplibre-gl').Map | null} ml
 * @param {BBox | null} bbox
 * @param {{ animate?: boolean, maxZoom?: number, minZoom?: number }} [options]  animate defaults to false (used for the
 *   instant initial fit); pass true for a user-triggered move (e.g. "View all land parcels")
 */
export function fitToParcels(ml, bbox, { animate = false, maxZoom, minZoom } = {}) {
  if (!ml || !bbox) {
    return
  }
  const scale = getMapScale(ml)
  const padding = FIT_BOUNDS_PADDING / scale
  if (maxZoom === undefined) {
    maxZoom = singleGroupMaps.has(ml) ? CLUSTER_EXPAND_MAX_ZOOM : LABEL_CLUSTER_MAX_ZOOM
    // An enlarged map may be too small for the whole group at parcel detail.
    minZoom = singleGroupMaps.has(ml) && scale === 1 ? PARCEL_DETAIL_ZOOM : minZoom
  }
  if (minZoom !== undefined) {
    const camera = ml.cameraForBounds(boundsToLngLatPairs(bbox), { padding, maxZoom })
    if (camera) {
      ml.easeTo({ ...camera, zoom: Math.max(minZoom, camera.zoom ?? minZoom), animate })
      return
    }
  }
  ml.fitBounds(boundsToLngLatPairs(bbox), {
    padding,
    animate,
    maxZoom
  })
}

/**
 * Fits the viewport to the parcels' bounding box, then adds the parcel
 * vector-tile source streamed from the grants-ui tile proxy.
 * @param {import('maplibre-gl').Map} ml
 * @param {{ bbox: BBox | null }} data
 * @param {string | unknown[]} colorExpr  Solid colour or MapLibre expression
 */
export function addParcelsToMap(ml, { bbox }, colorExpr) {
  fitToParcels(ml, bbox)
  addParcelLayers(ml, colorExpr)
}

/**
 * Adds the parcel sources and layers unless they are already on the map.
 * Switching the basemap style replaces the whole MapLibre style, taking these
 * with it, so this also runs after every style change.
 * @param {import('maplibre-gl').Map} ml
 * @param {string | unknown[]} colorExpr  Solid colour or MapLibre expression
 */
export function addParcelLayers(ml, colorExpr) {
  if (ml.getSource(SOURCE_ID_PARCELS)) {
    return
  }

  const origin = globalThis.location.origin
  ml.addSource(
    SOURCE_ID_PARCELS,
    /** @type {import('maplibre-gl').VectorSourceSpecification} */ ({
      type: 'vector',
      tiles: [`${origin}${PARCEL_TILES_URL}`],
      // Dedupes a parcel split across tiles so its fill/outline render once.
      promoteId: PARCEL_ID_PROPERTY
    })
  )
  ml.addSource(SOURCE_ID_PARCEL_LABELS, {
    type: 'geojson',
    data: EMPTY_FEATURE_COLLECTION,
    cluster: true,
    clusterRadius: getClusterRadius(ml),
    clusterMaxZoom: LABEL_CLUSTER_MAX_ZOOM
  })
  const layers = buildParcelLayers(colorExpr)
  ml.addLayer(/** @type {import('maplibre-gl').LayerSpecification} */ (layers.fill))
  ml.addLayer(/** @type {import('maplibre-gl').LayerSpecification} */ (layers.outline))
  const labelClusterLayers = buildParcelLabelClusterLayers()
  ml.addLayer(labelClusterLayers.circle)
  ml.addLayer(labelClusterLayers.count)
  ml.addLayer(buildParcelLabelLayer())
}

/**
 * MapLibre `match` expression mapping compound parcel ID → colour.
 * @param {string[]} ids
 * @returns {unknown[]}
 */
export function buildColorExpr(ids) {
  const expr = /** @type {unknown[]} */ (['match', COMPOUND_ID_EXPR])
  ;[...new Set(ids)].forEach((id, i) => {
    expr.push(id, PARCEL_COLORS[i % PARCEL_COLORS.length])
  })
  expr.push(PARCEL_COLORS[0])
  return expr
}

/**
 * Compound parcel ID (e.g. "SD7148-9160") from a feature's PARCEL_ID_PROPERTY.
 * @param {MapGeoJSONFeature} feature
 * @returns {string}
 */
export function resolveFeatureId(feature) {
  const id = /** @type {ParcelProperties | undefined} */ (feature.properties)?.[PARCEL_ID_PROPERTY]
  return typeof id === 'string' || typeof id === 'number' ? String(id) : ''
}

/**
 * @param {string} text
 * @returns {HTMLDivElement}
 */
function tooltipRow(text) {
  const row = document.createElement('div')
  row.className = CLASS_TOOLTIP_ROW
  row.textContent = text
  return row
}

/**
 * @param {HTMLElement} tooltip
 * @param {string} id
 * @param {ParcelProperties} props
 * @param {number} x
 * @param {number} y
 * @param {HTMLDivElement | null} mapEl
 */
export function showTooltip(tooltip, id, props, x, y, mapEl) {
  const areaHa = props.areaHa == null ? null : Number(props.areaHa)
  const actionCount = props.actionCount
  const title = document.createElement('strong')
  title.className = CLASS_TOOLTIP_TITLE
  title.textContent = formatParcelReference(id) || MSG_UNKNOWN_PARCEL
  const area = areaHa == null ? MSG_UNKNOWN_AREA : `${areaHa.toFixed(AREA_DECIMAL_PLACES)} ha`
  const rows = [tooltipRow(`Total area: ${area}`)]
  if (typeof actionCount === 'number') {
    rows.push(tooltipRow(`Available actions: ${actionCount}`))
  }
  tooltip.replaceChildren(title, ...rows)
  tooltip.style.left = `${Math.min(x + TOOLTIP_OFFSET_X, (mapEl?.offsetWidth ?? TOOLTIP_FALLBACK_MAP_WIDTH) - TOOLTIP_MAX_WIDTH)}px`
  tooltip.style.top = `${y - TOOLTIP_VERTICAL_OFFSET}px`
  tooltip.hidden = false
}

/** @param {HTMLElement} tooltip */
export function hideTooltip(tooltip) {
  tooltip.hidden = true
}

/** @param {string} value @returns {string} */
export function htmlEncode(value) {
  const text = document.createTextNode(value)
  const div = document.createElement('div')
  div.appendChild(text)
  return div.innerHTML
}
