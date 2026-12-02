import { config } from '~/src/config/config.js'
import { statusCodes } from '~/src/server/common/constants/status-codes.js'
import { logUpstreamError } from '~/src/server/common/helpers/logging/upstream-error.js'
import { buildOsTileUrl } from './os-maps.js'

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
    const upstreamStatus = res?.statusCode
    const ok = upstreamStatus !== undefined && upstreamStatus >= 200 && upstreamStatus < 300
    const empty = upstreamStatus === 204 || upstreamStatus === 205
    if (err || !res || !ok || empty) {
      // onResponse owns discarded streams. Wreck errors can contain the full
      // key-bearing URL in their trace, so log only our query-free endpoint and
      // a fixed diagnostic, never the upstream error object or response body.
      res?.destroy()
      const { z, x, y } = request.params
      logUpstreamError(
        {
          endpoint: buildOsTileUrl(z, x, y).split('?')[0],
          service: 'os-maps',
          upstreamStatus: upstreamStatus ?? null,
          errorMessage:
            err?.output?.statusCode === 504 ? 'OS basemap tile request timed out' : 'OS basemap tile request failed'
        },
        request
      )
      let status = upstreamStatus ?? statusCodes.badGateway
      if (err || !res) {
        status = statusCodes.serviceUnavailable
      } else if (empty) {
        status = statusCodes.badGateway
      }
      return h.response().code(status)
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
