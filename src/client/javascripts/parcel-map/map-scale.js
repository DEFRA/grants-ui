import { LABEL_CLUSTER_LARGE_RADIUS, LABEL_CLUSTER_RADIUS_PX } from './config.js'

/**
 * @import { Map as MLMap } from 'maplibre-gl'
 */

/**
 * How much the Styles panel's map size enlarges the map: 1 (Small), 1.5 or 2.
 * The vendor renders a larger map into a smaller box and stretches it with a
 * CSS transform, so MapLibre's pixels (project(), padding, radii) are this many
 * times smaller than the page's.
 * @param {MLMap} ml
 * @returns {number}
 */
export function getMapScale(ml) {
  const container = ml.getCanvasContainer()
  if (!container.offsetWidth) {
    return 1
  }
  // offsetWidth is a whole number, so the ratio is only exact to a decimal place.
  return Math.round((container.getBoundingClientRect().width / container.offsetWidth) * 10) / 10
}

/**
 * An enlarged map shows less ground, so it groups parcels over a smaller area.
 * Otherwise a group could be too wide to show at parcel detail. Never less than
 * two of the largest badges, so that badges do not overlap.
 * @param {MLMap} ml
 * @returns {number}
 */
export function getClusterRadius(ml) {
  return Math.max(LABEL_CLUSTER_RADIUS_PX / getMapScale(ml), LABEL_CLUSTER_LARGE_RADIUS * 2)
}
