import { config } from '~/src/config/config.js'
import { statusCodes } from '~/src/server/common/constants/status-codes.js'
import { logUpstreamError } from '~/src/server/common/helpers/logging/upstream-error.js'
import { buildOsTileUrl } from './os-maps.js'

const bodylessStatuses = new Set([statusCodes.noContent, statusCodes.resetContent])

/** @param {number | undefined} status */
function isSuccessfulTileResponse(status) {
  return (
    status !== undefined &&
    status >= statusCodes.ok &&
    status < statusCodes.multipleChoices &&
    !bodylessStatuses.has(status)
  )
}

/**
 * @param {import('@hapi/boom').Boom | null} err
 * @param {import('node:http').IncomingMessage | undefined} res
 * @param {import('@hapi/hapi').Request} request
 * @param {import('@hapi/hapi').ResponseToolkit} h
 */
const createTileErrorResponse = (err, res, request, h) => {
  // onResponse owns discarded streams. Wreck errors can contain the full
  // key-bearing URL in their trace, so log only our query-free endpoint and
  // a fixed diagnostic, never the upstream error object or response body.
  res?.destroy()
  const { z, x, y } = request.params
  const upstreamStatus = res?.statusCode
  logUpstreamError(
    {
      endpoint: buildOsTileUrl(z, x, y).split('?')[0],
      service: 'os-maps',
      upstreamStatus: upstreamStatus ?? null,
      errorMessage:
        err?.output?.statusCode === statusCodes.gatewayTimeout
          ? 'OS basemap tile request timed out'
          : 'OS basemap tile request failed'
    },
    request
  )
  if (err || !res) {
    return h.response().code(statusCodes.serviceUnavailable)
  }
  if (upstreamStatus !== undefined && bodylessStatuses.has(upstreamStatus)) {
    return h.response().code(statusCodes.badGateway)
  }
  return h.response().code(upstreamStatus ?? statusCodes.badGateway)
}

/**
 * Keep the OS-specific response policy while h2o2 owns the HTTP request,
 * streaming and cancellation when the browser disconnects.
 * @satisfies {import('@hapi/h2o2').ProxyHandlerOptions}
 */
const osTileProxy = {
  mapUri: ({ params: { z, x, y } }) => ({ uri: buildOsTileUrl(z, x, y) }),
  // Never forward browser credentials, tracing headers or query parameters to OS.
  passThrough: false,
  // Do not expose an upstream Location (which could contain the API key).
  redirects: false,
  onResponse(err, res, request, h) {
    if (err || !isSuccessfulTileResponse(res?.statusCode)) {
      return createTileErrorResponse(err, res, request, h)
    }

    const response = h.response(res)
    // Hapi exposes this method at runtime but omits it from ResponseObject's type.
    // @ts-expect-error Disable automatic copying of upstream response headers.
    response.passThrough(false)
    response
      .code(statusCodes.ok)
      .type(res.headers['content-type'] ?? 'image/png')
      .header('Cache-Control', `public, max-age=${config.get('maps.land.tileCacheMaxAgeSeconds')}`)
    const contentLength = res.headers['content-length']
    return contentLength ? response.bytes(Number(contentLength)) : response
  }
}

/** @satisfies {import('@hapi/hapi').HandlerDecorations} */
export const osTileProxyHandler = { proxy: osTileProxy }
