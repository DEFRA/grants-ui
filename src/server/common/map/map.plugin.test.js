// @ts-nocheck
import { vi } from 'vitest'

const { defaultConfigGet } = vi.hoisted(() => ({
  defaultConfigGet: (/** @type {string} */ key) =>
    key === 'maps.land.tileCacheMaxAgeSeconds' ? 3600 : key === 'baseUrl' ? '' : 'https://land-grants-api'
}))
vi.mock('~/src/config/config.js', () => ({ config: { get: vi.fn(defaultConfigGet) } }))

const mockError = vi.fn()
vi.mock('~/src/server/common/helpers/logging/log.js', () => ({
  error: (...args) => mockError(...args),
  LogCodes: { SYSTEM: { LAND_MAPS_API_KEY_MISSING: { level: 'error', messageFunc: () => 'missing key' } } }
}))

import { config } from '~/src/config/config.js'
import { mapPlugin } from './map.plugin.js'
import { ROUTES } from './map-routes.js'
import { osBasemapQuery, osTileParams, parcelTileParams } from './tile-params.js'
import { parcelsQuery, parcelSearchQuery, parcelBboxParams } from './parcels-query.js'
import { LogCodes } from '~/src/server/common/helpers/logging/log.js'

function makeServer() {
  const routes = []
  return {
    route: vi.fn((r) => routes.push(r)),
    _routes: routes
  }
}

describe('mapPlugin route registration', () => {
  let server

  beforeEach(() => {
    mockError.mockClear()
    config.get.mockImplementation(defaultConfigGet)
    server = makeServer()
    mapPlugin.plugin.register(server)
  })

  it('registers the production map routes', () => {
    expect(server._routes.map((r) => r.path)).toEqual([
      ROUTES.parcels,
      ROUTES.parcelSearch,
      ROUTES.parcelBbox,
      ROUTES.parcelTiles,
      ROUTES.osBasemap,
      ROUTES.osTiles,
      ROUTES.approximateLocation
    ])
  })

  it('requires session auth on land parcel routes and allows public form location lookups', () => {
    for (const route of server._routes.filter((route) => route.path !== ROUTES.approximateLocation)) {
      expect(route.options.auth).toEqual({ mode: 'required', strategy: 'session' })
    }
    expect(server._routes.find((route) => route.path === ROUTES.approximateLocation).options.auth).toBe(false)
  })

  it('wires each route validation schema to the matching route', () => {
    const byPath = Object.fromEntries(server._routes.map((r) => [r.path, r]))
    expect(byPath[ROUTES.osTiles].options.validate).toBe(osTileParams)
    expect(byPath[ROUTES.parcelTiles].options.validate).toBe(parcelTileParams)
    expect(byPath[ROUTES.parcels].options.validate).toBe(parcelsQuery)
    expect(byPath[ROUTES.parcelSearch].options.validate).toBe(parcelSearchQuery)
    expect(byPath[ROUTES.parcelBbox].options.validate).toBe(parcelBboxParams)
    expect(byPath[ROUTES.osBasemap].options.validate).toBe(osBasemapQuery)
  })

  it('logs a startup error when the OS Maps API key is not set', () => {
    config.get.mockImplementation((key) => (key === 'maps.land.apiKey' ? '' : 'x'))

    mapPlugin.plugin.register(makeServer())

    expect(mockError).toHaveBeenCalledWith(LogCodes.SYSTEM.LAND_MAPS_API_KEY_MISSING, {})
  })

  it('does not log when the OS Maps API key is present', () => {
    expect(mockError).not.toHaveBeenCalled()
  })
})
