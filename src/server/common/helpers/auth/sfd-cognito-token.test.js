import { beforeEach, describe, expect, it, vi } from 'vitest'
import { config } from '~/src/config/config.js'
import { SfdDocumentsServiceError } from '~/src/server/common/utils/errors/SfdDocumentsServiceError.js'
import { clearSfdCognitoToken, getSfdCognitoToken } from './sfd-cognito-token.js'

const settings = {
  'sfdDocuments.auth.enabled': true,
  'sfdDocuments.auth.tokenUrl': 'https://grants.auth.eu-west-2.amazoncognito.com/oauth2/token',
  'sfdDocuments.auth.clientId': 'client-id',
  'sfdDocuments.auth.clientSecret': 'client-secret',
  'sfdDocuments.auth.scope': ''
}

describe('getSfdCognitoToken', () => {
  const fetchMock = vi.fn()
  let values

  beforeEach(() => {
    vi.clearAllMocks()
    clearSfdCognitoToken()
    global.fetch = fetchMock
    values = { ...settings }
    vi.spyOn(config, 'get').mockImplementation((key) => values[key])
  })

  it('returns undefined when auth is disabled', async () => {
    values['sfdDocuments.auth.enabled'] = false

    await expect(getSfdCognitoToken()).resolves.toBeUndefined()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('requests a client-credentials token with basic auth and caches it', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: vi.fn().mockResolvedValue({ access_token: 'token-1', expires_in: 3600 })
    })

    await expect(getSfdCognitoToken()).resolves.toBe('token-1')
    await expect(getSfdCognitoToken()).resolves.toBe('token-1')

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, options] = fetchMock.mock.calls[0]
    expect(url).toBe(settings['sfdDocuments.auth.tokenUrl'])
    expect(options.headers.Authorization).toBe(`Basic ${Buffer.from('client-id:client-secret').toString('base64')}`)
    expect(options.body.toString()).toBe('grant_type=client_credentials')
  })

  it('includes the scope when configured', async () => {
    values['sfdDocuments.auth.scope'] = 'fcp-sfd-object-processor/upload'
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: vi.fn().mockResolvedValue({ access_token: 'token-1', expires_in: 3600 })
    })

    await getSfdCognitoToken()

    expect(fetchMock.mock.calls[0][1].body.get('scope')).toBe('fcp-sfd-object-processor/upload')
  })

  it('refreshes a token that is about to expire', async () => {
    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: vi.fn().mockResolvedValue({ access_token: 'a', expires_in: 30 })
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: vi.fn().mockResolvedValue({ access_token: 'b', expires_in: 3600 })
      })

    await expect(getSfdCognitoToken()).resolves.toBe('a')
    await expect(getSfdCognitoToken()).resolves.toBe('b')
  })

  it('shares one in-flight request between concurrent callers', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: vi.fn().mockResolvedValue({ access_token: 'token-1', expires_in: 3600 })
    })

    const results = await Promise.all([getSfdCognitoToken(), getSfdCognitoToken()])

    expect(results).toEqual(['token-1', 'token-1'])
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('throws a typed error when the token endpoint rejects the client', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 400, statusText: 'Bad Request', json: vi.fn() })

    await expect(getSfdCognitoToken()).rejects.toBeInstanceOf(SfdDocumentsServiceError)
  })

  it('throws when credentials are not configured', async () => {
    values['sfdDocuments.auth.clientSecret'] = ''

    await expect(getSfdCognitoToken()).rejects.toMatchObject({
      details: expect.objectContaining({ reason: 'sfd_cognito_token_failure' })
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('throws when the response has no access token', async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: vi.fn().mockResolvedValue({}) })

    await expect(getSfdCognitoToken()).rejects.toBeInstanceOf(SfdDocumentsServiceError)
  })
})
