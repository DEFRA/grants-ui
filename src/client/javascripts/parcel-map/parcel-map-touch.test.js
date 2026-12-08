// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountGestureMap } from './maplibre.test-helpers.js'

describe('parcel map cooperative touch gestures', () => {
  let fixture

  function touch(type, points) {
    const canvas = fixture.map.getCanvas()
    const touches = points.map(([identifier, clientX, clientY]) => ({ identifier, clientX, clientY, target: canvas }))
    const event = new window.TouchEvent(type, {
      bubbles: true,
      cancelable: true,
      touches,
      targetTouches: touches,
      changedTouches: touches
    })
    canvas.dispatchEvent(event)
    return event
  }

  beforeEach(async () => {
    vi.useFakeTimers()
    fixture = await mountGestureMap({ cooperativeGestures: true })
  })

  afterEach(async () => {
    await fixture?.remove()
    vi.useRealTimers()
  })

  it('leaves single-finger swipes to page scrolling without panning the map', async () => {
    const start = fixture.map.getCenter()
    const blocked = vi.fn()
    fixture.map.on('cooperativegestureprevented', blocked)
    touch('touchstart', [[0, 10, 10]])
    const move = touch('touchmove', [[0, 10, 50]])
    await fixture.advanceFrames()

    expect(move.defaultPrevented).toBe(false)
    expect(fixture.map.getCenter()).toEqual(start)
    expect(blocked).toHaveBeenCalledWith(expect.objectContaining({ gestureType: 'touch_pan' }))
  })

  it('pans with a two-finger drag and prevents page scrolling', async () => {
    const start = fixture.map.getCenter()
    touch('touchstart', [
      [0, 10, 10],
      [1, 30, 10]
    ])
    const move = touch('touchmove', [
      [0, 10, 50],
      [1, 30, 50]
    ])
    await fixture.advanceFrames()

    expect(move.defaultPrevented).toBe(true)
    expect(fixture.map.getCenter().lat).toBeGreaterThan(start.lat)
  })

  it('returns to page scrolling when a finger is lifted after panning', async () => {
    touch('touchstart', [
      [0, 10, 10],
      [1, 30, 10]
    ])
    touch('touchmove', [
      [0, 10, 50],
      [1, 30, 50]
    ])
    await fixture.advanceFrames()
    touch('touchend', [[0, 10, 50]])
    await fixture.advanceFrames(30)
    const panned = fixture.map.getCenter()
    const move = touch('touchmove', [[0, 10, 80]])
    await fixture.advanceFrames()

    expect(move.defaultPrevented).toBe(false)
    expect(fixture.map.getCenter()).toEqual(panned)
  })

  it.each([
    ['apart', 40, 1],
    ['together', 10, -1]
  ])('zooms when two fingers pinch %s', async (_direction, distance, expectedDelta) => {
    const start = fixture.map.getZoom()
    touch('touchstart', [
      [0, 0, 0],
      [1, 20, 0]
    ])
    const move = touch('touchmove', [
      [0, 0, 0],
      [1, distance, 0]
    ])
    await fixture.advanceFrames()

    expect(move.defaultPrevented).toBe(true)
    expect(fixture.map.getZoom() - start).toBeCloseTo(expectedDelta)
  })
})
