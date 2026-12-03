import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { config } from '~/src/config/config.js'
import { SystemError } from '~/src/server/common/utils/errors/SystemError.js'
import { isCdpHttpsUrl, resolveServiceBaseUrl } from './service-base-url.js'

describe('resolveServiceBaseUrl', () => {
  /** @type {Record<string, unknown>} */
  let settings

  beforeEach(() => {
    settings = { cdpEnvironment: 'dev' }
    vi.stubEnv('LOCAL_CDP_SERVICE_URL', 'http://mockserver:1080')
    const originalGet = config.get.bind(config)
    vi.spyOn(config, 'get').mockImplementation((key) => (key in settings ? settings[key] : originalGet(key)))
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
  })

  const service = { cdpService: 'example-api', baseUrlEnv: 'SCORING_SERVICE_URL' }

  it('uses the baseUrlEnv value when it is set', () => {
    vi.stubEnv('SCORING_SERVICE_URL', 'https://scoring.example:8443/')
    expect(resolveServiceBaseUrl(service)).toBe('https://scoring.example:8443')
  })

  it('falls back to the CDP URL when baseUrlEnv is unset or empty', () => {
    vi.stubEnv('SCORING_SERVICE_URL', '')
    expect(resolveServiceBaseUrl(service)).toBe('https://example-api.dev.cdp-int.defra.cloud')
  })

  it('ignores baseUrlEnv when the env override is not allowed', () => {
    vi.stubEnv('SCORING_SERVICE_URL', 'https://scoring.example')
    expect(resolveServiceBaseUrl(service, { allowEnvOverride: false })).toBe(
      'https://example-api.dev.cdp-int.defra.cloud'
    )
  })

  it.each(['infra-dev', 'management', 'dev', 'test', 'perf-test', 'ext-test', 'prod'])(
    'builds the CDP URL in %s',
    (environment) => {
      settings.cdpEnvironment = environment
      expect(resolveServiceBaseUrl({ cdpService: 'example-api' })).toBe(
        `https://example-api.${environment}.cdp-int.defra.cloud`
      )
    }
  )

  it('uses the local service URL for cdpService alone in local', () => {
    settings.cdpEnvironment = 'local'
    expect(resolveServiceBaseUrl({ cdpService: 'example-api' })).toBe('http://mockserver:1080')
  })

  it('throws for cdpService alone in local when LOCAL_CDP_SERVICE_URL is not set', () => {
    settings.cdpEnvironment = 'local'
    vi.stubEnv('LOCAL_CDP_SERVICE_URL', '')
    expect(() => resolveServiceBaseUrl({ cdpService: 'example-api' })).toThrow(
      'environment variable LOCAL_CDP_SERVICE_URL is not set'
    )
  })

  it('allows an http baseUrlEnv in local', () => {
    settings.cdpEnvironment = 'local'
    vi.stubEnv('SCORING_SERVICE_URL', 'http://localhost:3013')
    expect(resolveServiceBaseUrl(service)).toBe('http://localhost:3013')
  })

  it('refuses a non-https base URL outside local', () => {
    vi.stubEnv('SCORING_SERVICE_URL', 'http://scoring.example')
    expect(() => resolveServiceBaseUrl(service)).toThrow('base URL must use https outside local')
  })

  it('throws when only baseUrlEnv is configured and it is not set', () => {
    vi.stubEnv('FOO_API_URL', '')
    expect(() => resolveServiceBaseUrl({ baseUrlEnv: 'FOO_API_URL' })).toThrow(
      'environment variable FOO_API_URL is not set'
    )
  })

  it.each([
    ['not a URL', 'not a url'],
    ['a path', 'https://scoring.example/api'],
    ['a query string', 'https://scoring.example/?x=1'],
    ['credentials', 'https://user:pass@scoring.example'],
    ['another scheme', 'ftp://scoring.example']
  ])('refuses a base URL with %s', (_name, value) => {
    vi.stubEnv('SCORING_SERVICE_URL', value)
    expect(() => resolveServiceBaseUrl(service)).toThrow(SystemError)
  })
})

describe('isCdpHttpsUrl', () => {
  it.each([
    ['https://example-api.dev.cdp-int.defra.cloud', true],
    ['https://example-api.prod.cdp-int.defra.cloud/scoring?x=1', true],
    ['http://example-api.dev.cdp-int.defra.cloud', false],
    ['https://evil.cdp-int.defra.cloud.example.com', false],
    ['https://cdp-int.defra.cloud.evil', false],
    ['https://evilcdp-int.defra.cloud', false],
    ['https://api.os.uk', false],
    ['not a url', false]
  ])('%s -> %s', (url, expected) => {
    expect(isCdpHttpsUrl(url)).toBe(expected)
  })
})
