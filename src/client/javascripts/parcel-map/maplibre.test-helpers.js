import { Map, restoreNow, setNow } from 'maplibre-gl'
import { vi } from 'vitest'

export async function mountGestureMap(options) {
  // MapLibre still processes gestures and camera updates when the GPU cannot draw.
  const noOp = () => {}
  const context = {
    isContextLost: () => true,
    getExtension: () => null,
    getParameter: () => 4096,
    createBuffer: () => ({})
  }
  vi.spyOn(window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    new Proxy(context, {
      get: (target, key) => target[key] ?? (typeof key === 'string' && /^[a-z]/.test(key) ? noOp : undefined)
    })
  )
  vi.stubGlobal('ImageData', class {})
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    }
  )
  vi.stubGlobal(
    'Worker',
    class extends EventTarget {
      postMessage() {}
      terminate() {}
    }
  )
  const container = document.body.appendChild(document.createElement('div'))
  const map = new Map({
    container,
    style: { version: 8, sources: {}, layers: [] },
    attributionControl: false,
    zoom: 10,
    ...options
  })
  let time = 1000
  setNow(time)
  const advanceFrames = async (count = 1) => {
    for (let frame = 0; frame < count; frame++) {
      time += 16
      setNow(time)
      await vi.advanceTimersByTimeAsync(16)
    }
  }
  await advanceFrames(2)

  return {
    map,
    advanceFrames,
    async remove() {
      map.remove()
      await vi.advanceTimersByTimeAsync(0)
      container.remove()
      restoreNow()
      vi.unstubAllGlobals()
      vi.restoreAllMocks()
    }
  }
}
