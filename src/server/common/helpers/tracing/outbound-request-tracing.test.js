import http from 'node:http'
import diagnosticsChannel from 'node:diagnostics_channel'
import Hapi from '@hapi/hapi'
import { tracing } from '@defra/hapi-tracing'
import { config } from '~/src/config/config.js'
import { log, LogCodes } from '~/src/server/common/helpers/logging/log.js'
import {
  onUndiciRequestCreate,
  setupOutboundRequestTracing,
  teardownOutboundRequestTracing
} from './outbound-request-tracing.js'

const TRACING_HEADER = 'x-cdp-request-id'

// The global test setup mocks Wreck; these tests need real outgoing requests.
const { default: Wreck } = /** @type {{ default: typeof import('@hapi/wreck') }} */ (
  await vi.importActual('@hapi/wreck')
)

/**
 * Starts an HTTP server that records the tracing header of every request, keyed by path.
 * @param {number} [delayMs]
 */
const startRecordingServer = async (delayMs = 0) => {
  /** @type {Map<string, string | string[] | undefined>} */
  const received = new Map()
  let connections = 0
  const server = http.createServer((req, res) => {
    received.set(String(req.url), req.headers[TRACING_HEADER])
    setTimeout(() => res.end('ok'), delayMs)
  })
  server.on('connection', () => {
    connections++
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)))
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address())
  return {
    url: `http://127.0.0.1:${port}`,
    received,
    connections: () => connections,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections()
        server.close(() => resolve(undefined))
      })
  }
}

describe('outbound request tracing', () => {
  /** @type {Awaited<ReturnType<typeof startRecordingServer>>} */
  let internal
  /** @type {Awaited<ReturnType<typeof startRecordingServer>>} */
  let thirdParty
  /** @type {Awaited<ReturnType<typeof startRecordingServer>>} */
  let defraId
  /** @type {import('@hapi/hapi').Server} */
  let server
  /** @type {http.Agent} */
  let keepAliveAgent
  /** @type {(request: import('@hapi/hapi').Request) => Promise<void>} */
  let routeAction
  /** @type {Record<string, string>} */
  let configOverrides

  beforeEach(async () => {
    internal = await startRecordingServer(20)
    thirdParty = await startRecordingServer()
    defraId = await startRecordingServer()
    keepAliveAgent = new http.Agent({ keepAlive: true, maxSockets: 1 })

    configOverrides = {}
    const originalGet = config.get.bind(config)
    vi.spyOn(config, 'get').mockImplementation((key) => {
      if (key in configOverrides) {
        return configOverrides[key]
      }
      if (key === 'gas.apiEndpoint') {
        return `${internal.url}/api`
      }
      if (key === 'session.cache.apiEndpoint') {
        return ''
      }
      if (key === 'defraId.wellKnownUrl') {
        return `${defraId.url}/.well-known/openid-configuration`
      }
      return originalGet(key)
    })
    setupOutboundRequestTracing()

    server = Hapi.server()
    await server.register({ plugin: tracing.plugin, options: { tracingHeader: TRACING_HEADER } })
    server.route({
      method: 'GET',
      path: '/test',
      handler: async (request) => {
        await routeAction(request)
        return 'done'
      }
    })
  })

  afterEach(async () => {
    teardownOutboundRequestTracing()
    vi.restoreAllMocks()
    keepAliveAgent.destroy()
    await server.stop()
    await internal.close()
    await thirdParty.close()
    await defraId.close()
  })

  const injectWithTraceId = (traceId) =>
    server.inject({ method: 'GET', url: '/test', headers: traceId ? { [TRACING_HEADER]: traceId } : {} })

  test('forwards the header to an internal service with fetch and Wreck', async () => {
    routeAction = async () => {
      await (await fetch(`${internal.url}/fetch`)).text()
      await Wreck.get(`${internal.url}/wreck`)
    }

    const res = await injectWithTraceId('trace-1')

    expect(res.statusCode).toBe(200)
    expect(internal.received.get('/fetch')).toBe('trace-1')
    expect(internal.received.get('/wreck')).toBe('trace-1')
  })

  // Listed explicitly (not read from TRACED_ENDPOINT_CONFIG_KEYS) so that dropping or mistyping a
  // service's config key fails here. Land Grants and Grant Scoring were traced by hand before.
  test.each([
    ['grants-ui-backend', 'session.cache.apiEndpoint'],
    ['gas', 'gas.apiEndpoint'],
    ['dal', 'consolidatedView.apiEndpoint'],
    ['land-grants-api', 'landGrants.grantsServiceApiEndpoint'],
    ['grant-scoring-api', 'scoring.serviceUrl'],
    ['agreements-ui', 'agreements.uiUrl'],
    ['defra-id', 'defraId.wellKnownUrl']
  ])('forwards the header to %s, configured by %s', async (_service, configKey) => {
    configOverrides[configKey] = `${thirdParty.url}/service`
    setupOutboundRequestTracing()
    routeAction = async () => {
      await (await fetch(`${thirdParty.url}/fetch`)).text()
      await Wreck.get(`${thirdParty.url}/wreck`)
    }

    await injectWithTraceId('trace-1')

    expect(thirdParty.received.get('/fetch')).toBe('trace-1')
    expect(thirdParty.received.get('/wreck')).toBe('trace-1')
  })

  test('forwards the header to Defra ID with Wreck', async () => {
    routeAction = async () => {
      await Wreck.post(`${defraId.url}/token`)
    }

    await injectWithTraceId('trace-1')

    expect(defraId.received.get('/token')).toBe('trace-1')
  })

  test('does not send the header to a third-party service', async () => {
    routeAction = async () => {
      await (await fetch(`${thirdParty.url}/fetch`)).text()
      await Wreck.get(`${thirdParty.url}/wreck`)
    }

    await injectWithTraceId('trace-1')

    expect(thirdParty.received.has('/fetch')).toBe(true)
    expect(thirdParty.received.get('/fetch')).toBeUndefined()
    expect(thirdParty.received.has('/wreck')).toBe(true)
    expect(thirdParty.received.get('/wreck')).toBeUndefined()
  })

  test('does not send the header when the inbound request has none', async () => {
    routeAction = async () => {
      await (await fetch(`${internal.url}/fetch`)).text()
      await Wreck.get(`${internal.url}/wreck`)
    }

    await injectWithTraceId(undefined)

    expect(internal.received.get('/fetch')).toBeUndefined()
    expect(internal.received.get('/wreck')).toBeUndefined()
  })

  test('does not send the header outside a request', async () => {
    await (await fetch(`${internal.url}/fetch`)).text()
    await Wreck.get(`${internal.url}/wreck`)

    expect(internal.received.has('/fetch')).toBe(true)
    expect(internal.received.get('/fetch')).toBeUndefined()
    expect(internal.received.get('/wreck')).toBeUndefined()
  })

  test('does not overwrite or duplicate a header the caller set', async () => {
    routeAction = async () => {
      await (await fetch(`${internal.url}/fetch`, { headers: { [TRACING_HEADER]: 'caller' } })).text()
      await Wreck.get(`${internal.url}/wreck`, { headers: { [TRACING_HEADER]: 'caller' } })
    }

    await injectWithTraceId('trace-1')

    expect(internal.received.get('/fetch')).toBe('caller')
    expect(internal.received.get('/wreck')).toBe('caller')
  })

  test('adds the header to a proxied request whose path is an absolute internal URL', async () => {
    const fakeRequest = {
      origin: 'http://proxy.example:3128',
      path: `${internal.url}/api/thing`,
      headers: ['accept', 'application/json'],
      addHeader: vi.fn()
    }
    routeAction = async () => onUndiciRequestCreate({ request: fakeRequest })

    await injectWithTraceId('trace-1')

    expect(fakeRequest.addHeader).toHaveBeenCalledWith(TRACING_HEADER, 'trace-1')
  })

  test('adds the header to a CDP service outside the allowlist, but not to an external host', async () => {
    const requestTo = (origin) => ({ origin, path: '/api/thing', headers: [], addHeader: vi.fn() })
    const cdpRequest = requestTo('https://example-api.dev.cdp-int.defra.cloud')
    const externalRequest = requestTo('https://api.os.uk')
    routeAction = async () => {
      onUndiciRequestCreate({ request: cdpRequest })
      onUndiciRequestCreate({ request: externalRequest })
    }

    await injectWithTraceId('trace-1')

    expect(cdpRequest.addHeader).toHaveBeenCalledWith(TRACING_HEADER, 'trace-1')
    expect(externalRequest.addHeader).not.toHaveBeenCalled()
  })

  test('logs the resolved allowlist: each traced service by name, and those with no URL', () => {
    configOverrides['consolidatedView.apiEndpoint'] = 'not a url'
    configOverrides['landGrants.grantsServiceApiEndpoint'] = 'https://land-grants.example/api/v1'
    configOverrides['scoring.serviceUrl'] = 'https://scoring.example'
    configOverrides['agreements.uiUrl'] = ''
    vi.mocked(log).mockClear()

    setupOutboundRequestTracing()

    expect(log).toHaveBeenCalledTimes(1)
    expect(log).toHaveBeenCalledWith(LogCodes.SYSTEM.OUTBOUND_TRACING_ALLOWLIST, {
      traced: ['gas', 'land-grants-api', 'grant-scoring-api', 'defra-id'],
      notConfigured: ['grants-ui-backend', 'dal', 'agreements-ui']
    })
  })

  test('subscribes only once when set up twice', () => {
    const subscribe = vi.spyOn(diagnosticsChannel, 'subscribe')

    setupOutboundRequestTracing()

    expect(subscribe).not.toHaveBeenCalled()
  })

  test('keeps each request ID separate across concurrent requests on reused connections', async () => {
    let arrived = 0
    /** @type {() => void} */
    let releaseBarrier = () => {}
    const barrier = new Promise((resolve) => {
      releaseBarrier = () => resolve(undefined)
    })

    routeAction = async (request) => {
      const traceId = request.headers[TRACING_HEADER]
      arrived++
      if (arrived === 2) {
        releaseBarrier()
      }
      await barrier
      await Promise.all(
        [1, 2].flatMap((n) => [
          fetch(`${internal.url}/${traceId}/fetch-${n}`).then((res) => res.text()),
          Wreck.get(`${internal.url}/${traceId}/wreck-${n}`, { agent: keepAliveAgent })
        ])
      )
    }

    const [resA, resB] = await Promise.all([injectWithTraceId('trace-a'), injectWithTraceId('trace-b')])

    expect(resA.statusCode).toBe(200)
    expect(resB.statusCode).toBe(200)
    expect(internal.received.size).toBe(8)
    for (const [path, header] of internal.received) {
      expect(header).toBe(path.split('/')[1])
    }
    expect(internal.connections()).toBeLessThan(internal.received.size)
  })
})
