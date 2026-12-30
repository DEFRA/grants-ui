import { fitToParcels } from './helpers.js'
import { createAnnouncer } from './announcer.js'
import { boundsCentre } from './bounds.js'
import {
  MSG_SHOW_ALL_PARCELS,
  MSG_SHOW_ALL_PARCELS_AVAILABLE,
  SHOW_ALL_BUTTON_ID,
  SHOW_ALL_ICON_SVG,
  SHOW_ALL_MOVE_THRESHOLD_PX,
  ZOOM_DRIFT_TOLERANCE
} from './config.js'

/**
 * Screen-pixel distance from the map's current center to initialCenter.
 * @param {MLMap} ml
 * @param {LngLatLike} initialCenter
 * @returns {number}
 */
function centerDriftPx(ml, initialCenter) {
  const initialPoint = ml.project(initialCenter)
  const currentPoint = ml.project(ml.getCenter())
  return Math.hypot(currentPoint.x - initialPoint.x, currentPoint.y - initialPoint.y)
}

/**
 * True once the map has moved far enough from the initial fit-to-parcels view.
 * @param {MLMap} ml
 * @param {LngLatLike} initialCenter
 * @param {number} initialZoom
 * @returns {boolean}
 */
function hasMovedFromInitialView(ml, initialCenter, initialZoom) {
  const zoomDrifted = Math.abs(ml.getZoom() - initialZoom) > ZOOM_DRIFT_TOLERANCE
  return zoomDrifted || centerDriftPx(ml, initialCenter) >= SHOW_ALL_MOVE_THRESHOLD_PX
}

/**
 * The view the button returns to: the whole holding once the map settles, or
 * the matches while a search is applied.
 * @param {MLMap} ml
 * @param {BBox} bbox
 */
function createReturnView(ml, bbox) {
  // Placeholder until the map settles on the real fitted view.
  const [centreLng, centreLat] = boundsCentre(bbox)
  /** @type {LngLatLike} */
  let center = { lng: centreLng, lat: centreLat }
  let zoom = ml.getZoom()
  /** @type {{ center: LngLatLike, zoom: number } | null} the whole-holding view, once known */
  let home = null
  let searching = false
  // A search applied before the holding view settled leaves it unknown until
  // the search is cleared and the map moves back to the holding.
  let learnHomeOnMoveEnd = false

  const learnHome = () => {
    center = ml.getCenter()
    zoom = ml.getZoom()
    home = { center, zoom }
  }

  return {
    onIdle() {
      if (!searching) {
        learnHome()
      }
    },
    /** @returns {boolean} true when this move settled the holding view */
    learnHomeAfterMove() {
      if (!learnHomeOnMoveEnd) {
        return false
      }
      learnHomeOnMoveEnd = false
      learnHome()
      return true
    },
    hasMoved: () => hasMovedFromInitialView(ml, center, zoom),
    /** @param {{ center?: LngLatLike, zoom?: number } | null} camera */
    rehome(camera) {
      searching = camera !== null
      const view = camera ?? home
      if (view) {
        center = view.center ?? center
        zoom = view.zoom ?? zoom
      }
      learnHomeOnMoveEnd = !view
    }
  }
}

/**
 * Adds the "View all land parcels" button, which returns to the parcels the
 * map currently shows.
 * @param {Pick<MapContext, 'mapInstance' | 'ml' | 'store' | 'mapEl' | 'cleanups'> & { frame?: () => void }} context
 * @returns {{ rehome: (camera: { center?: LngLatLike, zoom?: number } | null) => void } | null}
 */
export function attachResetButton({
  mapInstance,
  ml,
  store,
  mapEl,
  cleanups,
  frame = () => fitToParcels(ml, store.bbox, { animate: true })
}) {
  const wrapper = mapEl?.parentElement
  const { bbox } = store
  if (!wrapper || !bbox) {
    return null
  }

  let hidden = true

  const announcer = createAnnouncer(wrapper)
  const returnView = createReturnView(ml, bbox)

  const showButton = () => {
    if (!hidden) {
      return
    }
    hidden = false
    mapInstance.toggleButtonState(SHOW_ALL_BUTTON_ID, 'hidden', false)
    announcer.announce(MSG_SHOW_ALL_PARCELS_AVAILABLE)
  }
  const hideButton = () => {
    hidden = true
    mapInstance.toggleButtonState(SHOW_ALL_BUTTON_ID, 'hidden', true)
    announcer.clear()
  }

  // Real center/zoom are only known once fitBounds settles. Listens once.
  const onIdle = () => {
    ml.off('idle', onIdle)
    returnView.onIdle()
  }
  // Skips the reset's own moveend — its easing can briefly overshoot.
  let isResetting = false
  // Only shows the button; hiding it is click-only.
  const onMoveEnd = () => {
    if (isResetting) {
      isResetting = false
      return
    }
    if (!returnView.learnHomeAfterMove() && returnView.hasMoved()) {
      showButton()
    }
  }
  const onClick = () => {
    hideButton()
    isResetting = true
    frame()
  }

  ml.on('idle', onIdle)
  cleanups.push(() => ml.off('idle', onIdle))
  ml.on('moveend', onMoveEnd)
  cleanups.push(() => ml.off('moveend', onMoveEnd))
  const bottomLeft = 'bottom-left'
  mapInstance.addButton(SHOW_ALL_BUTTON_ID, {
    label: MSG_SHOW_ALL_PARCELS,
    iconSvgContent: SHOW_ALL_ICON_SVG,
    isHidden: true,
    onClick,
    mobile: { slot: bottomLeft },
    tablet: { slot: bottomLeft },
    desktop: { slot: bottomLeft }
  })

  return {
    // A search moves the map to its matches, which become the view to return to.
    rehome(camera) {
      hideButton()
      returnView.rehome(camera)
    }
  }
}

/**
 * @import { Map as MLMap, LngLatLike } from 'maplibre-gl'
 * @import { MapContext } from './element.js'
 * @import { BBox } from './bounds.js'
 */
