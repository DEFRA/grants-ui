import diagnosticsChannel from 'node:diagnostics_channel'
import { getTraceId } from '@defra/hapi-tracing'
import { config } from '~/src/config/config.js'
import { log, LogCodes } from '~/src/server/common/helpers/logging/log.js'
import { isCdpHttpsUrl } from '~/src/server/common/helpers/http/cdp-url.js'

/**
 * The services that receive the tracing header, by name, with the config key
 * holding each one's endpoint: the internal (CDP) services plus Defra ID.
 * Other third-party services (Entra, OS, AWS) are deliberately absent: the
 * header is never sent to them. Any https `*.cdp-int.defra.cloud` origin is
 * traced as well, so a CDP service called without a config key here (such as
 * a `cdpService` configured for an API invocation) needs no entry. To trace a
 * new internal service reached through another URL, add it here.
 * @type {Readonly<Record<string, string>>}
 */
export const TRACED_ENDPOINT_CONFIG_KEYS = Object.freeze({
  'grants-ui-backend': 'session.cache.apiEndpoint',
  gas: 'gas.apiEndpoint',
  dal: 'consolidatedView.apiEndpoint',
  'land-grants-api': 'landGrants.grantsServiceApiEndpoint',
  'grant-scoring-api': 'scoring.serviceUrl',
  'agreements-ui': 'agreements.uiUrl',
  'defra-id': 'defraId.wellKnownUrl'
})

const UNDICI_REQUEST_CREATE = 'undici:request:create'
const HTTP_CLIENT_REQUEST_CREATED = 'http.client.request.created'
const ABSOLUTE_URL = /^https?:\/\//i

/** @type {{ header: string, tracedOrigins: Set<string> }} */
let settings = { header: '', tracedOrigins: new Set() }
let subscribed = false

/**
 * @param {unknown} value
 * @returns {string | null} The URL origin, or null when the value is not a URL
 */
const toOrigin = (value) => {
  const url = value instanceof URL ? value.href : value
  if (typeof url !== 'string' || !url) {
    return null
  }
  try {
    return new URL(url).origin
  } catch {
    return null
  }
}

/**
 * @returns {{ name: string, origin: string | null }[]} Each traced service with
 * the origin of its configured endpoint, or null when it has no URL configured
 */
const resolveTracedServices = () =>
  Object.entries(TRACED_ENDPOINT_CONFIG_KEYS).map(([name, key]) => ({
    name,
    origin: toOrigin(config.get(key))
  }))

/**
 * @param {string} origin
 * @returns {boolean} Whether the origin is a configured traced service or a CDP-hosted service
 */
const isTracedOrigin = (origin) => settings.tracedOrigins.has(origin) || isCdpHttpsUrl(origin)

/**
 * @param {string | null} origin
 * @returns {string | null} The trace id to send to this origin, if any
 */
const traceIdFor = (origin) => {
  if (!origin || !settings.header || !isTracedOrigin(origin)) {
    return null
  }
  return getTraceId() || null
}

/**
 * Handles requests made with global fetch / undici.
 * @param {unknown} message
 */
export const onUndiciRequestCreate = (message) => {
  const request = /** @type {{ request: UndiciRequest }} */ (message).request
  // A plain-HTTP request sent through a forward proxy carries the target as an absolute path.
  const target = typeof request.path === 'string' && ABSOLUTE_URL.test(request.path) ? request.path : request.origin
  const traceId = traceIdFor(toOrigin(target))
  if (!traceId) {
    return
  }

  const headerName = settings.header.toLowerCase()
  const headers = Array.isArray(request.headers) ? request.headers : []
  for (let i = 0; i < headers.length; i += 2) {
    const name = headers[i]
    if (typeof name === 'string' && name.toLowerCase() === headerName) {
      return
    }
  }
  request.addHeader(headerName, traceId)
}

/**
 * Handles requests made with node:http / node:https (e.g. @hapi/wreck, h2o2).
 * @param {unknown} message
 */
export const onHttpClientRequestCreated = (message) => {
  const request = /** @type {{ request: import('node:http').ClientRequest }} */ (message).request
  if (request.headersSent) {
    return
  }
  const host = request.getHeader('host') ?? request.host
  const traceId = traceIdFor(toOrigin(`${request.protocol}//${host}`))
  if (!traceId || request.getHeader(settings.header) !== undefined) {
    return
  }
  request.setHeader(settings.header, traceId)
}

/**
 * Forwards the tracing header (by default `x-cdp-request-id`) of the current
 * request on every outgoing HTTP call to a configured traced service or a
 * CDP-hosted (https `*.cdp-int.defra.cloud`) service, made
 * with fetch/undici or node:http. Calls outside a request carry no header.
 * Logs the resolved allowlist. Safe to call more than once: it subscribes only
 * once and refreshes settings.
 */
export function setupOutboundRequestTracing() {
  const services = resolveTracedServices()
  settings = {
    header: config.get('tracing.header'),
    tracedOrigins: new Set(services.flatMap(({ origin }) => (origin ? [origin] : [])))
  }

  log(LogCodes.SYSTEM.OUTBOUND_TRACING_ALLOWLIST, {
    traced: services.flatMap(({ name, origin }) => (origin ? [name] : [])),
    notConfigured: services.flatMap(({ name, origin }) => (origin ? [] : [name]))
  })

  if (!subscribed) {
    diagnosticsChannel.subscribe(UNDICI_REQUEST_CREATE, onUndiciRequestCreate)
    diagnosticsChannel.subscribe(HTTP_CLIENT_REQUEST_CREATED, onHttpClientRequestCreated)
    subscribed = true
  }
}

/**
 * Removes the subscriptions. Used by tests.
 */
export function teardownOutboundRequestTracing() {
  if (subscribed) {
    diagnosticsChannel.unsubscribe(UNDICI_REQUEST_CREATE, onUndiciRequestCreate)
    diagnosticsChannel.unsubscribe(HTTP_CLIENT_REQUEST_CREATED, onHttpClientRequestCreated)
    subscribed = false
  }
}

/**
 * @typedef {object} UndiciRequest
 * @property {string | URL} origin
 * @property {string} path
 * @property {unknown[]} headers
 * @property {(key: string, value: string) => void} addHeader
 */
