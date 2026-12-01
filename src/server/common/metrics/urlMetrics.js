import diagnosticsChannel from 'node:diagnostics_channel'
import { performance } from 'node:perf_hooks'

import { logHandledError } from '~/src/server/common/helpers/logging/handled-error.js'
import { LogCodes } from '~/src/server/common/helpers/logging/log-codes.js'
import { currentRequest } from '~/src/server/common/helpers/state/state-with-definition-context.js'

export const OUTBOUND_CALL_METRIC = 'OutboundCall'

export const CHANNELS = {
  create: 'undici:request:create',
  headers: 'undici:request:headers',
  trailers: 'undici:request:trailers',
  error: 'undici:request:error'
}

export const NON_GRANT_SPECIFIC = 'non-grant-specific'
export const UNKNOWN = 'UNKNOWN'
export const ERROR_STATUS_CLASS = 'error'

const ABSOLUTE_HTTP_URL = /^https?:\/\//i

// Through a forward proxy (`HTTP_PROXY`), a plain-HTTP request has the proxy as its
// `origin` and the absolute target URL as its `path`, so prefer the target's host.
/** @param {{ origin?: unknown, path?: unknown }} request */
const hostOf = ({ origin, path }) => {
  const target = typeof path === 'string' && ABSOLUTE_HTTP_URL.test(path) ? path : String(origin ?? '')
  return URL.canParse(target) ? new URL(target).host || UNKNOWN : UNKNOWN
}

const methodOf = (method) => (typeof method === 'string' && method ? method.toUpperCase() : UNKNOWN)

const ABOVE_STATUS_CODE_RANGE = 600
const statusClassOf = (statusCode) =>
  Number.isInteger(statusCode) && statusCode >= 100 && statusCode < ABOVE_STATUS_CODE_RANGE
    ? `${Math.floor(statusCode / 100)}xx`
    : UNKNOWN

// Undici publishes `request:create` synchronously in the caller's async context, so
// the Hapi request bound by `bindRequestContext` is available here. As in
// `getGrantCode`, grant journey routes carry the grant code in the `slug` param.
const currentGrantCode = () => currentRequest()?.params?.slug || NON_GRANT_SPECIFIC

/** @param {unknown} message */
const requestOf = (message) => /** @type {{ request?: object } | undefined} */ (message)?.request

/**
 * A throwing diagnostics channel subscriber becomes an uncaught exception, so
 * metrics failures are logged and never allowed to reach the request.
 * @param {(message: unknown) => void} handler
 * @returns {(message: unknown, channelName: string | symbol) => void}
 */
const withFailureLogging = (handler) => (message, channelName) => {
  try {
    handler(message)
  } catch (error) {
    logHandledError(error, undefined, {
      fallbackCode: LogCodes.SYSTEM.OUTBOUND_CALL_METRICS_FAILED,
      fallbackDetails: { channel: String(channelName) }
    })
  }
}

/**
 * Turns Undici request lifecycle events into metrics: tracks each request from
 * `create`, notes its status code on `headers`, and records it on `trailers` or `error`.
 * @param {object} options
 * @param {Pick<import('@defra/cdp-metrics').Metrics, 'millis'>} options.metrics
 * @param {() => number} options.now
 */
function createRequestTracker({ metrics, now }) {
  /** @type {Map<object, { startedAt: number, host: string, method: string, grantCode: string, statusCode?: number }>} */
  const requests = new Map()

  const record = (request, statusClass) => {
    const entry = request && requests.get(request)
    if (!entry) {
      return
    }

    requests.delete(request)
    const { startedAt, host, method, grantCode } = entry
    // Fire and forget: CDP Metrics logs its own failures and never rejects.
    metrics.millis(OUTBOUND_CALL_METRIC, now() - startedAt, { host, method, statusClass, grantCode })
  }

  const handleCreateDiagnosticEvent = withFailureLogging((message) => {
    const request = /** @type {{ origin?: unknown, path?: unknown, method?: unknown } | undefined} */ (
      requestOf(message)
    )
    if (!request) {
      return
    }

    requests.set(request, {
      startedAt: now(),
      host: hostOf(request),
      method: methodOf(request.method),
      grantCode: currentGrantCode()
    })
  })

  const handleHeadersDiagnosticEvent = withFailureLogging((message) => {
    const request = requestOf(message)
    const entry = request && requests.get(request)
    if (entry) {
      entry.statusCode = /** @type {{ response?: { statusCode?: number } }} */ (message).response?.statusCode
    }
  })

  const handleTrailersDiagnosticEvent = withFailureLogging((message) => {
    const request = requestOf(message)
    record(request, statusClassOf(request && requests.get(request)?.statusCode))
  })

  const handleErrorDiagnosticEvent = withFailureLogging((message) => {
    record(requestOf(message), ERROR_STATUS_CLASS)
  })

  return {
    handleCreateDiagnosticEvent,
    handleHeadersDiagnosticEvent,
    handleTrailersDiagnosticEvent,
    handleErrorDiagnosticEvent,
    requests
  }
}

/**
 * Times outbound Undici (and therefore Node `fetch`) requests from creation until the
 * response body is received or the request fails, recording each as a single
 * {@link OUTBOUND_CALL_METRIC} `millis` metric with these dimensions:
 *
 * - `host`: the called host and port, for example `grants-ui-backend:3001`
 * - `method`: the HTTP method
 * - `statusClass`: `2xx` to `5xx`, `error` for failed requests, or `UNKNOWN`
 * - `grantCode`: the grant journey that made the call, or {@link NON_GRANT_SPECIFIC}
 *
 * Each Undici request is tracked separately, so redirects produce one metric per hop.
 * @param {object} options
 * @param {Pick<import('@defra/cdp-metrics').Metrics, 'millis'>} options.metrics
 * @param {() => number} [options.now]
 * @param {Pick<typeof diagnosticsChannel, 'subscribe' | 'unsubscribe'>} [options.channels]
 */
export function createOutboundCallMetrics({ metrics, now = () => performance.now(), channels = diagnosticsChannel }) {
  const tracker = createRequestTracker({ metrics, now })
  /** @type {Array<[string, (message: unknown, channelName: string | symbol) => void]>} */
  let subscriptions = []

  function install() {
    if (subscriptions.length) {
      return api
    }
    subscriptions = [
      [CHANNELS.create, tracker.handleCreateDiagnosticEvent],
      [CHANNELS.headers, tracker.handleHeadersDiagnosticEvent],
      [CHANNELS.trailers, tracker.handleTrailersDiagnosticEvent],
      [CHANNELS.error, tracker.handleErrorDiagnosticEvent]
    ]
    for (const [name, handler] of subscriptions) {
      channels.subscribe(name, handler)
    }
    return api
  }

  function uninstall() {
    for (const [name, handler] of subscriptions) {
      channels.unsubscribe(name, handler)
    }
    subscriptions = []
    tracker.requests.clear()
  }

  const api = { install, uninstall, ...tracker }
  return api
}

/** @type {ReturnType<typeof createOutboundCallMetrics> | undefined} */
let installed

/**
 * Installs process-wide outbound call timing. Idempotent: repeat calls (for example
 * when `createServer` runs more than once) return the existing installation rather
 * than subscribing again and double-recording.
 * @param {Pick<import('@defra/cdp-metrics').Metrics, 'millis'>} metrics
 */
export function installOutboundCallMetrics(metrics) {
  installed ??= createOutboundCallMetrics({ metrics }).install()
  return installed
}

/** Removes the process-wide installation. Intended for tests. */
export function uninstallOutboundCallMetrics() {
  installed?.uninstall()
  installed = undefined
}
