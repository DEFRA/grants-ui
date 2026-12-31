// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { attachPixelRatio } from './pixel-ratio.js'
import { makeMlMap, setMapScale } from './test-helpers.js'

/**
 * @param {ReturnType<typeof makeMlMap>} ml
 * @param {Array<() => void>} [cleanups]
 */
const attach = (ml, cleanups = []) =>
  attachPixelRatio({ ml: /** @type {import('maplibre-gl').Map} */ (/** @type {unknown} */ (ml)), cleanups })

describe('attachPixelRatio', () => {
  /** @type {EventTarget[]} */
  let queries

  /**
   * Changes the screen density, as browser zoom does, and tells the listening query.
   * @param {number} density
   */
  function changeDensity(density) {
    vi.stubGlobal('devicePixelRatio', density)
    queries.at(-1)?.dispatchEvent(new Event('change'))
  }

  beforeEach(() => {
    queries = []
    vi.stubGlobal('devicePixelRatio', 1)
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => {
        const query = new EventTarget()
        queries.push(query)
        return query
      })
    )
  })

  afterEach(() => vi.unstubAllGlobals())

  it('redraws the map at the new density each time it changes', () => {
    const ml = makeMlMap()
    attach(ml)

    changeDensity(1.5)
    expect(ml.setPixelRatio).toHaveBeenLastCalledWith(1.5)

    changeDensity(2)
    expect(ml.setPixelRatio).toHaveBeenLastCalledWith(2)
    expect(globalThis.matchMedia).toHaveBeenLastCalledWith('(resolution: 2dppx)')
  })

  it('allows for an enlarged map', () => {
    const ml = makeMlMap()
    setMapScale(ml, 2)
    attach(ml)

    changeDensity(1.5)

    expect(ml.setPixelRatio).toHaveBeenLastCalledWith(3)
  })

  it('stops once the map is torn down', () => {
    const ml = makeMlMap()
    /** @type {Array<() => void>} */
    const cleanups = []
    attach(ml, cleanups)
    cleanups.forEach((off) => off())
    ml.setPixelRatio.mockClear()

    changeDensity(2)

    expect(ml.setPixelRatio).not.toHaveBeenCalled()
  })
})
