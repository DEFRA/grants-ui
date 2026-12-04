import { createServer } from 'node:http'
import { once } from 'node:events'
import { Readable } from 'node:stream'
import Hapi from '@hapi/hapi'
import { unauthorized } from '@hapi/boom'
import h2o2 from '@hapi/h2o2'
import { config } from '~/src/config/config.js'
import { log, LogCodes } from '~/src/server/common/helpers/logging/log.js'
import { osTileProxyHandler } from './os-tile-proxy.js'
import { osTileParams } from './tile-params.js'
import { ROUTES } from './map-routes.js'

vi.unmock('@hapi/h2o2')
vi.unmock('@hapi/wreck')

vi.mock('~/src/config/config.js', () => ({ config: { get: vi.fn() } }))

const tile = Buffer.from([137, 80, 78, 71])
let upstream
let server
let respond
let seen
let baseUrl

beforeAll(async () => {
  upstream = createServer((request, response) => {
    seen = { url: request.url, headers: request.headers }
    respond(request, response)
  })
  upstream.listen(0, '127.0.0.1')
  await once(upstream, 'listening')
  baseUrl = `http://127.0.0.1:${upstream.address().port}`

  server = Hapi.server()
  await server.register(h2o2)
  server.auth.scheme('test-session', () => ({
    authenticate(request, h) {
      return request.headers['x-test-session']
        ? h.authenticated({ credentials: { sbi: 'test-business' } })
        : h.unauthenticated(unauthorized())
    }
  }))
  server.auth.strategy('session', 'test-session')
  server.route({
    method: 'GET',
    path: ROUTES.osTiles,
    options: { auth: { mode: 'required', strategy: 'session' }, validate: osTileParams },
    handler: osTileProxyHandler
  })
})

afterAll(async () => {
  await server?.stop()
  upstream?.closeAllConnections()
  if (upstream?.listening) {
    await new Promise((resolve) => upstream.close(resolve))
  }
})

beforeEach(() => {
  vi.clearAllMocks()
  seen = undefined
  config.get.mockImplementation(
    (key) =>
      ({
        'maps.land.baseUrl': `${baseUrl}/maps/raster/v1/zxy`,
        'maps.land.apiKey': 'test-os-key',
        'maps.land.tileCacheMaxAgeSeconds': 3600
      })[key]
  )
  respond = (_request, response) => {
    response.writeHead(200, { 'content-type': 'image/png', 'content-length': tile.length })
    response.end(tile)
  }
})

const inject = (url = '/api/map/os-tiles/12/100/200', headers = {}) =>
  server.inject({ url, headers: { 'x-test-session': 'present', ...headers } })

it('streams the tile through the real h2o2 plugin with its content headers and configured caching', async () => {
  const response = await inject()

  expect(seen.url).toBe('/maps/raster/v1/zxy/Outdoor_3857/12/100/200.png?key=test-os-key')
  expect(response.statusCode).toBe(200)
  expect(response.rawPayload).toEqual(tile)
  expect(response.headers['content-type']).toBe('image/png')
  expect(response.headers['content-length']).toBe(tile.length)
  expect(response.headers['cache-control']).toBe('public, max-age=3600')
  expect(log).not.toHaveBeenCalled()
})

it('streams without an upstream Content-Length and defaults a missing Content-Type to image/png', async () => {
  respond = (_request, response) => {
    response.write(tile.subarray(0, 2))
    response.end(tile.subarray(2))
  }

  const response = await inject()

  expect(response.statusCode).toBe(200)
  expect(response.rawPayload).toEqual(tile)
  expect(response.headers['content-type']).toBe('image/png')
})

it('uses the configured cache duration', async () => {
  config.get.mockReturnValueOnce(`${baseUrl}/maps/raster/v1/zxy`)
  config.get.mockReturnValueOnce('test-os-key')
  config.get.mockReturnValueOnce(60)

  expect((await inject()).headers['cache-control']).toBe('public, max-age=60')
})

it('does not forward browser credentials, trace headers or arbitrary query parameters', async () => {
  const response = await inject('/api/map/os-tiles/12/100/200?key=browser-key&layer=other', {
    cookie: 'session=browser-secret',
    authorization: 'Bearer browser-secret',
    'x-cdp-request-id': 'browser-trace-id'
  })

  expect(seen.headers).not.toHaveProperty('cookie')
  expect(seen.headers).not.toHaveProperty('authorization')
  expect(seen.headers).not.toHaveProperty('x-cdp-request-id')
  expect(seen.url).toBe('/maps/raster/v1/zxy/Outdoor_3857/12/100/200.png?key=test-os-key')
  expect(JSON.stringify(response.headers)).not.toContain('test-os-key')
})

it('does not forward arbitrary upstream headers', async () => {
  respond = (_request, response) => {
    response.writeHead(200, {
      'content-type': 'image/png',
      'set-cookie': 'os-session=secret',
      location: 'https://example.test/?key=test-os-key',
      'cache-control': 'private, max-age=1'
    })
    response.end(tile)
  }

  const response = await inject()

  expect(response.headers).not.toHaveProperty('set-cookie')
  expect(response.headers).not.toHaveProperty('location')
  expect(response.headers['cache-control']).toBe('public, max-age=3600')
})

it.each([301, 401, 403, 404, 429, 500])(
  'preserves upstream %s without exposing its body, redirect or API key',
  async (status) => {
    respond = (_request, response) => {
      response.writeHead(status, { location: 'https://example.test/?key=test-os-key' })
      response.end('upstream diagnostic containing test-os-key')
    }

    const response = await inject()

    expect(response.statusCode).toBe(status)
    expect(response.payload).toBe('')
    expect(response.headers).not.toHaveProperty('location')
    expect(response.headers['cache-control']).not.toContain('public')
    expect(log).toHaveBeenCalledExactlyOnceWith(
      LogCodes.SYSTEM.EXTERNAL_API_ERROR,
      {
        endpoint: `${baseUrl}/maps/raster/v1/zxy/Outdoor_3857/12/100/200.png`,
        service: 'os-maps',
        upstreamStatus: status,
        errorMessage: 'OS basemap tile request failed'
      },
      expect.anything()
    )
    expect(JSON.stringify(log.mock.calls.map(([, details]) => details))).not.toContain('test-os-key')
  }
)

it.each([204, 205])('returns 502 for a bodyless successful upstream %s', async (status) => {
  respond = (_request, response) => {
    response.writeHead(status)
    response.end()
  }

  const response = await inject()

  expect(response.statusCode).toBe(502)
  expect(response.payload).toBe('')
  expect(log).toHaveBeenCalledTimes(1)
})

it('returns 503 and logs once when the upstream connection fails', async () => {
  respond = (request) => request.socket.destroy()

  const response = await inject()

  expect(response.statusCode).toBe(503)
  expect(response.payload).toBe('')
  expect(log).toHaveBeenCalledExactlyOnceWith(
    LogCodes.SYSTEM.EXTERNAL_API_ERROR,
    {
      endpoint: `${baseUrl}/maps/raster/v1/zxy/Outdoor_3857/12/100/200.png`,
      service: 'os-maps',
      upstreamStatus: null,
      errorMessage: 'OS basemap tile request failed'
    },
    expect.anything()
  )
})

it.each([undefined, { statusCode: 504 }])(
  'sanitises transport errors which contain the key-bearing URL (%j)',
  (output) => {
    const error = Object.assign(new Error(`connection failed: ${baseUrl}/?key=test-os-key`), {
      output,
      trace: [`${baseUrl}/?key=test-os-key`]
    })
    const h = { response: vi.fn().mockReturnThis(), code: vi.fn().mockReturnThis() }
    const discarded = Readable.from(['secret body'])

    osTileProxyHandler.proxy.onResponse(error, discarded, { params: { z: 12, x: 100, y: 200 } }, h)

    expect(discarded.destroyed).toBe(true)
    expect(h.code).toHaveBeenCalledWith(503)
    expect(log).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(log.mock.calls.map(([, details]) => details))).not.toContain('test-os-key')
  }
)

it('rejects an unauthenticated request before contacting OS', async () => {
  const response = await server.inject('/api/map/os-tiles/12/100/200')

  expect(response.statusCode).toBe(401)
  expect(seen).toBeUndefined()
})

it.each(['/api/map/os-tiles/17/0/0', '/api/map/os-tiles/12/4096/0', '/api/map/os-tiles/12/0/-1'])(
  'rejects invalid coordinates at %s before contacting OS',
  async (url) => {
    expect((await inject(url)).statusCode).toBe(400)
    expect(seen).toBeUndefined()
  }
)
