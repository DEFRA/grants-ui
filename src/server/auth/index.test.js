import { vi } from 'vitest'
import Cookie from '@hapi/cookie'
import Hapi from '@hapi/hapi'
import Yar from '@hapi/yar'
import { auth } from '~/src/server/auth/index.js'
import { getSignOutRequest } from '~/src/server/auth/get-sign-out-url.js'
import { configState } from '~/src/__mocks__/config-mocks.js'
import { nunjucksConfig } from '~/src/config/nunjucks/nunjucks.js'
import { contentSecurityPolicy } from '~/src/plugins/content-security-policy.js'
import { YarKeys } from '~/src/server/common/constants/session-keys.js'
import permissionsPlugin from '~/src/plugins/permissions.js'
import { fetchBusinessPermissions } from '~/src/server/common/services/consolidated-view/consolidated-view.service.js'
import { log, LogCodes } from '~/src/server/common/helpers/logging/log.js'

vi.mock('~/src/server/common/services/consolidated-view/consolidated-view.service.js', () => ({
  fetchBusinessPermissions: vi.fn()
}))

vi.mock('~/src/config/config.js', async () => {
  const { mockConfigWithState } = await import('~/src/__mocks__/config-mocks.js')
  return mockConfigWithState({
    defaults: {
      'defraId.wellKnownUrl':
        'https://your-account.cpdev.cui.defra.gov.uk/idphub/b2c/b2c_1a_cui_cpdev_signupsigninsfi/.well-known/openid-configuration'
    }
  })
})

vi.mock('~/src/server/auth/state.js', () => ({
  validateState: vi.fn()
}))

vi.mock('~/src/server/auth/get-sign-out-url.js', async () => ({
  toSignOutUrl: (await vi.importActual('~/src/server/auth/get-sign-out-url.js')).toSignOutUrl,
  getSignOutRequest: vi.fn().mockResolvedValue({
    endpoint: 'https://defra-id.example/signout',
    fields: {
      post_logout_redirect_uri: 'https://grants-ui.example.com/auth/sign-out-oidc',
      id_token_hint: 'stub-token',
      state: 'abc'
    }
  })
}))

vi.mock('~/src/config/nunjucks/context/context.js', () => ({
  context: () => ({ getAssetPath: (/** @type {string} */ assetPath) => `/public/${assetPath}` })
}))

vi.mock('~/src/server/auth/get-oidc-config.js', () => ({
  getOidcConfig: vi.fn().mockResolvedValue({
    authorization_endpoint: 'https://b2c.example/tenant/oauth2/v2.0/authorize',
    end_session_endpoint: 'https://defra-id.example/signout'
  })
}))

vi.mock('~/src/server/auth/verify-token.js', () => ({
  verifyToken: vi.fn().mockResolvedValue(true)
}))

vi.mock('~/src/server/common/helpers/lock/application-lock.js', () => ({
  releaseAllApplicationLocksForOwnerFromApi: vi.fn().mockResolvedValue({ ok: true, releasedCount: 0 })
}))

vi.mock('~/src/server/common/helpers/logging/log.js', async () => {
  const { mockLogHelper } = await import('~/src/__mocks__/logger-mocks.js')
  return mockLogHelper()
})

const COOKIE_PASSWORD = 'at-least-32-characters-long-password-for-testing-purposes-only'

const STALE_CONTEXT = {
  grantCode: 'farm-payments',
  grantVersion: '1.0.0',
  clientRef: 'texels-ref-001',
  sbi: '800000602'
}

/**
 * Builds a Hapi server with the auth router registered. `authenticated` controls
 * whether the stub `defra-id` scheme reports an authenticated user (mirrors a
 * live session cookie surviving into the OIDC sign-out callback).
 * `securityHeaders` adds the production HSTS/frame/sniff options and the CSP
 * plugin so response header sizes match what the SSL sidecar sees.
 * `credentials` overrides the stub `defra-id` credentials (e.g. Bell callback-shaped credentials).
 * @param {{ authenticated?: boolean, securityHeaders?: boolean, credentials?: Record<string, unknown> }} [opts]
 */
async function buildServer({ authenticated = true, securityHeaders = false, credentials = undefined } = {}) {
  const server = Hapi.server(
    securityHeaders
      ? {
          routes: {
            security: {
              hsts: { maxAge: 31536000, includeSubDomains: true, preload: false },
              noSniff: true,
              xframe: true
            }
          }
        }
      : {}
  )
  if (securityHeaders) {
    await server.register(contentSecurityPolicy)
  }

  await server.register([
    Cookie,
    {
      plugin: Yar,
      options: {
        storeBlank: false,
        cookieOptions: { password: COOKIE_PASSWORD, isSecure: false }
      }
    }
  ])

  server.app.cache = /** @type {any} */ ({
    drop: vi.fn().mockResolvedValue(undefined),
    get: vi.fn().mockResolvedValue(null),
    set: vi.fn().mockResolvedValue(true)
  })

  // A cookie strategy so `request.cookieAuth` exists, mirroring the live
  // `session` strategy from src/plugins/auth.js.
  server.auth.strategy('session', 'cookie', {
    cookie: { name: 'sid', password: COOKIE_PASSWORD, isSecure: false },
    validate: async (_request, { sessionId }) => {
      const credentials = await server.app.cache.get(sessionId)
      return { isValid: Boolean(credentials), credentials }
    }
  })

  // Stub `defra-id`: `/auth/organisation` is registered with `auth: 'defra-id'`,
  // and `authenticated` toggles whether the sign-out callback still sees a session.
  server.auth.scheme('stub', () => ({
    authenticate(request, h) {
      if (!authenticated) {
        return h.unauthenticated(new Error('not authenticated'))
      }
      return h.authenticated({
        credentials: credentials ?? {
          contactId: '1100000001',
          crn: 'crn-1',
          sbi: 'sbi-1',
          sessionId: 'session-abc',
          token: 'stub-token'
        }
      })
    }
  }))
  server.auth.strategy('defra-id', 'stub')

  server.auth.default({ strategy: 'defra-id', mode: 'try' })

  // A helper route to seed the yar session before hitting a sign-out route, and
  // to read it back afterwards, exercising the real cookie round-trip.
  server.route({
    method: 'GET',
    path: '/test/seed',
    options: { auth: false },
    handler: (request, h) => {
      request.yar.set(YarKeys.GRANT_APPLICATION_CONTEXT, STALE_CONTEXT)
      request.yar.set('permissions:crn-1:sbi-1', [{ id: 'group-1', level: 'SUBMIT' }])
      request.yar.set('permissions:crn-2:sbi-1', [{ id: 'group-2', level: 'VIEW' }])
      request.yar.set('permissions:crn-1:sbi-2', [])
      request.yar.set('unrelated', 'preserved')
      return h.response({ ok: true })
    }
  })
  server.route({
    method: 'GET',
    path: '/test/seed-legacy-redirect',
    options: { auth: false },
    handler: (request, h) => {
      request.yar.set('redirect', '/legacy-return-path')
      return h.response({ ok: true })
    }
  })
  server.route({
    method: 'GET',
    path: '/test/read',
    options: { auth: false },
    handler: (request) => ({
      context: request.yar.get(YarKeys.GRANT_APPLICATION_CONTEXT) ?? null,
      permissions: request.yar.get('permissions:crn-1:sbi-1'),
      otherUserPermissions: request.yar.get('permissions:crn-2:sbi-1'),
      otherBusinessPermissions: request.yar.get('permissions:crn-1:sbi-2'),
      unrelated: request.yar.get('unrelated')
    })
  })

  await server.register([nunjucksConfig, auth])
  await server.register(permissionsPlugin)
  server.route({
    method: 'GET',
    path: '/test/permissions',
    handler: (request) => request.auth.credentials.permissions
  })
  await server.initialize()
  return server
}

/**
 * Seeds the stale context, follows the redirect chain for `url`, and returns the
 * context still held in the yar cookie afterwards.
 * @param {import('@hapi/hapi').Server} server
 * @param {string} url
 */
async function contextAfter(server, url) {
  const seed = await server.inject({ method: 'GET', url: '/test/seed' })
  const cookie = seed.headers['set-cookie']?.[0].split(';')[0]

  const res = await server.inject({
    method: 'GET',
    url,
    headers: { cookie }
  })

  const nextCookie = res.headers['set-cookie']?.find((value) => value.startsWith('session='))?.split(';')[0] ?? cookie
  const read = await server.inject({
    method: 'GET',
    url: '/test/read',
    headers: { cookie: nextCookie }
  })
  return { status: res.statusCode, location: res.headers.location, cookie: nextCookie, ...JSON.parse(read.payload) }
}

describe('auth router - permissions cache clearing', () => {
  afterEach(() => vi.clearAllMocks())

  it.each([
    ['/auth/sign-out', true, 200],
    ['/auth/sign-out', false, 302],
    ['/auth/sign-out-oidc?state=xyz', true, 302],
    ['/auth/sign-out-oidc?state=xyz', false, 302]
  ])(
    'scopes permissions cleanup to the current user and business at %s (authenticated: %s)',
    async (url, authenticated, expectedStatus) => {
      const server = await buildServer({ authenticated })
      try {
        const result = await contextAfter(server, url)

        expect(result.status).toBe(expectedStatus)
        expect(result.permissions).toEqual(authenticated ? null : [{ id: 'group-1', level: 'SUBMIT' }])
        expect(result.otherUserPermissions).toEqual([{ id: 'group-2', level: 'VIEW' }])
        expect(result.otherBusinessPermissions).toEqual([])
        expect(result.unrelated).toBe('preserved')
        expect(fetchBusinessPermissions).not.toHaveBeenCalled()

        if (authenticated) {
          const freshPermissions = [{ id: 'group-1', level: 'VIEW' }]
          vi.mocked(fetchBusinessPermissions).mockResolvedValue({ permissionGroups: freshPermissions })
          const response = await server.inject({
            url: '/test/permissions',
            headers: { cookie: result.cookie }
          })

          expect(response.statusCode).toBe(200)
          expect(JSON.parse(response.payload)).toEqual(freshPermissions)
          expect(fetchBusinessPermissions).toHaveBeenCalledTimes(1)
        }
      } finally {
        await server.stop()
      }
    }
  )
})

// The SSL sidecar (nginx) rejects any upstream response whose status line plus
// headers exceed its 4KB buffer (TGC-1787). A Defra ID token alone can be that
// big for users linked to many businesses, so these tests use one.
const SIDECAR_HEADER_BUFFER_BYTES = 4096

function buildLargeToken() {
  const toBase64Url = (/** @type {object} */ value) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const relationshipId = (/** @type {number} */ i) => `rel-${String(i).padStart(4, '0')}-4a5b-4c6d-8e9f-0a1b2c3d4e5f`
  const payload = {
    sub: 'b1ed40af-8f20-42f9-a015-75c199850a51',
    contactId: '1100000001',
    firstName: 'Test',
    lastName: 'Agent',
    currentRelationshipId: relationshipId(1),
    relationships: Array.from(
      { length: 20 },
      (_, i) =>
        `${relationshipId(i + 1)}:10${String(i + 1).padStart(7, '0')}:Example Farming Partnership ${i + 1} Ltd:1:Agent:1`
    ),
    roles: Array.from({ length: 20 }, (_, i) => `${relationshipId(i + 1)}:Agent:3`)
  }
  const token = `${toBase64Url({ alg: 'RS256', typ: 'JWT' })}.${toBase64Url(payload)}.${'s'.repeat(342)}`
  expect(token.length).toBeGreaterThan(SIDECAR_HEADER_BUFFER_BYTES)
  return token
}

/** Serialise response headers the way the sidecar receives them over HTTP/1.1. */
function serialiseHeaders(/** @type {{ statusCode: number, headers: Record<string, any> }} */ response) {
  const lines = Object.entries(response.headers).flatMap(([name, value]) =>
    (Array.isArray(value) ? value : [value]).map((v) => `${name}: ${v}`)
  )
  return `HTTP/1.1 ${response.statusCode} OK\r\n${lines.join('\r\n')}\r\n\r\n`
}

describe('auth router - /auth/sign-out', () => {
  afterEach(() => {
    vi.clearAllMocks()
    configState.reset()
  })

  it('renders a page that POSTs the end-session request to Defra ID instead of redirecting', async () => {
    const server = await buildServer({ authenticated: true })
    try {
      const response = await server.inject({ method: 'GET', url: '/auth/sign-out' })

      expect(response.statusCode).toBe(200)
      expect(response.headers.location).toBeUndefined()
      expect(response.headers['content-type']).toContain('text/html')
      expect(response.headers['cache-control']).toBe('no-store')
      expect(getSignOutRequest).toHaveBeenCalledWith(expect.anything(), 'stub-token')
      expect(response.payload).toContain(
        '<form method="post" action="https://defra-id.example/signout" id="defra-id-sign-out"'
      )
      expect(response.payload).toContain('name="id_token_hint" value="stub-token"')
    } finally {
      await server.stop()
    }
  })

  it('keeps a >4KB Defra ID token out of the response headers and delivers it in the form body', async () => {
    const token = buildLargeToken()
    vi.mocked(getSignOutRequest).mockResolvedValueOnce({
      endpoint: 'https://defra-id.example/signout',
      fields: {
        post_logout_redirect_uri: 'https://grants-ui.example.com/auth/sign-out-oidc',
        id_token_hint: token,
        state: 'abc'
      }
    })

    const server = await buildServer({ authenticated: true, securityHeaders: true })
    try {
      const response = await server.inject({ method: 'GET', url: '/auth/sign-out' })

      expect(response.statusCode).toBe(200)
      expect(response.headers['strict-transport-security']).toBeDefined()
      expect(response.headers.location).toBeUndefined()

      const headerBlock = serialiseHeaders(response)
      expect(headerBlock).not.toContain(token)
      expect(Buffer.byteLength(headerBlock)).toBeLessThan(SIDECAR_HEADER_BUFFER_BYTES)
      // Only the hub and B2C origins from the discovery document, only on this response.
      expect(response.headers['content-security-policy']).toContain(
        "form-action 'self' https://defra-id.example https://b2c.example;"
      )

      expect(response.payload).toContain(
        'name="post_logout_redirect_uri" value="https://grants-ui.example.com/auth/sign-out-oidc"'
      )
      expect(response.payload).toContain(`name="id_token_hint" value="${token}"`)
      expect(response.payload).toContain('name="state" value="abc"')
      // Manual fallback link carries the same request as a GET, with the same state.
      expect(response.payload).toContain(
        `href="https://defra-id.example/signout?post_logout_redirect_uri=https://grants-ui.example.com/auth/sign-out-oidc&amp;id_token_hint=${token}&amp;state=abc"`
      )
      const nonce = response.headers['x-csp-nonce']
      expect(response.payload).toContain(`<script nonce="${nonce}">`)
      expect(response.payload).toContain("document.getElementById('defra-id-sign-out').submit()")
    } finally {
      await server.stop()
    }
  })

  it('only relaxes CSP form-action on the signing-out page', async () => {
    const server = await buildServer({ authenticated: false, securityHeaders: true })
    try {
      const response = await server.inject({ method: 'GET', url: '/auth/sign-out' })

      expect(response.statusCode).toBe(302)
      expect(response.headers['content-security-policy']).toContain("form-action 'self';")
    } finally {
      await server.stop()
    }
  })

  it('redirects an unauthenticated request straight home', async () => {
    const server = await buildServer({ authenticated: false })
    try {
      const response = await server.inject({ method: 'GET', url: '/auth/sign-out' })

      expect(response.statusCode).toBe(302)
      expect(response.headers.location).toBe('/')
      expect(getSignOutRequest).not.toHaveBeenCalled()
    } finally {
      await server.stop()
    }
  })
})

describe('auth router - GRANT_APPLICATION_CONTEXT clearing', () => {
  afterEach(() => vi.clearAllMocks())

  describe('/auth/sign-out-oidc', () => {
    it('clears the stored grant application context for an authenticated sign-out', async () => {
      const server = await buildServer({ authenticated: true })

      const { context } = await contextAfter(server, '/auth/sign-out-oidc?state=xyz')

      expect(context).toBeNull()
    })

    it('clears the stored grant application context even when the session is already gone', async () => {
      const server = await buildServer({ authenticated: false })

      const { context } = await contextAfter(server, '/auth/sign-out-oidc?state=xyz')

      expect(context).toBeNull()
    })

    it('drops the auth and account bar session caches for an authenticated sign-out', async () => {
      const server = await buildServer({ authenticated: true })

      await contextAfter(server, '/auth/sign-out-oidc?state=xyz')

      expect(server.app.cache.drop).toHaveBeenCalledWith('session-abc')
      expect(server.app.cache.drop).toHaveBeenCalledWith('account-bar:session-abc:sbi-1:crn-1')
    })
  })

  describe('/auth/organisation', () => {
    it('clears the stored grant application context on organisation switch', async () => {
      const server = await buildServer({ authenticated: true })

      const { context } = await contextAfter(server, '/auth/organisation')

      expect(context).toBeNull()
    })
  })
})

describe('auth router - /auth/sign-in-oidc', () => {
  afterEach(() => vi.clearAllMocks())

  const profile = {
    contactId: '1100000001',
    firstName: 'Test',
    lastName: 'User',
    currentRelationshipId: 'rel-1',
    relationships: ['rel-1:106284736:Example Farm Ltd:1:Employee:1'],
    sessionId: 'session-abc'
  }

  /**
   * @param {Record<string, string>} [query]
   */
  const bellCredentials = (query = {}) => ({
    provider: 'defra-id',
    token: 'stub-token',
    refreshToken: 'stub-refresh-token',
    query,
    profile
  })

  it('stores a v2 session with the built user credentials', async () => {
    const server = await buildServer({ credentials: bellCredentials() })
    try {
      const response = await server.inject({ url: '/auth/sign-in-oidc?state=xyz' })

      expect(response.statusCode).toBe(302)
      expect(server.app.cache.set).toHaveBeenCalledWith('session-abc', {
        ...profile,
        version: 2,
        isAuthenticated: true,
        token: 'stub-token',
        refreshToken: 'stub-refresh-token',
        crn: '1100000001',
        sbi: '106284736',
        name: 'Test User',
        organisationName: 'Example Farm Ltd',
        relationshipId: 'rel-1'
      })
    } finally {
      await server.stop()
    }
  })

  it('does not save Defra ID claims outside the allowlist', async () => {
    const server = await buildServer({
      credentials: {
        ...bellCredentials(),
        profile: { ...profile, roles: ['rel-1:Employee:3'], email: 'test.user@example.com' }
      }
    })
    try {
      await server.inject({ url: '/auth/sign-in-oidc?state=xyz' })

      const [, sessionData] = vi.mocked(server.app.cache.set).mock.calls[0]
      expect(sessionData).not.toHaveProperty('roles')
      expect(sessionData).not.toHaveProperty('email')
    } finally {
      await server.stop()
    }
  })

  it('redirects to the return URL preserved by Bell', async () => {
    const server = await buildServer({ credentials: bellCredentials({ redirect: '/farm-payments/start?x=1' }) })
    try {
      const response = await server.inject({ url: '/auth/sign-in-oidc?state=xyz' })

      expect(response.statusCode).toBe(302)
      expect(response.headers.location).toBe('/farm-payments/start?x=1')
    } finally {
      await server.stop()
    }
  })

  it.each([
    ['organisation switch', { switchOrganisation: 'true' }, null],
    ['ordinary sign-in', {}, STALE_CONTEXT]
  ])('handles the stored grant application context after %s', async (_label, query, expectedContext) => {
    const redirect = '/apply?section=business%20details&item=1&item=2'
    const server = await buildServer({ credentials: bellCredentials({ ...query, redirect }) })
    try {
      const result = await contextAfter(server, '/auth/sign-in-oidc?state=xyz')

      expect(result.status).toBe(302)
      expect(result.location).toBe(redirect)
      expect(result.context).toEqual(expectedContext)
    } finally {
      await server.stop()
    }
  })

  it('shows the bespoke 403 after sign-in to an organisation without an SBI', async () => {
    const server = await buildServer({
      credentials: {
        ...bellCredentials({ redirect: '/test/after-sign-in' }),
        profile: { ...profile, relationships: ['rel-1::Example Organisation:1:Employee:1'] }
      }
    })
    try {
      const handler = vi.fn(() => 'application')
      server.route({ method: 'GET', path: '/test/after-sign-in', options: { auth: 'session' }, handler })
      const signIn = await server.inject({ url: '/auth/sign-in-oidc?state=xyz' })

      expect(signIn.statusCode).toBe(302)
      const cookie = signIn.headers['set-cookie'].find((value) => value.startsWith('sid=')).split(';')[0]
      const [[sessionId, credentials]] = vi.mocked(server.app.cache.set).mock.calls
      expect(sessionId).toBe(profile.sessionId)
      expect(credentials.sbi).toBe('')
      vi.mocked(server.app.cache.get).mockResolvedValueOnce(credentials)

      const response = await server.inject({ url: signIn.headers.location, headers: { cookie } })

      expect(response.statusCode).toBe(403)
      expect(response.payload).toContain('You cannot use this service for this organisation')
      expect(fetchBusinessPermissions).not.toHaveBeenCalled()
      expect(handler).not.toHaveBeenCalled()
    } finally {
      await server.stop()
    }
  })

  it('falls back to the safe default when the Bell return URL is external', async () => {
    const server = await buildServer({ credentials: bellCredentials({ redirect: '//evil.test' }) })
    try {
      const response = await server.inject({ url: '/auth/sign-in-oidc?state=xyz' })

      expect(response.headers.location).toBe('/home')
    } finally {
      await server.stop()
    }
  })

  it('falls back to the legacy yar return URL for sign-ins started before deployment', async () => {
    const server = await buildServer({ credentials: bellCredentials() })
    try {
      const seed = await server.inject({ url: '/test/seed-legacy-redirect' })
      const cookie = seed.headers['set-cookie']?.[0].split(';')[0]

      const response = await server.inject({ url: '/auth/sign-in-oidc?state=xyz', headers: { cookie } })

      expect(response.headers.location).toBe('/legacy-return-path')
    } finally {
      await server.stop()
    }
  })

  it('shows the sign-in error page, without starting a new sign-in, when Defra ID returns a server error', async () => {
    const server = await buildServer({ credentials: bellCredentials() })
    try {
      const response = await server.inject({
        url: '/auth/sign-in-oidc?error=server_error&error_description=AADB2C%3a+Sorry%2c+an+error+occurred!%0d%0aCorrelation+ID%3a+0b5c6f1e-2d3a-4b8c-9e7f-1a2b3c4d5e6f%0d%0aTimestamp%3a+2026-12-17'
      })

      expect(response.statusCode).toBe(503)
      expect(response.headers.location).toBeUndefined()
      expect(response.payload).toContain('Service unavailable')
      expect(response.payload).toContain('You cannot access this service at the moment because of a technical problem.')
      expect(response.payload).not.toContain('Rural Payments Agency')
      expect(response.payload).not.toContain('AADB2C')
      expect(log).toHaveBeenCalledWith(
        LogCodes.AUTH.SIGN_IN_FAILURE,
        expect.objectContaining({
          errorMessage: 'Defra ID returned server_error',
          step: 'defra_id_callback_error',
          correlationId: '0b5c6f1e-2d3a-4b8c-9e7f-1a2b3c4d5e6f'
        }),
        expect.anything()
      )
    } finally {
      await server.stop()
    }
  })

  it('logs an unrecognised error code and malformed correlation ID as unknown', async () => {
    const server = await buildServer({ credentials: bellCredentials() })
    try {
      const response = await server.inject({
        url: '/auth/sign-in-oidc?error=%0d%0aforged&error_description=Correlation+ID%3a+%0d%0aforged'
      })

      expect(response.statusCode).toBe(503)
      expect(log).toHaveBeenCalledWith(
        LogCodes.AUTH.SIGN_IN_FAILURE,
        expect.objectContaining({ errorMessage: 'Defra ID returned unknown', correlationId: undefined }),
        expect.anything()
      )
    } finally {
      await server.stop()
    }
  })

  it('leaves access_denied to the authentication strategy', async () => {
    const server = await buildServer({ authenticated: false })
    try {
      const response = await server.inject({ url: '/auth/sign-in-oidc?error=access_denied' })

      expect(response.statusCode).toBe(401)
      expect(response.payload).toContain('You are not able to complete this grant application')
    } finally {
      await server.stop()
    }
  })

  it('renders the 401 error page when the OIDC callback is not authenticated', async () => {
    const server = await buildServer({ authenticated: false })
    try {
      const response = await server.inject({ url: '/auth/sign-in-oidc?state=xyz' })

      expect(response.statusCode).toBe(401)
      expect(response.payload).toContain('You are not able to complete this grant application')
    } finally {
      await server.stop()
    }
  })

  it('redirects to /home when no return URL was provided', async () => {
    const server = await buildServer({ credentials: bellCredentials() })
    try {
      const response = await server.inject({ url: '/auth/sign-in-oidc?state=xyz' })

      expect(response.headers.location).toBe('/home')
    } finally {
      await server.stop()
    }
  })
})
