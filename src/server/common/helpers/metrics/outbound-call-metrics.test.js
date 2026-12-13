import diagnosticsChannel from 'node:diagnostics_channel'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { logHandledError } from '~/src/server/common/helpers/logging/handled-error.js'
import { LogCodes } from '~/src/server/common/helpers/logging/log-codes.js'
import { runWithRequest } from '~/src/server/common/helpers/state/state-with-definition-context.js'
import {
  CHANNELS,
  createOutboundCallMetrics,
  setupOutboundCallMetrics,
  NON_GRANT_SPECIFIC,
  OUTBOUND_CALL_METRIC,
  teardownOutboundCallMetrics,
  UNKNOWN
} from './outbound-call-metrics.js'

vi.mock('~/src/server/common/helpers/logging/handled-error.js', () => ({ logHandledError: vi.fn() }))

const makeRequest = (overrides = {}) => ({
  method: 'GET',
  origin: 'https://example.com:8443',
  path: '/applications/abc-123/status?sbi=800000001',
  ...overrides
})

const dimensions = (overrides = {}) => ({
  host: 'example.com:8443',
  method: 'GET',
  statusClass: '2xx',
  grantCode: NON_GRANT_SPECIFIC,
  ...overrides
})

describe('outbound call metrics', () => {
  let metrics
  let clock
  let outbound

  const complete = (request, statusCode = 200) => {
    outbound.handleHeadersDiagnosticEvent({ request, response: { statusCode } }, CHANNELS.headers)
    outbound.handleTrailersDiagnosticEvent({ request, trailers: [] }, CHANNELS.trailers)
  }

  beforeEach(() => {
    vi.clearAllMocks()
    metrics = { millis: vi.fn() }
    clock = 1000
    outbound = createOutboundCallMetrics({ metrics, now: () => clock })
  })

  it('records a successful request as one OutboundCall metric with low-cardinality dimensions', () => {
    const request = makeRequest()

    outbound.handleCreateDiagnosticEvent({ request }, CHANNELS.create)
    clock = 1040
    outbound.handleHeadersDiagnosticEvent({ request, response: { statusCode: 200 } }, CHANNELS.headers)
    expect(metrics.millis).not.toHaveBeenCalled()
    clock = 1250
    outbound.handleTrailersDiagnosticEvent({ request, trailers: [] }, CHANNELS.trailers)

    expect(metrics.millis).toHaveBeenCalledTimes(1)
    expect(metrics.millis).toHaveBeenCalledWith(OUTBOUND_CALL_METRIC, 250, dimensions())
  })

  it('never puts the path or query string into the metric', () => {
    const request = makeRequest()

    outbound.handleCreateDiagnosticEvent({ request }, CHANNELS.create)
    complete(request)

    expect(JSON.stringify(metrics.millis.mock.calls)).not.toMatch(/abc-123|sbi|800000001/)
  })

  it.each([
    [200, '2xx'],
    [204, '2xx'],
    [302, '3xx'],
    [404, '4xx'],
    [503, '5xx']
  ])('records status %i as statusClass %s', (statusCode, statusClass) => {
    const request = makeRequest()

    outbound.handleCreateDiagnosticEvent({ request }, CHANNELS.create)
    complete(request, statusCode)

    expect(metrics.millis).toHaveBeenCalledWith(OUTBOUND_CALL_METRIC, 0, dimensions({ statusClass }))
  })

  it.each([
    ['no headers were received', undefined],
    ['the status code is invalid', 999]
  ])('records statusClass UNKNOWN when %s', (_description, statusCode) => {
    const request = makeRequest()

    outbound.handleCreateDiagnosticEvent({ request }, CHANNELS.create)
    if (statusCode !== undefined) {
      outbound.handleHeadersDiagnosticEvent({ request, response: { statusCode } }, CHANNELS.headers)
    }
    outbound.handleTrailersDiagnosticEvent({ request }, CHANNELS.trailers)

    expect(metrics.millis).toHaveBeenCalledWith(OUTBOUND_CALL_METRIC, 0, dimensions({ statusClass: UNKNOWN }))
  })

  it('records a failed request once with statusClass error', () => {
    const request = makeRequest({ method: 'post' })

    outbound.handleCreateDiagnosticEvent({ request }, CHANNELS.create)
    clock = 1500
    outbound.handleErrorDiagnosticEvent({ request, error: new Error('aborted') }, CHANNELS.error)

    expect(metrics.millis).toHaveBeenCalledTimes(1)
    expect(metrics.millis).toHaveBeenCalledWith(
      OUTBOUND_CALL_METRIC,
      500,
      dimensions({ method: 'POST', statusClass: 'error' })
    )
  })

  it('records statusClass error when the body fails after headers arrived', () => {
    const request = makeRequest()

    outbound.handleCreateDiagnosticEvent({ request }, CHANNELS.create)
    outbound.handleHeadersDiagnosticEvent({ request, response: { statusCode: 200 } }, CHANNELS.headers)
    outbound.handleErrorDiagnosticEvent({ request, error: new Error('socket hang up') }, CHANNELS.error)

    expect(metrics.millis).toHaveBeenCalledWith(OUTBOUND_CALL_METRIC, 0, dimensions({ statusClass: 'error' }))
  })

  it('does not double-record when multiple terminal events are observed', () => {
    const request = makeRequest()

    outbound.handleCreateDiagnosticEvent({ request }, CHANNELS.create)
    outbound.handleErrorDiagnosticEvent({ request, error: new Error('boom') }, CHANNELS.error)
    outbound.handleTrailersDiagnosticEvent({ request }, CHANNELS.trailers)
    outbound.handleErrorDiagnosticEvent({ request, error: new Error('boom') }, CHANNELS.error)

    expect(metrics.millis).toHaveBeenCalledTimes(1)
  })

  it('removes completed and failed requests from the tracking map', () => {
    const ok = makeRequest()
    const failed = makeRequest()

    outbound.handleCreateDiagnosticEvent({ request: ok }, CHANNELS.create)
    outbound.handleCreateDiagnosticEvent({ request: failed }, CHANNELS.create)
    expect(outbound.requests.size).toBe(2)

    complete(ok)
    expect(outbound.requests.has(ok)).toBe(false)

    outbound.handleErrorDiagnosticEvent({ request: failed }, CHANNELS.error)
    expect(outbound.requests.size).toBe(0)
  })

  it('times concurrent requests independently, such as redirect hops', () => {
    const first = makeRequest()
    const second = makeRequest({ origin: 'https://other.example.com' })

    outbound.handleCreateDiagnosticEvent({ request: first }, CHANNELS.create)
    clock = 1100
    complete(first, 302)
    outbound.handleCreateDiagnosticEvent({ request: second }, CHANNELS.create)
    clock = 1130
    complete(second)

    expect(metrics.millis).toHaveBeenNthCalledWith(1, OUTBOUND_CALL_METRIC, 100, dimensions({ statusClass: '3xx' }))
    expect(metrics.millis).toHaveBeenNthCalledWith(
      2,
      OUTBOUND_CALL_METRIC,
      30,
      dimensions({ host: 'other.example.com' })
    )
  })

  it('ignores events for requests it never saw start', () => {
    const request = makeRequest()

    outbound.handleHeadersDiagnosticEvent({ request, response: { statusCode: 200 } }, CHANNELS.headers)
    outbound.handleTrailersDiagnosticEvent({ request }, CHANNELS.trailers)
    outbound.handleErrorDiagnosticEvent({ request }, CHANNELS.error)

    expect(metrics.millis).not.toHaveBeenCalled()
    expect(outbound.requests.size).toBe(0)
  })

  it.each([undefined, null, {}, { request: null }])('ignores malformed message %o', (message) => {
    outbound.handleCreateDiagnosticEvent(message, CHANNELS.create)
    outbound.handleHeadersDiagnosticEvent(message, CHANNELS.headers)
    outbound.handleTrailersDiagnosticEvent(message, CHANNELS.trailers)
    outbound.handleErrorDiagnosticEvent(message, CHANNELS.error)

    expect(outbound.requests.size).toBe(0)
    expect(metrics.millis).not.toHaveBeenCalled()
    expect(logHandledError).not.toHaveBeenCalled()
  })

  it.each([
    ['missing', {}],
    ['unparseable', { origin: 'not a url', method: '' }]
  ])('uses UNKNOWN for %s request fields', (_description, request) => {
    outbound.handleCreateDiagnosticEvent({ request }, CHANNELS.create)
    outbound.handleTrailersDiagnosticEvent({ request }, CHANNELS.trailers)

    expect(metrics.millis).toHaveBeenCalledWith(OUTBOUND_CALL_METRIC, 0, {
      host: UNKNOWN,
      method: UNKNOWN,
      statusClass: UNKNOWN,
      grantCode: NON_GRANT_SPECIFIC
    })
  })

  describe('host dimension behind a forward proxy', () => {
    const record = (request) => {
      outbound.handleCreateDiagnosticEvent({ request }, CHANNELS.create)
      complete(request)
    }

    it('uses the target host, not the proxy, for proxied plain-HTTP requests', () => {
      record(
        makeRequest({
          origin: 'http://proxy.example.com:3128',
          path: 'http://grants-ui-backend:3001/state/?sbi=800000001'
        })
      )

      expect(metrics.millis).toHaveBeenCalledWith(
        OUTBOUND_CALL_METRIC,
        0,
        dimensions({ host: 'grants-ui-backend:3001' })
      )
      expect(JSON.stringify(metrics.millis.mock.calls)).not.toMatch(/sbi|800000001|proxy/)
    })

    it('uses the origin for tunnelled HTTPS requests, whose path is relative', () => {
      record(makeRequest({ origin: 'https://grants-ui-backend:3001', path: '/state/' }))

      expect(metrics.millis).toHaveBeenCalledWith(
        OUTBOUND_CALL_METRIC,
        0,
        dimensions({ host: 'grants-ui-backend:3001' })
      )
    })
  })

  describe('grantCode dimension', () => {
    const record = () => {
      const request = makeRequest()
      outbound.handleCreateDiagnosticEvent({ request }, CHANNELS.create)
      complete(request)
    }

    it('uses the grant code of the Hapi request that made the call', () => {
      runWithRequest(/** @type {any} */ ({ params: { slug: 'example-grant' } }), record)

      expect(metrics.millis).toHaveBeenCalledWith(OUTBOUND_CALL_METRIC, 0, dimensions({ grantCode: 'example-grant' }))
    })

    it('uses the grant code captured when the call started, not when it ended', () => {
      const request = makeRequest()

      runWithRequest(/** @type {any} */ ({ params: { slug: 'first-grant' } }), () =>
        outbound.handleCreateDiagnosticEvent({ request }, CHANNELS.create)
      )
      runWithRequest(/** @type {any} */ ({ params: { slug: 'second-grant' } }), () => complete(request))

      expect(metrics.millis).toHaveBeenCalledWith(OUTBOUND_CALL_METRIC, 0, dimensions({ grantCode: 'first-grant' }))
    })

    it.each([
      ['outside any Hapi request', undefined],
      ['on a route without a slug', { params: {} }],
      ['on a request without params', {}]
    ])('uses the non-grant-specific placeholder %s', (_description, hapiRequest) => {
      if (hapiRequest) {
        runWithRequest(/** @type {any} */ (hapiRequest), record)
      } else {
        record()
      }

      expect(metrics.millis).toHaveBeenCalledWith(OUTBOUND_CALL_METRIC, 0, dimensions())
    })
  })

  describe('failure handling', () => {
    it('logs a warning instead of throwing when the metrics logger throws', () => {
      const error = new Error('metrics down')
      metrics.millis.mockImplementation(() => {
        throw error
      })
      const request = makeRequest()

      outbound.handleCreateDiagnosticEvent({ request }, CHANNELS.create)

      expect(() => outbound.handleTrailersDiagnosticEvent({ request }, CHANNELS.trailers)).not.toThrow()
      expect(outbound.requests.size).toBe(0)
      expect(logHandledError).toHaveBeenCalledWith(error, undefined, {
        fallbackCode: LogCodes.SYSTEM.OUTBOUND_CALL_METRICS_FAILED,
        fallbackDetails: { channel: CHANNELS.trailers }
      })
    })

    it('logs a warning instead of throwing when the clock throws', () => {
      const error = new Error('clock broken')
      outbound = createOutboundCallMetrics({
        metrics,
        now: () => {
          throw error
        }
      })

      expect(() => outbound.handleCreateDiagnosticEvent({ request: makeRequest() }, CHANNELS.create)).not.toThrow()
      expect(logHandledError).toHaveBeenCalledWith(error, undefined, {
        fallbackCode: LogCodes.SYSTEM.OUTBOUND_CALL_METRICS_FAILED,
        fallbackDetails: { channel: CHANNELS.create }
      })
    })

    it('does not log anything for a normal request', () => {
      const request = makeRequest()

      outbound.handleCreateDiagnosticEvent({ request }, CHANNELS.create)
      complete(request)

      expect(logHandledError).not.toHaveBeenCalled()
    })
  })

  describe('install', () => {
    it('subscribes each channel to its handler once and unsubscribes on uninstall', () => {
      const channels = { subscribe: vi.fn(), unsubscribe: vi.fn() }
      outbound = createOutboundCallMetrics({ metrics, channels })

      outbound.install()
      outbound.install()

      const expected = [
        [CHANNELS.create, outbound.handleCreateDiagnosticEvent],
        [CHANNELS.headers, outbound.handleHeadersDiagnosticEvent],
        [CHANNELS.trailers, outbound.handleTrailersDiagnosticEvent],
        [CHANNELS.error, outbound.handleErrorDiagnosticEvent]
      ]
      expect(channels.subscribe.mock.calls).toEqual(expected)

      outbound.uninstall()
      expect(channels.unsubscribe.mock.calls).toEqual(expected)
    })
  })

  describe('setupOutboundCallMetrics', () => {
    afterEach(() => {
      teardownOutboundCallMetrics()
    })

    it('records events published on the real Undici diagnostic channels', () => {
      setupOutboundCallMetrics(metrics)
      const request = makeRequest()

      diagnosticsChannel.channel(CHANNELS.create).publish({ request })
      diagnosticsChannel.channel(CHANNELS.headers).publish({ request, response: { statusCode: 404 } })
      expect(metrics.millis).not.toHaveBeenCalled()

      diagnosticsChannel.channel(CHANNELS.trailers).publish({ request })

      expect(metrics.millis).toHaveBeenCalledTimes(1)
      expect(metrics.millis).toHaveBeenCalledWith(
        OUTBOUND_CALL_METRIC,
        expect.any(Number),
        dimensions({ statusClass: '4xx' })
      )
    })

    it('is idempotent so repeated startup does not double-record', () => {
      const first = setupOutboundCallMetrics(metrics)
      const second = setupOutboundCallMetrics({ millis: vi.fn() })
      expect(second).toBe(first)

      const request = makeRequest()
      diagnosticsChannel.channel(CHANNELS.create).publish({ request })
      diagnosticsChannel.channel(CHANNELS.error).publish({ request, error: new Error('x') })

      expect(metrics.millis).toHaveBeenCalledTimes(1)
    })

    it('times a real fetch call end to end with all dimensions', async () => {
      const { createServer } = await import('node:http')
      const server = createServer((_req, res) => {
        res.statusCode = 201
        res.end('ok')
      })
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
      const { port } = /** @type {import('node:net').AddressInfo} */ (server.address())

      try {
        setupOutboundCallMetrics(metrics)
        const hapiRequest = /** @type {any} */ ({ params: { slug: 'example-grant' } })
        await runWithRequest(hapiRequest, async () => {
          const response = await fetch(`http://127.0.0.1:${port}/ping?a=b`, { method: 'POST' })
          await response.text()
        })
        await vi.waitFor(() => expect(metrics.millis).toHaveBeenCalledTimes(1))
        expect(metrics.millis).toHaveBeenCalledWith(OUTBOUND_CALL_METRIC, expect.any(Number), {
          host: `127.0.0.1:${port}`,
          method: 'POST',
          statusClass: '2xx',
          grantCode: 'example-grant'
        })
      } finally {
        await new Promise((resolve) => server.close(resolve))
      }
    })
  })
})
