import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { config } from '~/src/config/config.js'
import { retry } from '~/src/server/common/helpers/retry.js'
import { log } from '~/src/server/common/helpers/logging/log.js'
import { getCachedWebIdentityTokenProvider, getServiceToken } from '~/src/server/common/helpers/auth/service-token.js'
import { withDerivedState } from '~/src/server/common/helpers/state/with-derived-state.js'
import { ExternalApiError } from '~/src/server/common/utils/errors/ExternalApiError.js'
import { SystemError } from '~/src/server/common/utils/errors/SystemError.js'
import { buildApiRequest, callConfiguredApi } from './api-invocation.service.js'
import { validateApiInvocationConfig } from './api-invocation-config.js'
import { scoreApiInvocation, scoreDerivedState, scoreResponse, scoreState } from './__fixtures__/water-management.js'

vi.mock('~/src/server/common/helpers/retry.js', () => ({
  retry: vi.fn((operation) => operation())
}))

vi.mock('~/src/server/common/helpers/auth/service-token.js', () => ({
  getCachedWebIdentityTokenProvider: vi.fn(() => ({})),
  getServiceToken: vi.fn()
}))

const CDP_URL = 'https://example-api.dev.cdp-int.defra.cloud'
const SCORE_QUERY =
  'sectorsIrrigated=Soft+%26+Cane+Fruit&easting=286394&northing=286394&businessesUsingWater=FIVE_OR_MORE&planning=NN&abstraction=NN'

const exampleApiInvocation = () => {
  const apiInvocation = scoreApiInvocation()
  return { ...apiInvocation, service: { ...apiInvocation.service, cdpService: 'example-api' } }
}

const validated = () => validateApiInvocationConfig(exampleApiInvocation(), scoreDerivedState(), '/score-results')

const postConfig = () =>
  validateApiInvocationConfig(
    {
      method: 'POST',
      service: { baseUrlEnv: 'FOO_API_URL' },
      path: '/calculate',
      auth: { strategy: 'none' },
      body: { amount: 'additionalAnswers.totalEstimatedCost', county: 'location.county', note: 'note' },
      response: { result: 'data.items[0].value' }
    },
    {
      stateKeys: ['result'],
      calculationInputs: ['additionalAnswers.totalEstimatedCost', 'location.county', 'note'],
      requiresAcknowledgement: false
    }
  )

/**
 * @param {number} status
 * @param {unknown} body
 */
const jsonResponse = (status, body) =>
  new Response(JSON.stringify(body), {
    status,
    statusText: status === 200 ? 'OK' : 'Service Unavailable',
    headers: { 'Content-Type': 'application/json' }
  })

describe('buildApiRequest', () => {
  it('builds the GET query from state, comma-joining arrays', () => {
    expect(buildApiRequest(validated(), scoreState(), 'http://mockserver:1080')).toEqual({
      url: `http://mockserver:1080/scoring/water-management?${SCORE_QUERY}`,
      method: 'GET'
    })
  })

  it('omits absent and null values from the GET query', () => {
    const state = { ...scoreState(), havePlanningPermission: null }
    delete state.haveAbstractionLicence

    const { url } = buildApiRequest(validated(), state, CDP_URL)

    expect(new URL(url).searchParams.has('planning')).toBe(false)
    expect(new URL(url).searchParams.has('abstraction')).toBe(false)
    expect(new URL(url).searchParams.get('easting')).toBe('286394')
  })

  it('builds the POST body from nested state paths, omitting absent values', () => {
    const state = { additionalAnswers: { totalEstimatedCost: 1250 }, location: { county: null } }

    expect(buildApiRequest(postConfig(), state, 'https://foo.example')).toEqual({
      url: 'https://foo.example/calculate',
      method: 'POST',
      body: { amount: 1250, county: null }
    })
  })

  it('sends query parameters alongside the POST body', () => {
    const apiInvocation = validateApiInvocationConfig(
      {
        method: 'POST',
        service: { baseUrlEnv: 'FOO_API_URL' },
        path: '/calculate',
        auth: { strategy: 'none' },
        query: { county: 'location.county' },
        body: { amount: 'additionalAnswers.totalEstimatedCost' },
        response: { result: 'result' }
      },
      { stateKeys: ['result'], requiresAcknowledgement: false }
    )
    const state = { additionalAnswers: { totalEstimatedCost: 1250 }, location: { county: 'CHESHIRE' } }

    expect(buildApiRequest(apiInvocation, state, 'https://foo.example')).toEqual({
      url: 'https://foo.example/calculate?county=CHESHIRE',
      method: 'POST',
      body: { amount: 1250 }
    })
  })

  it('adds mapped parameters after a query string already in the path', () => {
    const apiInvocation = validateApiInvocationConfig(
      {
        ...exampleApiInvocation(),
        path: '/scoring/water-management?configVersion=1',
        query: { easting: 'projectLocated__easting' }
      },
      scoreDerivedState()
    )

    expect(buildApiRequest(apiInvocation, scoreState(), CDP_URL).url).toBe(
      `${CDP_URL}/scoring/water-management?configVersion=1&easting=286394`
    )
  })

  it('sends exactly the values the freshness snapshot records', async () => {
    const derivedState = { ...scoreDerivedState(), calculationInputs: ['location.easting'] }
    const apiInvocation = validateApiInvocationConfig(
      { ...scoreApiInvocation(), query: { easting: 'location.easting' } },
      derivedState
    )
    class Page extends withDerivedState(class {}, derivedState) {
      path = '/score-results'
      getCalculatedAnswers = vi.fn(async () => scoreResponse())
      setState = vi.fn(async (_request, state) => JSON.parse(JSON.stringify(state)))
    }
    const page = new Page()
    const context = { state: { location: { easting: '100' } }, relevantPages: [page] }

    context.state = await page.refreshState({}, context)
    const { url } = buildApiRequest(apiInvocation, context.state, CDP_URL)
    expect(new URL(url).searchParams.get('easting')).toBe('100')
    expect(context.state.derivedStateSnapshots['/score-results'].inputs).toEqual([['location.easting', ['100']]])

    context.state.location.easting = '200'
    await expect(page.isStateStale({}, context)).resolves.toBe(true)
    expect(new URL(buildApiRequest(apiInvocation, context.state, CDP_URL).url).searchParams.get('easting')).toBe('200')
  })
})

describe('callConfiguredApi', () => {
  /** @type {Record<string, unknown>} */
  let settings
  /** @type {import('vitest').Mock} */
  let fetchMock

  beforeEach(() => {
    vi.mocked(getServiceToken).mockReset().mockResolvedValue('sts-token')
    vi.mocked(getCachedWebIdentityTokenProvider).mockClear()
    vi.mocked(retry).mockClear()
    vi.mocked(log).mockClear()
    settings = { cdpEnvironment: 'dev', 'apiInvocation.localCdpServiceUrl': 'http://mockserver:1080' }
    const originalGet = config.get.bind(config)
    vi.spyOn(config, 'get').mockImplementation((key) => (key in settings ? settings[key] : originalGet(key)))
    fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, scoreResponse()))
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('calls the CDP URL with the STS token and maps the response to the state keys', async () => {
    await expect(callConfiguredApi(validated(), scoreState())).resolves.toEqual(scoreResponse())

    expect(fetchMock).toHaveBeenCalledWith(`${CDP_URL}/scoring/water-management?${SCORE_QUERY}`, {
      method: 'GET',
      headers: { Authorization: 'Bearer sts-token', 'Content-Type': 'application/json' },
      redirect: 'error'
    })
    expect(retry).toHaveBeenCalledWith(expect.any(Function), {
      timeout: 30000,
      checkFetchResponse: true,
      serviceName: 'callConfiguredApi'
    })
    expect(log).not.toHaveBeenCalled()
  })

  it('ignores baseUrlEnv for aws-sts outside local, so an env var cannot redirect the token', async () => {
    vi.stubEnv('SCORING_SERVICE_URL', 'https://elsewhere.example')

    await callConfiguredApi(validated(), scoreState())

    expect(fetchMock.mock.calls[0][0]).toMatch(/^https:\/\/example-api\.dev\.cdp-int\.defra\.cloud\//)
  })

  it('uses baseUrlEnv for aws-sts in local, where the token is a mock', async () => {
    settings.cdpEnvironment = 'local'
    vi.stubEnv('SCORING_SERVICE_URL', 'http://mockserver:1080')

    await callConfiguredApi(validated(), scoreState())

    expect(fetchMock.mock.calls[0][0]).toMatch(/^http:\/\/mockserver:1080\/scoring\/water-management\?/)
  })

  it('uses baseUrlEnv for other strategies outside local', async () => {
    vi.stubEnv('FOO_API_URL', 'https://foo.example')
    fetchMock.mockResolvedValue(jsonResponse(200, { data: { items: [{ value: 42 }] } }))

    await expect(callConfiguredApi(postConfig(), { note: 'x' })).resolves.toEqual({ result: 42 })

    expect(fetchMock).toHaveBeenCalledWith('https://foo.example/calculate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      redirect: 'error',
      body: JSON.stringify({ note: 'x' })
    })
  })

  it('throws an ExternalApiError without the query string for a non-OK response', async () => {
    fetchMock.mockResolvedValue(jsonResponse(503, { message: 'Scoring unavailable' }))

    const error = await callConfiguredApi(validated(), scoreState()).catch((caught) => caught)

    expect(error).toBeInstanceOf(ExternalApiError)
    expect(error.message).toBe('503 Service Unavailable - Scoring unavailable')
    expect(error.details).toMatchObject({
      reason: 'api_http_failure',
      status: 500,
      upstreamStatus: 503,
      service: 'example-api',
      endpoint: `${CDP_URL}/scoring/water-management`
    })
    expect(error.details.endpoint).not.toContain('?')
    expect(error.causeErrors.size).toBe(0)
    expect(log).not.toHaveBeenCalled()
  })

  it('leaves a query string in the path out of the logged endpoint', async () => {
    fetchMock.mockResolvedValue(jsonResponse(503, {}))
    const apiInvocation = validateApiInvocationConfig(
      { ...exampleApiInvocation(), path: '/scoring/water-management?configVersion=1' },
      scoreDerivedState()
    )

    const error = await callConfiguredApi(apiInvocation, scoreState()).catch((caught) => caught)

    expect(error.details.endpoint).toBe(`${CDP_URL}/scoring/water-management`)
  })

  it('tolerates a non-JSON error body', async () => {
    fetchMock.mockResolvedValue(new Response('<html>bad gateway</html>', { status: 502, statusText: 'Bad Gateway' }))

    await expect(callConfiguredApi(validated(), scoreState())).rejects.toThrow('502 Bad Gateway')
  })

  it('wraps a network failure in an ExternalApiError that keeps the cause', async () => {
    const cause = new TypeError('fetch failed')
    fetchMock.mockRejectedValue(cause)

    const error = await callConfiguredApi(validated(), scoreState()).catch((caught) => caught)

    expect(error).toBeInstanceOf(ExternalApiError)
    expect(error.details).toMatchObject({
      reason: 'api_request_failure',
      endpoint: `${CDP_URL}/scoring/water-management`
    })
    expect(error.causeErrors.size).toBe(1)
    expect(log).not.toHaveBeenCalled()
  })

  it('refuses to follow a redirect and reports it as an upstream failure', async () => {
    fetchMock.mockImplementation(async (_url, options) => {
      expect(options.redirect).toBe('error')
      throw new TypeError('fetch failed', { cause: new Error('unexpected redirect') })
    })

    const error = await callConfiguredApi(validated(), scoreState()).catch((caught) => caught)

    expect(error).toBeInstanceOf(ExternalApiError)
    expect(error.details.reason).toBe('api_request_failure')
  })

  it('throws an ExternalApiError when a mapped response field is missing', async () => {
    const { planningAbstractionScore: _omitted, ...partial } = scoreResponse()
    fetchMock.mockResolvedValue(jsonResponse(200, partial))

    const error = await callConfiguredApi(validated(), scoreState()).catch((caught) => caught)

    expect(error).toBeInstanceOf(ExternalApiError)
    expect(error.message).toBe('Configured API response is missing planningAbstractionScore')
    expect(error.details.reason).toBe('response_field_missing')
  })

  it('treats a null response field as missing rather than saving null', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { ...scoreResponse(), totalScore: null }))

    await expect(callConfiguredApi(validated(), scoreState())).rejects.toThrow(
      'Configured API response is missing totalScore'
    )
  })

  it('throws an ExternalApiError for an invalid JSON success response', async () => {
    fetchMock.mockResolvedValue(new Response('not json', { status: 200 }))

    const error = await callConfiguredApi(validated(), scoreState()).catch((caught) => caught)

    expect(error).toBeInstanceOf(ExternalApiError)
    expect(error.details.reason).toBe('api_invalid_response')
  })

  it('does not call the API when the auth headers cannot be built', async () => {
    const apiInvocation = validateApiInvocationConfig(
      {
        ...scoreApiInvocation(),
        service: { baseUrlEnv: 'SCORING_SERVICE_URL' },
        auth: {
          strategy: 'api-key',
          clientIdEnv: 'API_CREDENTIALS_FOO_CLIENT_ID',
          clientSecretEnv: 'API_CREDENTIALS_FOO_CLIENT_SECRET'
        }
      },
      scoreDerivedState()
    )
    vi.stubEnv('SCORING_SERVICE_URL', 'https://scoring.example')
    vi.stubEnv('API_CREDENTIALS_FOO_CLIENT_ID', '')

    await expect(callConfiguredApi(apiInvocation, scoreState())).rejects.toBeInstanceOf(SystemError)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
