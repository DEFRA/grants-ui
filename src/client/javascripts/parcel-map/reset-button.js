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
 * Adds the "View all land parcels" button, which returns to the parcels the
 * map currently shows.
 * @param {Pick<MapContext, 'mapInstance' | 'ml' | 'store' | 'mapEl' | 'cleanups'> & { frame?: () => void }} context
 * @returns {{ rehome: (camera: { center?: LngLatLike, zoom?: number } | null) => void } | undefined}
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
    return
  }

  let hidden = true

  const announcer = createAnnouncer(wrapper)

  // Placeholder until onIdle refines it to the real fitted center.
  const [centreLng, centreLat] = boundsCentre(bbox)
  /** @type {LngLatLike} */
  let initialCenter = { lng: centreLng, lat: centreLat }
  let initialZoom = ml.getZoom()
  /** @type {{ center: LngLatLike, zoom: number } | null} the whole-holding view, once known */
  let home = null
  let searching = false
  // A search applied before the holding view settled leaves it unknown until
  // the search is cleared and the map moves back to the holding.
  let learnHomeOnMoveEnd = false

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
    if (!searching) {
      initialCenter = ml.getCenter()
      initialZoom = ml.getZoom()
      home = { center: initialCenter, zoom: initialZoom }
    }
  }
  // Skips the reset's own moveend — its easing can briefly overshoot.
  let isResetting = false
  // Only shows the button; hiding it is click-only.
  const onMoveEnd = () => {
    if (isResetting) {
      isResetting = false
      return
    }
    if (learnHomeOnMoveEnd) {
      learnHomeOnMoveEnd = false
      initialCenter = ml.getCenter()
      initialZoom = ml.getZoom()
      home = { center: initialCenter, zoom: initialZoom }
      return
    }
    if (hasMovedFromInitialView(ml, initialCenter, initialZoom)) {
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
      searching = camera !== null
      const view = camera ?? home
      if (view) {
        initialCenter = view.center ?? initialCenter
        initialZoom = view.zoom ?? initialZoom
      }
      learnHomeOnMoveEnd = !view
    }
  }
}

/**
 * @import { Map as MLMap, LngLatLike } from 'maplibre-gl'
 * @import { MapContext } from './element.js'
 */
