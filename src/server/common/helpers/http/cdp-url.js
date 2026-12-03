/**
 * Host suffix of CDP service-to-service URLs in every CDP environment:
 * `https://<service>.<environment>.cdp-int.defra.cloud`.
 */
export const CDP_HOST_SUFFIX = '.cdp-int.defra.cloud'

/**
 * Whether a URL is an https URL on a CDP-hosted service.
 * @param {string | URL} value
 * @returns {boolean}
 */
export function isCdpHttpsUrl(value) {
  try {
    const { protocol, hostname } = new URL(value)
    return protocol === 'https:' && hostname.endsWith(CDP_HOST_SUFFIX)
  } catch {
    return false
  }
}
