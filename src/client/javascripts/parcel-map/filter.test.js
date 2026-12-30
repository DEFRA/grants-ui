// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { applyParcelFilter, boundsOfParcels, frameSearchedParcels } from './filter.js'
import { LAYER_ID_FILL, LAYER_ID_OUTLINE, SEARCH_FIT_MAX_ZOOM } from './config.js'
import { makeMlMap } from './test-helpers.js'

describe('applyParcelFilter', () => {
  it('draws only the given parcels on the fill and outline layers', () => {
    const ml = makeMlMap()
    applyParcelFilter(ml, ['SO3757-3184'])
    const filter = ['in', ['get', 'id'], ['literal', ['SO3757-3184']]]
    expect(ml.setFilter).toHaveBeenCalledWith(LAYER_ID_FILL, filter)
    expect(ml.setFilter).toHaveBeenCalledWith(LAYER_ID_OUTLINE, filter)
  })

  it('removes the filter to draw every parcel', () => {
    const ml = makeMlMap()
    applyParcelFilter(ml, null)
    expect(ml.setFilter.mock.calls).toEqual([
      [LAYER_ID_FILL, null],
      [LAYER_ID_OUTLINE, null]
    ])
  })
})

describe('boundsOfParcels', () => {
  const metaIndex = {
    a: { id: 'a', bounds: { minLng: -2, minLat: 51, maxLng: -1.5, maxLat: 51.5 } },
    b: { id: 'b', bounds: { minLng: -1.8, minLat: 50.5, maxLng: -1, maxLat: 51.2 } },
    c: { id: 'c' }
  }

  it('covers every parcel with known bounds', () => {
    expect(boundsOfParcels(metaIndex, ['a', 'b', 'c', 'unknown'])).toEqual({
      minLng: -2,
      minLat: 50.5,
      maxLng: -1,
      maxLat: 51.5
    })
  })

  it('is null when no parcel has bounds', () => {
    expect(boundsOfParcels(metaIndex, ['c'])).toBeNull()
    expect(boundsOfParcels(metaIndex, [])).toBeNull()
  })
})

describe('frameSearchedParcels', () => {
  const bbox = { minLng: -2, minLat: 51, maxLng: -1, maxLat: 52 }

  it('eases to the matches, capping the zoom, and returns the camera', () => {
    const camera = { center: [-1.5, 51.5], zoom: 15 }
    const ml = makeMlMap({ cameraForBounds: vi.fn().mockReturnValue(camera) })

    expect(frameSearchedParcels(ml, bbox, { animate: true })).toBe(camera)
    expect(ml.cameraForBounds).toHaveBeenCalledWith(
      [
        [-2, 51],
        [-1, 52]
      ],
      expect.objectContaining({ maxZoom: SEARCH_FIT_MAX_ZOOM })
    )
    expect(ml.easeTo).toHaveBeenCalledWith({ ...camera, animate: true })
  })

  it('stays put when MapLibre cannot fit the bounds', () => {
    const ml = makeMlMap()
    expect(frameSearchedParcels(ml, bbox, { animate: false })).toBeNull()
    expect(ml.easeTo).not.toHaveBeenCalled()
  })
})
