import permissionsPlugin from './permissions.js'
import { fetchBusinessPermissions } from '~/src/server/common/services/consolidated-view/consolidated-view.service.js'
import { can } from '~/src/server/common/helpers/permissions/can.js'
import { vi } from 'vitest'
import { log, LogCodes } from '~/src/server/common/helpers/logging/log.js'

vi.mock('~/src/server/common/helpers/logging/log.js', async (importOriginal) => ({
  ...(await importOriginal()),
  log: vi.fn()
}))

vi.mock('~/src/server/common/services/consolidated-view/consolidated-view.service.js', () => ({
  fetchBusinessPermissions: vi.fn()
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
    const missingSbiRequest = (sbi, credentials = {}) => ({
      path: '/apply',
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
      ['"undefined"', 'undefined'],
      ['undefined', undefined],
      ['null', null]
    ])('logs a missing SBI as %s and still calls the DAL', async (sbiValue, sbi) => {
      fetchBusinessPermissions.mockResolvedValue({ role: 'Employee', permissionGroups: [] })
      const request = missingSbiRequest(sbi)

      expect(await onPostAuthHandler(request, h)).toBe(h.continue)

      expect(log).toHaveBeenCalledExactlyOnceWith(
        LogCodes.PERMISSIONS.MISSING_SBI,
        {
          sbiValue,
          relationshipFieldCount: 6,
          sessionVersion: 2,
          userId: '1100000001',
          path: '/apply'
        },
        request
      )
      expect(JSON.stringify(vi.mocked(log).mock.calls[0][1])).not.toContain('Test Farm')
      expect(fetchBusinessPermissions).toHaveBeenCalledExactlyOnceWith(request)
      expect(request.auth.credentials.permissions).toEqual([])
    })

    test('writes only the last 4 digits of the CRN and no relationship values to the log', async () => {
      fetchBusinessPermissions.mockResolvedValue({ role: 'Employee', permissionGroups: [] })

      await onPostAuthHandler(missingSbiRequest(''), h)

      const [logCode, details] = vi.mocked(log).mock.calls[0]
      const message = logCode.messageFunc(details)
      expect(message).toBe(
        'Fetching permissions with a missing signed-in SBI, sbi="", CRN=******0001, relationshipFieldCount=6, sessionVersion=2, path=/apply'
      )
      expect(message).not.toContain('1100000001')
      expect(message).toContain('******0001')
      expect(message).not.toContain('Test Farm')
    })

    test('passes on the DAL failure unchanged, so the user sees the same error page as before', async () => {
      const error = new Error('DAL rejected empty SBI')
      fetchBusinessPermissions.mockRejectedValue(error)

      await expect(onPostAuthHandler(missingSbiRequest(''), h)).rejects.toBe(error)
      expect(log).toHaveBeenCalledOnce()
    })

    test.each([
      ['no relationships', { relationships: undefined }],
      ['no matching relationship', { currentRelationshipId: 'rel-2' }],
      ['malformed relationships', { relationships: [null, 42, { id: 'rel-1' }] }]
    ])('logs and carries on with %s', async (_description, credentials) => {
      fetchBusinessPermissions.mockResolvedValue({ role: 'Employee', permissionGroups: [] })

      expect(await onPostAuthHandler(missingSbiRequest(undefined, credentials), h)).toBe(h.continue)

      expect(log).toHaveBeenCalledWith(
        LogCodes.PERMISSIONS.MISSING_SBI,
        expect.objectContaining({ sbiValue: 'undefined', relationshipFieldCount: 'not_found' }),
        expect.any(Object)
      )
      expect(fetchBusinessPermissions).toHaveBeenCalledOnce()
    })

    test('does not log when the SBI is present', async () => {
      fetchBusinessPermissions.mockResolvedValue({ role: 'Employee', permissionGroups: [] })

      await onPostAuthHandler(missingSbiRequest('sbi-1'), h)

      expect(log).not.toHaveBeenCalled()
    })

    test('does not log when permissions are already cached', async () => {
      yarStore.set('permissions:1100000001:', { role: 'Employee', permissionGroups: [] })

      await onPostAuthHandler(missingSbiRequest(''), h)

      expect(log).not.toHaveBeenCalled()
      expect(fetchBusinessPermissions).not.toHaveBeenCalled()
    })
  })
})
