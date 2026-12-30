import { boundsToLngLatPairs, unionBounds } from './bounds.js'
import { COMPOUND_ID_EXPR } from './helpers.js'
import { FIT_BOUNDS_PADDING, LAYER_ID_FILL, LAYER_ID_OUTLINE, SEARCH_FIT_MAX_ZOOM } from './config.js'

/**
 * @import { Map as MLMap, FilterSpecification } from 'maplibre-gl'
 * @import { BBox } from './bounds.js'
 * @import { MetaIndex } from './helpers.js'
 */

/**
 * Draws only `ids` on the parcel fill and outline, or every parcel for null.
 * @param {MLMap} ml
 * @param {string[] | null} ids
 */
export function applyParcelFilter(ml, ids) {
  const filter = ids && /** @type {FilterSpecification} */ (['in', COMPOUND_ID_EXPR, ['literal', ids]])
  ml.setFilter(LAYER_ID_FILL, filter)
  ml.setFilter(LAYER_ID_OUTLINE, filter)
}

/**
 * The box covering the given parcels, or null when none has known bounds.
 * @param {MetaIndex} metaIndex
 * @param {string[]} ids
 * @returns {BBox | null}
 */
export function boundsOfParcels(metaIndex, ids) {
  return ids.reduce((box, id) => {
    const bounds = metaIndex[id]?.bounds
    if (!bounds) {
      return box
    }
    return box ? unionBounds(box, bounds) : bounds
  }, /** @type {BBox | null} */ (null))
}

/**
 * Moves the map to frame searched parcels, returning the camera it moves to.
 * @param {MLMap} ml
 * @param {BBox} bbox
 * @param {{ animate: boolean }} options
 */
export function frameSearchedParcels(ml, bbox, { animate }) {
  const camera = ml.cameraForBounds(boundsToLngLatPairs(bbox), {
    padding: FIT_BOUNDS_PADDING,
    maxZoom: SEARCH_FIT_MAX_ZOOM
  })
  if (camera) {
    ml.easeTo({ ...camera, animate })
  }
  return camera ?? null
}
