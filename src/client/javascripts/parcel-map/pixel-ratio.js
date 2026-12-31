import { getMapScale } from './map-scale.js'

/**
 * @import { MapContext } from './element.js'
 */

/**
 * Keeps the map sharp when the screen's pixel density changes, which happens on
 * browser zoom or a move to another monitor. The vendor only reads the density
 * when the map loads and when the map size is changed.
 * @param {Pick<MapContext, 'ml' | 'cleanups'>} context
 */
export function attachPixelRatio({ ml, cleanups }) {
  /** @type {MediaQueryList | undefined} */
  let query

  const update = () => {
    const density = globalThis.devicePixelRatio
    ml.setPixelRatio(density * getMapScale(ml))
    // The query only matches the current density, so each change needs a new one.
    query = globalThis.matchMedia?.(`(resolution: ${density}dppx)`)
    query?.addEventListener('change', update, { once: true })
  }

  update()
  cleanups.push(() => query?.removeEventListener('change', update))
}
