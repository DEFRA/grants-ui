import diagnosticsChannel from 'node:diagnostics_channel'
import { getTraceId } from '@defra/hapi-tracing'
import { config } from '~/src/config/config.js'

/**
 * Config keys holding the endpoints of the services that receive the tracing
 * header: the internal (CDP) services plus Defra ID. Other third-party services
 * (Entra, OS, AWS) are deliberately absent: the header is never sent to them.
 * To trace a new internal service, add its endpoint config key here.
 */
export const TRACED_ENDPOINT_CONFIG_KEYS = [
  'session.cache.apiEndpoint', // Grants UI Backend
  'gas.apiEndpoint', // GAS
  'consolidatedView.apiEndpoint', // DAL / Consolidated View
  'landGrants.grantsServiceApiEndpoint', // Land Grants API
  'scoring.serviceUrl', // Grant Scoring API
  'agreements.uiUrl', // Agreements UI
  'defraId.wellKnownUrl' // Defra ID (OIDC discovery)
]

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
 * @returns {Set<string>} Origins of the configured internal services
 */
const tracedOriginsFromConfig = () =>
  new Set(
    TRACED_ENDPOINT_CONFIG_KEYS.map((key) => toOrigin(config.get(key))).filter(
      /** @returns {origin is string} */ (origin) => origin !== null
    )
  )

/**
 * @param {string | null} origin
 * @returns {string | null} The trace id to send to this origin, if any
 */
const traceIdFor = (origin) => {
  if (!origin || !settings.header || !settings.tracedOrigins.has(origin)) {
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
  request.addHeader(settings.header, traceId)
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
 * request on every outgoing HTTP call to a configured traced service, made
 * with fetch/undici or node:http. Calls outside a request carry no header.
 * Safe to call more than once: it subscribes only once and refreshes settings.
 */
export function setupOutboundRequestTracing() {
  settings = {
    header: config.get('tracing.header'),
    tracedOrigins: tracedOriginsFromConfig()
  }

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
