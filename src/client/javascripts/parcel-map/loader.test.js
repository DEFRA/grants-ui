// @vitest-environment jsdom
// @ts-nocheck
import { vi, describe, it, expect, afterEach } from 'vitest'
import { parseParcelResponse, fetchParcelData, fetchParcelBbox } from './loader.js'
import { FETCH_MAX_ATTEMPTS, FETCH_RETRY_DELAY_MS } from './config.js'

const resp = (body) => ({ ok: true, json: () => Promise.resolve(body) })

describe('parseParcelResponse', () => {
  it('reads ids from the GeoJSON Feature.id and builds the meta index in one pass', async () => {
    const data = await parseParcelResponse(
      resp({
        features: [
          {
            id: 'SD7148-9160',
            properties: {
              sheet_id: 'SD7148',
              areaHa: 2.5,
              bounds: { minLng: -2.5, minLat: 51.4, maxLng: -2.4, maxLat: 51.5 }
            }
          },
          { id: 'SD7148-9161', properties: { sheet_id: 'SD7148', areaHa: null } }
        ],
        bbox: { minLng: -2.5, minLat: 51.4, maxLng: -2.3, maxLat: 51.6 }
      })
    )

    expect(data.parcelIds).toEqual(['SD7148-9160', 'SD7148-9161'])
    expect(data.metaIndex['SD7148-9160']).toMatchObject({ id: 'SD7148-9160', areaHa: 2.5 })
    expect(data.metaIndex['SD7148-9160'].bounds).toEqual({ minLng: -2.5, minLat: 51.4, maxLng: -2.4, maxLat: 51.5 })
    expect(data.bbox).toEqual({ minLng: -2.5, minLat: 51.4, maxLng: -2.3, maxLat: 51.6 })
  })

  it.each([
    ['coerces a numeric id to a string', [{ id: 42, properties: {} }], ['42']],
    [
      'falls back to properties.id when the top-level id is absent',
      [{ properties: { id: 'SD7148-9160' } }],
      ['SD7148-9160']
    ],
    [
      'skips ids that are neither string nor number',
      [{ id: 'SD7148-9160', properties: {} }, { id: { nope: true }, properties: {} }, { properties: {} }],
      ['SD7148-9160']
    ]
  ])('%s', async (_name, features, expected) => {
    const data = await parseParcelResponse(resp({ features }))
    expect(data.parcelIds).toEqual(expected)
    expect(Object.keys(data.metaIndex)).toEqual(expected)
  })

  it('defaults bbox to null and features to [] when absent', async () => {
    const data = await parseParcelResponse(resp({}))
    expect(data.parcelIds).toEqual([])
    expect(data.bbox).toBeNull()
  })
})

describe('fetchParcelData', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('returns the parsed data on a successful first attempt', async () => {
    global.fetch = vi.fn().mockResolvedValue(resp({ features: [{ id: 'A', properties: {} }] }))
    const data = await fetchParcelData()
    expect(data.parcelIds).toEqual(['A'])
    expect(global.fetch).toHaveBeenCalledTimes(1)
  })

  it('retries once after a failed attempt, then gives up with null', async () => {
    vi.useFakeTimers()
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 503 })
      .mockResolvedValueOnce({ ok: false, status: 503 })
    global.fetch = fetchMock

    const pending = fetchParcelData()
    await vi.advanceTimersByTimeAsync(FETCH_RETRY_DELAY_MS)

    expect(await pending).toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(FETCH_MAX_ATTEMPTS)
    vi.useRealTimers()
  })

  it('returns the data from a retry that succeeds', async () => {
    vi.useFakeTimers()
    global.fetch = vi
      .fn()
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ features: [], bbox: null }) })

    const pending = fetchParcelData()
    await vi.advanceTimersByTimeAsync(FETCH_RETRY_DELAY_MS)

    expect(await pending).toEqual({ parcelIds: [], metaIndex: {}, bbox: null })
    vi.useRealTimers()
  })

  it('passes each enabled land action to the parcels endpoint', async () => {
    global.fetch = vi.fn().mockResolvedValue(resp({ features: [] }))

    await fetchParcelData(['CLIG3', 'CSAM3'])

    expect(global.fetch).toHaveBeenCalledWith('/api/map/parcels?enabledLandActions=CLIG3&enabledLandActions=CSAM3')
  })
})

describe('fetchParcelBbox', () => {
  const bbox = { minLng: -2.5, minLat: 51.4, maxLng: -2.3, maxLat: 51.6 }

  it('looks the parcel up by its encoded id and returns its bounds', async () => {
    global.fetch = vi.fn().mockResolvedValue(resp({ bbox }))

    await expect(fetchParcelBbox('SD7148-9160')).resolves.toEqual(bbox)
    expect(global.fetch).toHaveBeenCalledExactlyOnceWith('/api/map/parcels/SD7148-9160/bbox')
  })

  it('passes the signal on, so the caller can abandon the lookup', async () => {
    global.fetch = vi.fn().mockResolvedValue(resp({ bbox }))
    const { signal } = new AbortController()

    await fetchParcelBbox('SD7148-9160', signal)

    expect(global.fetch).toHaveBeenCalledExactlyOnceWith('/api/map/parcels/SD7148-9160/bbox', { signal })
  })

  it.each([
    ['the response is not ok', () => Promise.resolve({ ok: false })],
    ['the response has no bounds', () => Promise.resolve(resp({}))],
    ['the request fails or is aborted', () => Promise.reject(new Error('aborted'))]
  ])('returns null when %s', async (_name, respond) => {
    global.fetch = vi.fn(respond)

    await expect(fetchParcelBbox('SD7148-9160')).resolves.toBeNull()
  })
})
