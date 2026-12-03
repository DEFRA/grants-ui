const ABSOLUTE_HTTP_URL = /^https?:\/\//i

/**
 * The URL an Undici request is actually for, as seen on the `undici:request:*`
 * diagnostics channels. Through the forward proxy set up by `setupProxy()`, a
 * plain-HTTP request has the proxy as its `origin` and the absolute target URL
 * as its `path`, so the path is preferred when it is absolute. Tunnelled HTTPS
 * requests keep the target as their `origin` and a relative `path`.
 * @param {{ origin?: unknown, path?: unknown }} request
 * @returns {unknown} The target URL (a string or `URL`), or the raw origin when there is no absolute path
 */
export const undiciRequestTarget = ({ origin, path }) =>
  typeof path === 'string' && ABSOLUTE_HTTP_URL.test(path) ? path : origin
