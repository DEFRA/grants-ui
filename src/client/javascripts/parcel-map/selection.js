import { COMPOUND_ID_EXPR, hideTooltip } from './helpers.js'
import {
  LAYER_ID_FILL,
  LAYER_ID_OUTLINE,
  FILL_OPACITY_DEFAULT,
  FILL_OPACITY_SELECTED,
  PARCEL_STYLE_ADDED,
  PARCEL_STYLE_AVAILABLE,
  PARCEL_STYLE_INSPECTED,
  SELECTION_NONE_SENTINEL,
  SELECT_FEATURE_EVENT,
  EVENT_SELECTION,
  SELECTION_SOURCE_MAP
} from './config.js'

/** @import { MapContext } from './element.js' */
/** @import { ExpressionSpecification } from 'maplibre-gl' */
/** @import { ParcelStyle } from './config.js' */

/**
 * @template {string | number} T
 * @param {string | undefined} inspectedId
 * @param {T} inspectedValue
 * @param {T | ExpressionSpecification} defaultValue
 * @returns {T | ExpressionSpecification}
 */
function highlightInspectedParcel(inspectedId, inspectedValue, defaultValue) {
  return inspectedId ? ['case', ['==', COMPOUND_ID_EXPR, inspectedId], inspectedValue, defaultValue] : defaultValue
}

/**
 * The paint value for one property of the multi-select parcel styles.
 * @template {keyof ParcelStyle} K
 * @param {K} property
 * @param {string[]} addedIds
 * @param {string | undefined} inspectedId
 * @returns {ParcelStyle[K] | ExpressionSpecification}
 */
function multiSelectPaint(property, addedIds, inspectedId) {
  const available = PARCEL_STYLE_AVAILABLE[property]
  const added = PARCEL_STYLE_ADDED[property]
  /** @type {ParcelStyle[K] | ExpressionSpecification} */
  const paint =
    addedIds.length && added !== available ? ['match', COMPOUND_ID_EXPR, addedIds, added, available] : available
  return highlightInspectedParcel(inspectedId, PARCEL_STYLE_INSPECTED[property], paint)
}

/**
 * @param {MapContext['ml']} ml
 * @param {string[]} addedIds
 * @param {string | undefined} inspectedId
 */
function styleMultiSelectParcels(ml, addedIds, inspectedId) {
  ml.setPaintProperty(LAYER_ID_FILL, 'fill-color', multiSelectPaint('fill', addedIds, inspectedId))
  ml.setPaintProperty(LAYER_ID_OUTLINE, 'line-color', multiSelectPaint('outline', addedIds, inspectedId))
  ml.setPaintProperty(LAYER_ID_FILL, 'fill-opacity', multiSelectPaint('fillOpacity', addedIds, inspectedId))
  // Draw the inspected outline last so neighbouring borders cannot cover shared edges.
  ml.setLayoutProperty(
    LAYER_ID_OUTLINE,
    'line-sort-key',
    inspectedId ? ['case', ['==', COMPOUND_ID_EXPR, inspectedId], 1, 0] : 0
  )
}

/**
 * Bridges the interact plugin's selection state to the component's public API:
 * re-applies the fill-opacity highlight and re-dispatches selection changes as
 * `parcel-map:selection` events on `host`, tagged with where the selection came
 * from (a map click unless setNextSource() says otherwise).
 * @param {Pick<MapContext, 'host' | 'mapInstance' | 'ml' | 'cleanups' | 'multiSelect'> & { tooltip: HTMLElement | undefined }} context
 */
export function attachSelectionRelay({ host, mapInstance, ml, tooltip, cleanups, multiSelect }) {
  /** @type {string | undefined} */
  let inspectedId
  /** @type {string[]} */
  let addedIds = []

  /** @param {string[]} ids */
  const applyHighlight = (ids) => {
    const matchList = ids.length > 0 ? ids : [SELECTION_NONE_SENTINEL]
    /** @type {ExpressionSpecification} */
    const opacity = ['match', COMPOUND_ID_EXPR, matchList, FILL_OPACITY_SELECTED, FILL_OPACITY_DEFAULT]
    ml.setPaintProperty(
      LAYER_ID_FILL,
      'fill-opacity',
      highlightInspectedParcel(inspectedId, PARCEL_STYLE_INSPECTED.fillOpacity, opacity)
    )
  }

  const applyMultiSelectHighlights = () => {
    styleMultiSelectParcels(ml, addedIds, inspectedId)
  }

  /** @type {{ featureId: string | number, layerId?: unknown, idProperty?: unknown, properties?: Record<string, unknown>, geometry?: unknown } | null} */
  let lastSelectedFeature = null
  // Clearing the selection via the map's own "clear" action (e.g. the Change
  // link) must not be re-asserted — only a click-driven toggle-off should be.
  let suppressReassert = false
  let nextSource = SELECTION_SOURCE_MAP
  /** @type {Set<string>} */
  let selectedIds = new Set()
  let highlightControlled = false

  const onSelectionChange = (
    /** @type {{ selectedFeatures: Array<{ featureId: string | number, layerId?: unknown, idProperty?: unknown, properties?: Record<string, unknown>, geometry?: unknown }> }} */ {
      selectedFeatures
    }
  ) => {
    // Re-clicking the only selected parcel toggles it off in the vendor plugin;
    // on a single-select page that reads as an accidental deselect, so put the
    // same feature straight back (properties/geometry included, or the
    // re-added feature loses its area/land-cover data) and treat this event as
    // a no-op.
    if (!multiSelect && selectedFeatures.length === 0 && lastSelectedFeature && !suppressReassert) {
      const { featureId, layerId, idProperty, properties, geometry } = lastSelectedFeature
      mapInstance.emit(SELECT_FEATURE_EVENT, { featureId, layerId, idProperty, properties, geometry })
      return
    }

    const selectedParcels = selectedFeatures.map((f) => ({ id: String(f.featureId), ...f.properties }))
    selectedIds = new Set(selectedParcels.map((p) => p.id))
    if (!highlightControlled) {
      applyHighlight([...selectedIds])
    }
    if (selectedParcels.length === 0 && tooltip) {
      hideTooltip(tooltip)
    }
    lastSelectedFeature = selectedFeatures.length === 1 ? selectedFeatures[0] : null
    suppressReassert = false
    const source = nextSource
    nextSource = SELECTION_SOURCE_MAP
    host.dispatchEvent(new CustomEvent(EVENT_SELECTION, { bubbles: true, detail: { selectedParcels, source } }))
  }

  mapInstance.on('interact:selectionchange', onSelectionChange)
  cleanups.push(() => mapInstance.off?.('interact:selectionchange', onSelectionChange))

  return {
    // A basemap style change re-creates the parcel layers with their default
    // paint, so put the current highlight back.
    reapply: () => {
      if (highlightControlled) {
        applyMultiSelectHighlights()
      } else {
        applyHighlight([...selectedIds])
      }
    },
    /** @param {string[]} ids */
    highlightSelection: (ids) => {
      highlightControlled = true
      addedIds = ids
      applyMultiSelectHighlights()
    },
    /** @param {string} [id] */
    highlightInspection(id) {
      inspectedId = id
      applyMultiSelectHighlights()
    },
    // Used by the host element's public clearSelection() so a deliberate clear
    // (not a re-click) is allowed to actually clear.
    allowNextClear: () => {
      suppressReassert = true
    },
    /** @param {string} source */
    setNextSource: (source) => {
      nextSource = source
    },
    /** @param {string} id */
    isSelected: (id) => selectedIds.has(id)
  }
}
