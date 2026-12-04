import { describe, expect, it } from 'vitest'
import { isCdpHttpsUrl } from './cdp-url.js'

describe('isCdpHttpsUrl', () => {
  it.each([
    ['https://example-api.dev.cdp-int.defra.cloud', true],
    ['https://example-api.prod.cdp-int.defra.cloud/scoring?x=1', true],
    ['http://example-api.dev.cdp-int.defra.cloud', false],
    ['https://evil.cdp-int.defra.cloud.example.com', false],
    ['https://cdp-int.defra.cloud.evil', false],
    ['https://evilcdp-int.defra.cloud', false],
    ['https://example.com//example.cdp-int.defra.cloud/', false],
    ['https://api.os.uk', false],
    ['not a url', false]
  ])('%s -> %s', (url, expected) => {
    expect(isCdpHttpsUrl(url)).toBe(expected)
  })
})
