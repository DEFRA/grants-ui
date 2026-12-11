import Hapi from '@hapi/hapi'
import { load } from 'cheerio'
import permissionsPlugin from './permissions.js'
import { nunjucksConfig } from '~/src/config/nunjucks/nunjucks.js'
import { catchAll } from '~/src/server/common/helpers/errors.js'
import {
  fetchBusinessPermissions,
  getAccountBarNames
} from '~/src/server/common/services/consolidated-view/consolidated-view.service.js'
import { can } from '~/src/server/common/helpers/permissions/can.js'
import { vi } from 'vitest'
import { log, LogCodes } from '~/src/server/common/helpers/logging/log.js'

vi.mock('~/src/server/common/helpers/logging/log.js', async (importOriginal) => ({
  ...(await importOriginal()),
  log: vi.fn()
}))

vi.mock('~/src/server/common/services/consolidated-view/consolidated-view.service.js', () => ({
  fetchBusinessPermissions: vi.fn(),
  getAccountBarNames: vi.fn()
}))

vi.mock('~/src/server/common/helpers/permissions/can.js', () => ({
  can: vi.fn()
}))

describe('permissions plugin', () => {
  let onPostAuthHandler
  let server
  let h
  let yarStore
  let yar

  beforeEach(async () => {
    server = {
      decorate: vi.fn(),
      ext: vi.fn((event, handler) => {
        onPostAuthHandler = handler
      })
    }

    h = {
      continue: Symbol('continue')
    }

    yarStore = new Map()
    yar = {
      get: vi.fn((key) => yarStore.get(key)),
      set: vi.fn((key, value) => yarStore.set(key, value))
    }

    await permissionsPlugin.plugin.register(server)
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  test('registers request.can decoration', () => {
    expect(server.decorate).toHaveBeenCalledWith('request', 'can', expect.any(Function))
  })

  test('registers onPostAuth extension', () => {
    expect(server.ext).toHaveBeenCalledWith('onPostAuth', expect.any(Function))
  })

  test('skips unauthenticated requests', async () => {
    const request = {
      path: '/some-path',
      auth: {
        isAuthenticated: false
      }
    }

    const result = await onPostAuthHandler(request, h)

    expect(fetchBusinessPermissions).not.toHaveBeenCalled()
    expect(result).toBe(h.continue)
  })

  test.each(['/health', '/health/live', '/auth/login'])('skips excluded path %s', async (path) => {
    const request = {
      path,
      auth: {
        isAuthenticated: true
      }
    }

    const result = await onPostAuthHandler(request, h)

    expect(fetchBusinessPermissions).not.toHaveBeenCalled()
    expect(result).toBe(h.continue)
  })

  test('fetches permissions for authenticated non-excluded requests', async () => {
    const permissionGroups = ['group-1']

    fetchBusinessPermissions.mockResolvedValue({ permissionGroups })

    const request = {
      path: '/apply',
      yar,
      auth: {
        isAuthenticated: true,
        credentials: { crn: 'crn-1', sbi: 'sbi-1' }
      }
    }

    const result = await onPostAuthHandler(request, h)

    expect(fetchBusinessPermissions).toHaveBeenCalledWith(request)

    expect(request.auth.credentials.permissions).toEqual(permissionGroups)

    expect(result).toBe(h.continue)
  })

  test('caches permissions in yar keyed by crn+sbi on first call', async () => {
    const permissionGroups = ['group-1']

    fetchBusinessPermissions.mockResolvedValue({ permissionGroups })

    const request = {
      path: '/apply',
      yar,
      auth: {
        isAuthenticated: true,
        credentials: { crn: 'crn-1', sbi: 'sbi-1' }
      }
    }

    await onPostAuthHandler(request, h)

    expect(fetchBusinessPermissions).toHaveBeenCalledTimes(1)
    expect(yar.set).toHaveBeenCalledWith('permissions:crn-1:sbi-1', { permissionGroups })
  })

  test('reuses cached permissions on subsequent requests in same session', async () => {
    const permissionGroups = ['group-1']

    fetchBusinessPermissions.mockResolvedValue({ permissionGroups })

    const makeRequest = () => ({
      path: '/apply',
      yar,
      auth: {
        isAuthenticated: true,
        credentials: { crn: 'crn-1', sbi: 'sbi-1' }
      }
    })

    const firstRequest = makeRequest()
    await onPostAuthHandler(firstRequest, h)

    const secondRequest = makeRequest()
    await onPostAuthHandler(secondRequest, h)

    expect(fetchBusinessPermissions).toHaveBeenCalledTimes(1)
    expect(secondRequest.auth.credentials.permissions).toEqual(permissionGroups)
  })

  test('fetches separately for a different crn+sbi', async () => {
    fetchBusinessPermissions
      .mockResolvedValueOnce({ permissionGroups: ['group-1'] })
      .mockResolvedValueOnce({ permissionGroups: ['group-2'] })

    const firstRequest = {
      path: '/apply',
      yar,
      auth: {
        isAuthenticated: true,
        credentials: { crn: 'crn-1', sbi: 'sbi-1' }
      }
    }
    await onPostAuthHandler(firstRequest, h)

    const secondRequest = {
      path: '/apply',
      yar,
      auth: {
        isAuthenticated: true,
        credentials: { crn: 'crn-2', sbi: 'sbi-2' }
      }
    }
    await onPostAuthHandler(secondRequest, h)

    expect(fetchBusinessPermissions).toHaveBeenCalledTimes(2)
    expect(firstRequest.auth.credentials.permissions).toEqual(['group-1'])
    expect(secondRequest.auth.credentials.permissions).toEqual(['group-2'])
  })

  test('adds request.can helper', async () => {
    const permissionGroups = ['group-1']

    fetchBusinessPermissions.mockResolvedValue({ permissionGroups })

    can.mockReturnValue(true)

    const request = {
      path: '/apply',
      yar,
      auth: {
        isAuthenticated: true,
        credentials: { crn: 'crn-1', sbi: 'sbi-1' }
      }
    }

    await onPostAuthHandler(request, h)

    const decoratedCan = server.decorate.mock.calls.find(
      ([type, property]) => type === 'request' && property === 'can'
    )[2]

    const result = decoratedCan.call(request, 'submit', 'application')

    expect(can).toHaveBeenCalledWith(permissionGroups, 'submit', 'application')

    expect(result).toBe(true)
  })

  test('keeps the raw role and uses an opaque token that changes with session or business', async () => {
    fetchBusinessPermissions.mockResolvedValue({ role: 'Business Owner', permissionGroups: [] })
    const makeRequest = (sessionId = 'session-a', sbi = 'sbi-1') => ({
      path: '/apply',
      yar,
      app: {},
      auth: { isAuthenticated: true, credentials: { sessionId, crn: 'crn-1', sbi } }
    })
    const first = makeRequest()
    await onPostAuthHandler(first, h)
    expect(first.app.userRoleAnalytics.role).toBe('Business Owner')
    expect(first.app.userRoleAnalytics.token).toEqual(expect.any(String))
    const next = makeRequest()
    await onPostAuthHandler(next, h)
    expect(next.app.userRoleAnalytics).toEqual(first.app.userRoleAnalytics)
    const otherBusiness = makeRequest('session-a', 'sbi-2')
    await onPostAuthHandler(otherBusiness, h)
    expect(otherBusiness.app.userRoleAnalytics.token).not.toBe(first.app.userRoleAnalytics.token)
    const newSession = makeRequest('session-b')
    await onPostAuthHandler(newSession, h)
    expect(newSession.app.userRoleAnalytics.token).not.toBe(first.app.userRoleAnalytics.token)
    expect(newSession.auth.credentials.permissions).toEqual([])
  })

  test('restores cached role analytics on the unauthorised landing page after redirect', async () => {
    fetchBusinessPermissions.mockResolvedValue({ role: 'Business Partner', permissionGroups: [] })
    const makeRequest = (path) => ({
      path,
      yar,
      app: {},
      auth: { isAuthenticated: true, credentials: { sessionId: 'session-a', crn: 'crn-1', sbi: 'sbi-2' } }
    })
    const journey = makeRequest('/farm-payments/start')
    await onPostAuthHandler(journey, h)
    const landingPage = makeRequest('/auth/journey-unauthorised')
    await onPostAuthHandler(landingPage, h)
    expect(landingPage.app.userRoleAnalytics).toEqual(journey.app.userRoleAnalytics)
    expect(fetchBusinessPermissions).toHaveBeenCalledTimes(1)
  })

  test.each([undefined, [], { permissionGroups: [] }])(
    'renders the unauthorised landing page without fetching DAL for cache %j',
    async (cached) => {
      if (cached) {
        yarStore.set('permissions:crn-1:sbi-2', cached)
      }
      fetchBusinessPermissions.mockRejectedValue(new Error('DAL unavailable'))
      const request = {
        path: '/auth/journey-unauthorised',
        yar,
        app: {},
        auth: { isAuthenticated: true, credentials: { sessionId: 'session-a', crn: 'crn-1', sbi: 'sbi-2' } }
      }
      expect(await onPostAuthHandler(request, h)).toBe(h.continue)
      expect(request.app.userRoleAnalytics).toBeUndefined()
      expect(fetchBusinessPermissions).not.toHaveBeenCalled()
    }
  )

  test('refreshes legacy array caches to obtain the role', async () => {
    yarStore.set('permissions:crn-1:sbi-1', [])
    fetchBusinessPermissions.mockResolvedValue({ role: 'Agent', permissionGroups: [] })
    const request = {
      path: '/apply',
      yar,
      app: {},
      auth: { isAuthenticated: true, credentials: { sessionId: 'session-a', crn: 'crn-1', sbi: 'sbi-1' } }
    }
    await onPostAuthHandler(request, h)
    expect(fetchBusinessPermissions).toHaveBeenCalledTimes(1)
    expect(request.app.userRoleAnalytics.role).toBe('Agent')
  })

  test('propagates errors from fetchBusinessPermissions', async () => {
    const error = new Error('permissions failed')

    fetchBusinessPermissions.mockRejectedValue(error)

    const request = {
      path: '/apply',
      yar,
      auth: {
        isAuthenticated: true,
        credentials: { crn: 'crn-1', sbi: 'sbi-1' }
      }
    }

    await expect(onPostAuthHandler(request, h)).rejects.toThrow(error)
  })

  describe('missing SBI', () => {
    const response = { code: vi.fn().mockReturnThis(), takeover: vi.fn().mockReturnThis() }

    beforeEach(() => {
      h.view = vi.fn().mockReturnValue(response)
    })

    const missingSbiRequest = (sbi, credentials = {}) => ({
      path: '/apply',
      url: new URL('/apply', 'http://localhost'),
      yar,
      app: {},
      auth: {
        isAuthenticated: true,
        credentials: {
          sessionId: 'session-a',
          crn: '1100000001',
          sbi,
          version: 2,
          currentRelationshipId: 'rel-1',
          relationships: ['rel-1::Test Farm:1:Employee:1'],
          ...credentials
        }
      }
    })

    test.each([
      ['""', ''],
      ['" "', ' '],
      ['"undefined"', 'undefined'],
      ['"null"', 'null'],
      ['undefined', undefined],
      ['null', null]
    ])('returns a 403 and logs the missing SBI as %s', async (sbiValue, sbi) => {
      const request = missingSbiRequest(sbi)

      expect(await onPostAuthHandler(request, h)).toBe(response)
      expect(h.view).toHaveBeenCalledWith('errors/403-missing-sbi', {
        accountBar: { showSignOut: true },
        switchOrganisationUrl: '/auth/organisation?redirect=%2Fapply'
      })
      expect(response.code).toHaveBeenCalledWith(403)
      expect(response.takeover).toHaveBeenCalledOnce()

      expect(log).toHaveBeenCalledExactlyOnceWith(
        LogCodes.PERMISSIONS.MISSING_SBI,
        {
          sbiValue,
          relationshipFieldCount: 6,
          sessionVersion: 2,
          userId: '1100000001',
          path: '/apply',
          errorMessage: 'Signed-in organisation has no SBI'
        },
        request
      )
      expect(JSON.stringify(vi.mocked(log).mock.calls[0][1])).not.toContain('Test Farm')
      expect(fetchBusinessPermissions).not.toHaveBeenCalled()
      expect(request.auth.credentials.permissions).toBeUndefined()
    })

    test('writes only the last 4 digits of the CRN and no relationship values to the log', async () => {
      await onPostAuthHandler(missingSbiRequest(''), h)

      const [logCode, details] = vi.mocked(log).mock.calls[0]
      const message = logCode.messageFunc(details)
      expect(message).toBe(
        'Access denied because the signed-in organisation has no SBI, sbi="", CRN=******0001, relationshipFieldCount=6, sessionVersion=2, path=/apply'
      )
      expect(message).not.toContain('1100000001')
      expect(message).toContain('******0001')
      expect(message).not.toContain('Test Farm')
    })

    test.each([
      ['no relationships', { relationships: undefined }],
      ['no matching relationship', { currentRelationshipId: 'rel-2' }],
      ['malformed relationships', { relationships: [null, 42, { id: 'rel-1' }] }]
    ])('returns a 403 with %s', async (_description, credentials) => {
      expect(await onPostAuthHandler(missingSbiRequest(undefined, credentials), h)).toBe(response)

      expect(log).toHaveBeenCalledWith(
        LogCodes.PERMISSIONS.MISSING_SBI,
        expect.objectContaining({ sbiValue: 'undefined', relationshipFieldCount: 'not_found' }),
        expect.any(Object)
      )
      expect(fetchBusinessPermissions).not.toHaveBeenCalled()
    })

    test('does not log when the SBI is present', async () => {
      fetchBusinessPermissions.mockResolvedValue({ role: 'Employee', permissionGroups: [] })

      await onPostAuthHandler(missingSbiRequest('sbi-1'), h)

      expect(log).not.toHaveBeenCalled()
    })

    test('returns a 403 even if permissions for a missing SBI were previously cached', async () => {
      yarStore.set('permissions:1100000001:', { role: 'Employee', permissionGroups: [] })

      expect(await onPostAuthHandler(missingSbiRequest(''), h)).toBe(response)
      expect(yar.get).not.toHaveBeenCalled()
      expect(fetchBusinessPermissions).not.toHaveBeenCalled()
    })

    test('renders the bespoke 403 without looking up permissions or account bar names', async () => {
      const server = Hapi.server()
      await server.register([nunjucksConfig, permissionsPlugin])
      server.auth.scheme('test', () => ({ authenticate: (_request, toolkit) => toolkit.unauthenticated(new Error()) }))
      server.auth.strategy('session', 'test')
      server.auth.default('session')
      server.ext('onPreResponse', catchAll)
      const handler = vi.fn(() => 'application')
      server.route({ method: 'GET', path: '/apply', handler })

      const pageUrl = '/apply?section=business%20details&item=1&item=2'
      const result = await server.inject({
        url: pageUrl,
        auth: { strategy: 'session', credentials: missingSbiRequest('undefined').auth.credentials }
      })

      expect(result.statusCode).toBe(403)
      const $ = load(result.payload)
      const content = $('main .govuk-grid-column-two-thirds')
      expect(content.find('h1.govuk-heading-l').text()).toBe('You cannot use this service for this organisation')
      expect(content.find('h2.govuk-heading-m').text()).toBe('If you need help')
      const pageText = content.text().replace(/\s+/g, ' ').trim()
      expect(pageText).toContain('The organisation you selected does not have a Single Business Identifier (SBI).')
      expect(pageText).toContain(
        'If you’re an agent, select the farming business you represent. You need the right permissions for that business to use the service.'
      )
      const switchLink = content.find('a[href^="/auth/organisation?"]')
      expect(switchLink.text()).toBe('Switch organisation')
      expect(switchLink.attr('href')).toBe(`/auth/organisation?redirect=${encodeURIComponent(pageUrl)}`)
      expect(pageText).toContain(
        'Contact the Rural Payments Agency (RPA) for help with your organisation or business permissions.'
      )
      expect(pageText).toContain('Telephone: 03000 200 301 Monday to Friday, 8:30am to 5pm (excluding bank holidays).')
      expect(
        content
          .find('strong')
          .map((_index, element) => $(element).text())
          .get()
      ).toEqual(['Telephone:', 'Email:'])
      expect(content.find('a[href="mailto:ruralpayments@defra.gov.uk"]').text()).toBe('ruralpayments@defra.gov.uk')
      expect($('.defra-account-bar').text().trim()).toBe('Sign out')
      expect($('.defra-account-bar a').attr('href')).toBe('/auth/sign-out')
      expect(fetchBusinessPermissions).not.toHaveBeenCalled()
      expect(getAccountBarNames).not.toHaveBeenCalled()
      expect(handler).not.toHaveBeenCalled()
      expect(log.mock.calls.filter(([code]) => code === LogCodes.PERMISSIONS.MISSING_SBI)).toHaveLength(1)
    })
  })
})
