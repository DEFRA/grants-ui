import { Writable } from 'node:stream'
import Hapi from '@hapi/hapi'
import { tracing } from '@defra/hapi-tracing'

const TRACING_HEADER = 'x-cdp-request-id'

describe('requestLogger request ID logging', () => {
  /** @type {import('@hapi/hapi').Server} */
  let server
  /** @type {Record<string, any>[]} */
  let lines

  beforeEach(async () => {
    // isDebugMode and the formatter are computed at import, so pin them before importing.
    vi.stubEnv('LOG_ENABLED', 'true')
    vi.stubEnv('LOG_LEVEL', 'info')
    vi.stubEnv('LOG_FORMAT', 'ecs')
    vi.resetModules()
    const { requestLogger } = await import('./request-logger.js')
    // The global test setup mocks hapi-pino; this test needs the real plugin.
    const { default: hapiPino } = /** @type {{ default: import('@hapi/hapi').Plugin<any> }} */ (
      await vi.importActual('hapi-pino')
    )

    lines = []
    const stream = new Writable({
      write(chunk, _encoding, callback) {
        lines.push(
          ...chunk
            .toString()
            .split('\n')
            .filter(Boolean)
            .map((line) => JSON.parse(line))
        )
        callback()
      }
    })

    server = Hapi.server()
    await server.register([
      { plugin: hapiPino, options: { ...requestLogger.options, stream } },
      { plugin: tracing.plugin, options: { tracingHeader: TRACING_HEADER } }
    ])
    server.route({
      method: 'GET',
      path: '/test',
      handler: (request) => {
        request.logger.info('in handler')
        return 'ok'
      }
    })
    await server.initialize()
  })

  afterEach(async () => {
    await server.stop()
    vi.unstubAllEnvs()
    vi.resetModules()
  })

  // Hapi reports the method in lower case, so match case-insensitively.
  const findLine = (prefix) =>
    lines.find((line) =>
      String(line.message ?? line.msg)
        .toLowerCase()
        .startsWith(prefix.toLowerCase())
    )

  // hapi-pino writes the completion log on Hapi's 'response' event, which can follow the inject result.
  const waitForCompletionLine = () =>
    vi.waitFor(() => {
      const line = findLine('[response] GET /test 200')
      if (!line) {
        throw new Error(`No completion log yet: ${JSON.stringify(lines)}`)
      }
      return line
    })

  test('the completion log and request-scoped logs carry the request ID', async () => {
    await server.inject({ method: 'GET', url: '/test', headers: { [TRACING_HEADER]: 'trace-123' } })

    const completion = await waitForCompletionLine()
    expect(completion?.req?.headers?.[TRACING_HEADER]).toBe('trace-123')

    const handlerLine = findLine('in handler')
    expect(handlerLine?.trace?.id).toBe('trace-123')
    expect(handlerLine?.req?.headers?.[TRACING_HEADER]).toBe('trace-123')
  })

  test('logs carry no request ID when the inbound request has none', async () => {
    await server.inject({ method: 'GET', url: '/test' })

    const completion = await waitForCompletionLine()
    expect(completion?.req).toBeDefined()
    expect(completion?.req?.headers).toBeUndefined()
    expect(completion?.trace).toBeUndefined()
  })
})
