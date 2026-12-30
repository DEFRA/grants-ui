import { COMPOUND_ID_EXPR, hideTooltip } from './helpers.js'
import {
  COLOR_GOV_UK_BLUE,
  COLOR_SELECTED_PARCEL_OUTLINE,
  LAYER_ID_FILL,
  LAYER_ID_OUTLINE,
  FILL_OPACITY_DEFAULT,
  FILL_OPACITY_SELECTED,
  SELECTION_NONE_SENTINEL,
  SELECT_FEATURE_EVENT,
  EVENT_SELECTION,
  SELECTION_SOURCE_MAP
} from './config.js'

/**
 * @import { MapContext } from './element.js'
 */

/**
 * @param {string | undefined} inspectedId
 * @param {string} inspectedColour
 * @param {string | import('maplibre-gl').ExpressionSpecification} defaultColour
 * @returns {string | import('maplibre-gl').ExpressionSpecification}
 */
function highlightInspectedParcel(inspectedId, inspectedColour, defaultColour) {
  return inspectedId ? ['case', ['==', COMPOUND_ID_EXPR, inspectedId], inspectedColour, defaultColour] : defaultColour
}

/**
 * @param {MapContext['ml']} ml
 * @param {string[]} addedIds
 * @param {string | undefined} inspectedId
 */
function styleMultiSelectParcels(ml, addedIds, inspectedId) {
  ml.setPaintProperty(LAYER_ID_FILL, 'fill-color', highlightInspectedParcel(inspectedId, '#ffdd00', COLOR_GOV_UK_BLUE))
  /** @type {string | import('maplibre-gl').ExpressionSpecification} */
  const addedOutline = addedIds.length
    ? ['match', COMPOUND_ID_EXPR, addedIds, COLOR_SELECTED_PARCEL_OUTLINE, COLOR_GOV_UK_BLUE]
    : COLOR_GOV_UK_BLUE
  ml.setPaintProperty(LAYER_ID_OUTLINE, 'line-color', highlightInspectedParcel(inspectedId, '#000000', addedOutline))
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

  /** @param {string[]} ids @param {number} [selectedOpacity] */
  const applyHighlight = (ids, selectedOpacity = FILL_OPACITY_SELECTED) => {
    const matchList = ids.length > 0 ? ids : [SELECTION_NONE_SENTINEL]
    /** @type {import('maplibre-gl').ExpressionSpecification} */
    const opacity = ['match', COMPOUND_ID_EXPR, matchList, selectedOpacity, FILL_OPACITY_DEFAULT]
    ml.setPaintProperty(
      LAYER_ID_FILL,
      'fill-opacity',
      inspectedId ? ['case', ['==', COMPOUND_ID_EXPR, inspectedId], 1, opacity] : opacity
    )
  }

  const applyMultiSelectHighlights = () => {
    styleMultiSelectParcels(ml, addedIds, inspectedId)
    applyHighlight(addedIds, 1)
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
