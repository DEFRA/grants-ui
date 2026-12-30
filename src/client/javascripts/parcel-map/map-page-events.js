import { EVENT_ERROR, EVENT_READY } from './config.js'

/**
 * Attach terminal-event listeners and replay an event emitted before this
 * script loaded, when customElements.define() upgraded the map element.
 * @param {HTMLElement} mapEl
 * @param {(detail: import('./parcel-select-page.js').ReadyDetail) => void} handleReady
 * @param {() => void} handleError
 */
export function bindMapStatusEvents(mapEl, handleReady, handleError) {
  mapEl.addEventListener(EVENT_READY, (event) => {
    handleReady(/** @type {CustomEvent<import('./parcel-select-page.js').ReadyDetail>} */ (event).detail ?? {})
  })
  mapEl.addEventListener(EVENT_ERROR, handleError)

  const mapWithHistory = /** @type {HTMLElement & { getLastEvent?: (type: string) => CustomEvent | null }} */ (mapEl)
  const lastReady = mapWithHistory.getLastEvent?.(EVENT_READY)
  if (lastReady) {
    handleReady(/** @type {import('./parcel-select-page.js').ReadyDetail} */ (lastReady.detail ?? {}))
  }
  if (mapWithHistory.getLastEvent?.(EVENT_ERROR)) {
    handleError()
  }
}

/**
 * @param {HTMLElement & { focusParcels?: () => void }} mapEl
 * @param {{ errorLinks: Element[], isList: () => boolean } | null} viewToggle
 */
export function bindMapErrorLinks(mapEl, viewToggle) {
  // The toggle retargets these links at the active view, so bind them all once.
  viewToggle?.errorLinks.forEach((link) => {
    link.addEventListener('click', () => {
      if (!viewToggle.isList()) {
        mapEl.focusParcels?.()
      }
    })
  })
}
