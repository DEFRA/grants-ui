import { vi } from 'vitest'
import { mockGrantRequest, mockSimpleRequest } from '~/src/__mocks__/hapi-mocks.js'

const mockReadFileSync = vi.fn()
const mockLog = vi.fn()
let MockLogCodes

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    readFileSync: mockReadFileSync
  }
})
vi.mock('~/src/server/common/helpers/logging/log.js', async () => {
  const { mockLogHelper } = await import('~/src/__mocks__')
  const helper = mockLogHelper()
  MockLogCodes = helper.LogCodes
  return {
    ...helper,
    log: (...args) => mockLog(...args),
    debug: (...args) => mockLog(...args)
  }
})

vi.mock('~/src/config/config.js', async () => {
  const { mockConfig } = await import('~/src/__mocks__')
  return mockConfig({
    assetPath: '/public',
    isProduction: true,
    root: '/test/root',
    serviceName: 'Farm and Land Service',
    'cookieConsent.cookiePolicyUrl': '/cookies',
    'cookieConsent.cookieName': 'cookie_consent',
    'cookieConsent.expiryDays': 365,
    'googleAnalytics.trackingId': undefined,
    'session.cookie.ttl': 14400000, // 4 hours in milliseconds
    'notificationBanner.excludedPathSuffixes': ['/confirmation', '/print-submitted-application'],
    'feedback.surveyUrl': 'https://qualtrics.example/jfe/form/SV_test'
  })
})

vi.mock('~/src/config/nunjucks/context/build-navigation.js', () => ({
  buildNavigation: () => [
    {
      current: true,
      text: 'Manage your applications',
      href: '/test-grant/applications'
    }
  ]
}))

const getExpectedContext = () => ({
  assetPath: '/public/assets/rebrand',
  defraAssetPath: '/public/assets/defra',
  grantPhase: 'private-beta',
  govukBranding: false,
  breadcrumbs: [],
  getAssetPath: expect.any(Function),
  navigation: [
    {
      current: true,
      text: 'Manage your applications',
      href: '/test-grant/applications'
    }
  ],
  serviceName: 'Farm and Land Service',
  serviceUrl: '/',
  cdpEnvironment: undefined,
  environmentBanner: null,
  componentMapsEnabled: false,
  gaTrackingId: undefined,
  cookiePolicyUrl: expect.any(String),
  cookieConsentName: expect.any(String),
  cookieConsentExpiryDays: expect.any(Number),
  sessionCookieTtl: expect.any(Number),
  cookieBannerConfig: expect.any(Object),
  crumb: undefined,
  currentPath: '/',
  notificationBanner: null,
  cookiesPolicy: { confirmed: false, analytics: false },
  feedbackSurveyUrl: null,
  auth: {
    isAuthenticated: false,
    name: undefined,
    organisationName: undefined,
    crn: undefined,
    relationshipId: undefined,
    sbi: undefined
  }
})

const setupManifestSuccess = () => {
  mockReadFileSync.mockReturnValue(`{
    "application.js": "javascripts/application.js",
    "stylesheets/application.scss": "stylesheets/application.css"
  }`)
}

const setupManifestError = (errorMessage = 'File not found') => {
  mockReadFileSync.mockImplementation(() => {
    throw new Error(errorMessage)
  })
}

const importContext = async () => {
  vi.resetModules()
  return await import('~/src/config/nunjucks/context/context.js')
}

const createAuthRequest = (credentials, cacheValue = null) => ({
  ...mockSimpleRequest({ path: '/' }),
  auth: { isAuthenticated: true, credentials },
  server: {
    app: {
      cache: {
        get: vi.fn(() => (cacheValue ? { names: cacheValue } : null))
      }
    }
  }
})

const requestWithMetadata = (metadata, path = '/') => ({
  ...mockSimpleRequest({ path }),
  app: { model: { def: { metadata } } }
})

describe('context', () => {
  const mockRequest = mockSimpleRequest({ path: '/' })

  afterEach(() => {
    vi.clearAllMocks()
  })

  describe('environment banner', () => {
    test.each(['dev', 'test', 'perf-test', 'ext-test', 'prod'])(
      'uses the CDP environment in %s even when NODE_ENV is production',
      async (cdpEnvironment) => {
        setupManifestSuccess()
        const contextImport = await importContext()
        const { config } = await import('~/src/config/config.js')
        const get = vi.mocked(config.get).getMockImplementation()

        await vi.mocked(config.get).withImplementation(
          (key) => (key === 'cdpEnvironment' ? cdpEnvironment : get(key)),
          async () => {
            const result = await contextImport.context(mockRequest)

            if (cdpEnvironment === 'prod') {
              expect(result.environmentBanner).toBeNull()
            } else {
              expect(result.environmentBanner).toMatchObject({ label: cdpEnvironment.toUpperCase() })
            }
          }
        )
      }
    )
  })

  describe('Webpack manifest file handling', () => {
    test('Should provide expected context when manifest read succeeds', async () => {
      setupManifestSuccess()

      const contextImport = await importContext()
      const contextResult = await contextImport.context(mockRequest)

      expect(contextResult).toEqual(getExpectedContext())
    })

    test('Should log error when webpack manifest file read fails', async () => {
      setupManifestError('File not found')

      const contextImport = await importContext()
      await contextImport.context(mockRequest)

      expect(mockLog).toHaveBeenCalledWith(
        MockLogCodes.SYSTEM.SERVER_ERROR,
        {
          errorMessage: expect.stringContaining('Webpack assets-manifest.json not found')
        },
        mockRequest
      )
    })

    test.each([true, false])(
      'refreshes rebuilt asset paths outside production (isProduction=%s)',
      async (isProduction) => {
        const contextImport = await importContext()
        const { config } = await import('~/src/config/config.js')
        const get = vi.mocked(config.get).getMockImplementation()
        mockReadFileSync
          .mockReset()
          .mockReturnValueOnce(JSON.stringify({ 'application.js': 'javascripts/application.1111111.js' }))
          .mockReturnValueOnce(JSON.stringify({ 'application.js': 'javascripts/application.2222222.js' }))

        await vi.mocked(config.get).withImplementation(
          (key) => (key === 'isProduction' ? isProduction : get(key)),
          async () => {
            const first = (await contextImport.context(mockRequest)).getAssetPath('application.js')
            const second = (await contextImport.context(mockRequest)).getAssetPath('application.js')

            expect(first).toBe('/public/javascripts/application.1111111.js')
            expect(second).toBe(`/public/javascripts/application.${isProduction ? '1111111' : '2222222'}.js`)
            expect(mockReadFileSync).toHaveBeenCalledTimes(isProduction ? 1 : 2)
          }
        )
      }
    )
  })

  describe('Asset path resolution', () => {
    test.each([
      { asset: 'application.js', expected: '/public/application.js' },
      { asset: 'styles.css', expected: '/public/styles.css' }
    ])('Should provide asset path for $asset', async ({ asset, expected }) => {
      setupManifestError()
      const contextImport = await importContext()
      const contextResult = await contextImport.context(mockRequest)

      expect(typeof contextResult.getAssetPath).toBe('function')
      expect(contextResult.getAssetPath(asset)).toBe(expected)
    })

    test('Should provide fallback asset path for invalid manifest entry', async () => {
      setupManifestSuccess()

      const contextImport = await importContext()
      const contextResult = await contextImport.context(mockRequest)

      expect(contextResult.getAssetPath('an-image.png')).toBe('/public/an-image.png')
    })

    test('Should handle asset path resolution gracefully', async () => {
      const contextImport = await import('~/src/config/nunjucks/context/context.js')
      const contextResult = await contextImport.context(mockRequest)

      expect(contextResult.getAssetPath('application.js')).toMatch(/\/public\/.*application\.js/)
      expect(contextResult.getAssetPath('stylesheets/application.scss')).toMatch(
        /\/public\/.*stylesheets\/application\.css/
      )

      const path1 = contextResult.getAssetPath('test.js')
      const path2 = contextResult.getAssetPath('test.js')
      expect(path1).toBe(path2)
    })

    test('Should fall back to default asset path for missing manifest entry', async () => {
      mockReadFileSync.mockReturnValue(
        JSON.stringify({
          'application.js': 'javascripts/application.js'
        })
      )

      const contextImport = await importContext()
      const contextResult = await contextImport.context(mockRequest)

      expect(contextResult.getAssetPath('missing-asset.png')).toBe('/public/missing-asset.png')
    })
  })

  describe('Error handling scenarios', () => {
    test('Should return minimal context when manifest read error occurs', async () => {
      setupManifestError('File read failed')

      const contextImport = await importContext()
      const contextResult = await contextImport.context(mockRequest)

      expect(contextResult).toMatchObject({
        assetPath: '/public/assets/rebrand',
        serviceName: 'Farm and Land Service',
        cookiePolicyUrl: '/cookies',
        cookieConsentName: 'cookie_consent',
        cookieConsentExpiryDays: 365
      })

      expect(mockLog).toHaveBeenCalledWith(
        MockLogCodes.SYSTEM.SERVER_ERROR,
        {
          errorMessage: expect.stringContaining('Webpack assets-manifest.json not found')
        },
        mockRequest
      )
    })

    test('Should log error and continue when manifest read fails', async () => {
      setupManifestError('Manifest not found')

      const contextImport = await importContext()
      const contextResult = await contextImport.context(mockRequest)

      expect(mockLog).toHaveBeenCalledWith(
        MockLogCodes.SYSTEM.SERVER_ERROR,
        {
          errorMessage: expect.stringContaining('Webpack assets-manifest.json not found')
        },
        mockRequest
      )
      expect(contextResult.getAssetPath('test.js')).toBe('/public/test.js')
    })

    test.each([
      { asset: 'test-asset.js', expected: '/public/test-asset.js' },
      { asset: 'images/logo.png', expected: '/public/images/logo.png' }
    ])('Should provide working fallback getAssetPath for $asset', async ({ asset, expected }) => {
      mockReadFileSync.mockReturnValue('{}')

      const contextImport = await importContext()
      const contextResult = await contextImport.context(mockRequest)

      expect(contextResult.getAssetPath(asset)).toBe(expected)
    })
  })

  describe('Session and authentication handling', () => {
    test('Should provide correct auth properties when authenticated', async () => {
      const credentials = {
        sbi: '800000602',
        crn: 'crn123',
        name: 'John Doe',
        organisationName: 'Farm 1',
        relationshipId: 'rel456',
        sessionId: 'valid-session-id'
      }
      const names = { name: 'Jane Test', organisationName: 'Test Farm' }
      const request = createAuthRequest(credentials, names)
      request.path = '/home'

      const contextImport = await importContext()
      const contextResult = await contextImport.context(request)

      expect(contextResult.auth).toEqual({
        isAuthenticated: true,
        sbi: '800000602',
        crn: 'crn123',
        name: 'John Doe',
        organisationName: 'Farm 1',
        relationshipId: 'rel456'
      })
      expect(contextResult.accountBar).toEqual({
        sbi: credentials.sbi,
        name: 'Jane Test',
        organisationName: 'Test Farm'
      })
    })

    test('Should handle cache returning null and use empty session', async () => {
      const request = createAuthRequest({ sessionId: 'valid-session-id' }, null)

      const contextImport = await importContext()
      const contextResult = await contextImport.context(request)

      expect(contextResult.auth).toEqual({
        isAuthenticated: true,
        sbi: undefined,
        crn: undefined,
        name: undefined,
        organisationName: undefined,
        relationshipId: undefined
      })
    })

    test('Should return empty session when cache is not available', async () => {
      const requestWithAuth = {
        ...mockSimpleRequest({ path: '/' }),
        auth: { isAuthenticated: true, credentials: { sessionId: 'test-session' } },
        server: { app: {} }
      }

      const contextImport = await importContext()
      const contextResult = await contextImport.context(requestWithAuth)

      expect(contextResult.auth).toEqual({
        isAuthenticated: true,
        sbi: undefined,
        crn: undefined,
        name: undefined,
        organisationName: undefined,
        relationshipId: undefined
      })
    })
  })

  describe('Cookie consent configuration in context', () => {
    test('includes cookie consent config values', async () => {
      setupManifestSuccess()

      const contextImport = await import('~/src/config/nunjucks/context/context.js')
      const contextResult = await contextImport.context(mockRequest)

      expect(contextResult).toMatchObject({
        cookiePolicyUrl: '/cookies',
        cookieConsentName: 'cookie_consent',
        cookieConsentExpiryDays: 365,
        gaTrackingId: undefined
      })
    })

    test('includes cookie config in minimal fallback context', async () => {
      mockReadFileSync.mockReturnValue('{}')

      const contextImport = await importContext()
      const contextResult = await contextImport.context(mockRequest)

      expect(contextResult.cookiePolicyUrl).toBe('/cookies')
      expect(contextResult.cookieConsentName).toBe('cookie_consent')
      expect(contextResult.cookieConsentExpiryDays).toBe(365)
    })

    test('includes cookieBannerConfig with correct structure', async () => {
      setupManifestSuccess()

      const contextImport = await import('~/src/config/nunjucks/context/context.js')
      const contextResult = await contextImport.context(mockRequest)

      expect(contextResult.cookieBannerConfig).toBeDefined()
      expect(contextResult.cookieBannerConfig.ariaLabel).toBe('Cookies on Farm and Land Service')
      expect(contextResult.cookieBannerConfig.classes).toBe('js-cookies-container js-cookies-banner')
      expect(contextResult.cookieBannerConfig.attributes['data-cookie-name']).toBe('cookie_consent')
      expect(contextResult.cookieBannerConfig.attributes['data-cookie-policy-url']).toBe('/cookies')
      expect(contextResult.cookieBannerConfig.messages).toHaveLength(3)
      expect(contextResult.cookieBannerConfig.messages[0].actions).toHaveLength(3)
    })

    test('includes returnUrl in cookieBannerConfig data-cookie-policy-url when request has a url', async () => {
      setupManifestSuccess()

      const requestWithUrl = {
        ...mockSimpleRequest({ path: '/woodland/task-list' }),
        url: { pathname: '/woodland/task-list', search: '', hash: '' }
      }

      const contextImport = await importContext()
      const contextResult = await contextImport.context(requestWithUrl)

      const expectedUrl = '/cookies?returnUrl=%2Fwoodland%2Ftask-list'
      expect(contextResult.cookiePolicyUrl).toBe(expectedUrl)
      expect(contextResult.cookieBannerConfig.attributes['data-cookie-policy-url']).toBe(expectedUrl)
    })

    test('cookieBannerNoscriptConfig is no longer in context (unified banner)', async () => {
      setupManifestSuccess()

      const contextImport = await import('~/src/config/nunjucks/context/context.js')
      const contextResult = await contextImport.context(mockRequest)

      expect(contextResult.cookieBannerNoscriptConfig).toBeUndefined()
    })

    test('includes cookie banner configs in fallback context', async () => {
      mockReadFileSync.mockReturnValue('{}')

      const contextImport = await importContext()
      const contextResult = await contextImport.context(mockRequest)

      expect(contextResult.cookieBannerConfig).toBeDefined()
      expect(contextResult.cookieBannerConfig.ariaLabel).toBe('Cookies on Farm and Land Service')
      expect(contextResult.cookieBannerConfig.attributes['data-cookie-name']).toBe('cookie_consent')

      expect(contextResult.cookieBannerNoscriptConfig).toBeUndefined()
    })
  })

  describe('Session cookie TTL', () => {
    test('includes sessionCookieTtl in context', async () => {
      setupManifestSuccess()

      const contextImport = await import('~/src/config/nunjucks/context/context.js')
      const contextResult = await contextImport.context(mockRequest)

      expect(contextResult.sessionCookieTtl).toBeDefined()
      expect(contextResult.sessionCookieTtl).toBe(14400000)
    })

    test('includes sessionCookieTtl in fallback context', async () => {
      mockReadFileSync.mockReturnValue('{}')

      const contextImport = await importContext()
      const contextResult = await contextImport.context(mockRequest)

      expect(contextResult.sessionCookieTtl).toBeDefined()
      expect(contextResult.sessionCookieTtl).toBe(14400000)
    })
  })

  describe('Cookie consent metadata overrides', () => {
    test('Should use cookieConsent metadata from request when available', async () => {
      setupManifestSuccess()

      const request = requestWithMetadata({
        cookieConsent: {
          serviceName: 'Custom Service',
          cookiePolicyUrl: '/custom-cookies',
          expiryDays: 90
        }
      })

      const contextImport = await importContext()
      const contextResult = await contextImport.context(request)

      expect(contextResult.serviceName).toBe('Custom Service')
      expect(contextResult.cookiePolicyUrl).toBe('/custom-cookies')
      expect(contextResult.cookieConsentExpiryDays).toBe(90)
    })

    test('Should fall back to config values when cookieConsent metadata is absent', async () => {
      setupManifestSuccess()

      const contextImport = await importContext()
      const contextResult = await contextImport.context(mockSimpleRequest({ path: '/' }))

      expect(contextResult.serviceName).toBe('Farm and Land Service')
      expect(contextResult.cookiePolicyUrl).toBe('/cookies')
      expect(contextResult.cookieConsentExpiryDays).toBe(365)
    })
  })

  describe('phase branding from resolved definitions', () => {
    test.each(['routingDefinition', 'stateWithDefinition'])(
      'uses %s when a standalone grant page has no forms-engine model',
      async (source) => {
        setupManifestSuccess()
        const request = {
          ...mockSimpleRequest({ path: '/test-grant/applications' }),
          app: { [source]: Promise.resolve({ definition: { definition: { metadata: { phase: 'public-beta' } } } }) }
        }

        const contextImport = await importContext()
        expect(await contextImport.context(request)).toMatchObject({ grantPhase: 'public-beta', govukBranding: true })
        expect(request.app.model).toBeUndefined()
      }
    )

    test('keeps the current form model phase ahead of other loaded definitions', async () => {
      setupManifestSuccess()
      const request = requestWithMetadata({ phase: 'private-beta' })
      request.app.routingDefinition = Promise.resolve({ definition: { definition: { metadata: { phase: 'live' } } } })

      const contextImport = await importContext()
      expect(await contextImport.context(request)).toMatchObject({ grantPhase: 'private-beta', govukBranding: false })
    })

    test('uses the application definition phase ahead of the latest routing definition', async () => {
      setupManifestSuccess()
      const request = {
        ...mockSimpleRequest(),
        app: {
          stateWithDefinition: Promise.resolve({ definition: { definition: { metadata: { phase: 'private-beta' } } } }),
          routingDefinition: Promise.resolve({ definition: { definition: { metadata: { phase: 'live' } } } })
        }
      }

      const contextImport = await importContext()
      expect(await contextImport.context(request)).toMatchObject({ grantPhase: 'private-beta', govukBranding: false })
    })

    test('renders with default branding without logging a previously failed definition again', async () => {
      setupManifestSuccess()
      const contextImport = await importContext()
      const request = {
        ...mockSimpleRequest(),
        app: { routingDefinition: Promise.reject(new Error('Definition loader failed')) }
      }

      expect(await contextImport.context(request)).toMatchObject({ grantPhase: 'private-beta', govukBranding: false })
      expect(mockLog).not.toHaveBeenCalled()
    })

    test.each([null, {}, { definition: {} }])(
      'defaults safely when the loaded definition is missing (%j)',
      async (envelope) => {
        setupManifestSuccess()
        const request = { ...mockSimpleRequest(), app: { routingDefinition: Promise.resolve(envelope) } }

        const contextImport = await importContext()
        expect(await contextImport.context(request)).toMatchObject({ grantPhase: 'private-beta', govukBranding: false })
      }
    )
  })

  describe('submitButtonText in context', () => {
    test('Should include submitButtonText when present in request metadata', async () => {
      setupManifestSuccess()

      const request = requestWithMetadata({ options: { submitButtonText: 'Save and continue' } })

      const contextImport = await importContext()
      const contextResult = await contextImport.context(request)

      expect(contextResult.submitButtonText).toBe('Save and continue')
    })

    test('Should not include submitButtonText when absent from request metadata', async () => {
      setupManifestSuccess()

      const contextImport = await importContext()
      const contextResult = await contextImport.context(mockSimpleRequest({ path: '/' }))

      expect(contextResult).not.toHaveProperty('submitButtonText')
    })

    test('Should prefer page-level config.submitButtonText over the grant-level option', async () => {
      setupManifestSuccess()

      const request = {
        ...requestWithMetadata({
          options: { submitButtonText: 'Save and continue' },
          pageConfig: { '/check-your-answers': { submitButtonText: 'Agree and submit' } }
        }),
        params: { path: 'check-your-answers' }
      }

      const contextImport = await importContext()
      const contextResult = await contextImport.context(request)

      expect(contextResult.submitButtonText).toBe('Agree and submit')
    })

    test('Should fall back to the grant-level option when the page has no submitButtonText', async () => {
      setupManifestSuccess()

      const request = {
        ...requestWithMetadata({
          options: { submitButtonText: 'Save and continue' },
          pageConfig: { '/check-your-answers': { hideBackLink: true } }
        }),
        params: { path: 'check-your-answers' }
      }

      const contextImport = await importContext()
      const contextResult = await contextImport.context(request)

      expect(contextResult.submitButtonText).toBe('Save and continue')
    })

    test('Should use page-level config.submitButtonText when there is no grant-level option', async () => {
      setupManifestSuccess()

      const request = {
        ...requestWithMetadata({
          pageConfig: { '/check-your-answers': { submitButtonText: 'Agree and submit' } }
        }),
        params: { path: 'check-your-answers' }
      }

      const contextImport = await importContext()
      const contextResult = await contextImport.context(request)

      expect(contextResult.submitButtonText).toBe('Agree and submit')
    })
  })

  describe('notificationBanner in context', () => {
    test('Should include notification banner params when enabled in request metadata', async () => {
      setupManifestSuccess()

      const request = requestWithMetadata(
        { notificationBanner: { enabled: true, titleText: 'Important', text: 'Deadline approaching' } },
        '/example/page-one'
      )

      const contextImport = await importContext()
      const contextResult = await contextImport.context(request)

      expect(contextResult.notificationBanner).toEqual({
        titleText: 'Important',
        classes: 'govuk-!-margin-top-4 govuk-!-margin-bottom-0',
        text: 'Deadline approaching'
      })
    })

    test('Should be null when no notification banner metadata is present', async () => {
      setupManifestSuccess()

      const contextImport = await importContext()
      const contextResult = await contextImport.context(mockSimpleRequest({ path: '/example/page-one' }))

      expect(contextResult.notificationBanner).toBeNull()
    })
  })

  describe('feedbackSurveyUrl in context', () => {
    test('injects a survey URL using the form definition survey label', async () => {
      setupManifestSuccess()

      const request = {
        ...mockGrantRequest({ slug: 'woodland' }),
        app: { model: { def: { metadata: { shortName: 'Woodland Management Plan' } } } }
      }

      const contextImport = await importContext()
      const contextResult = await contextImport.context(request)
      const url = new URL(contextResult.feedbackSurveyUrl)

      expect(url.searchParams.get('grant')).toBe('Woodland Management Plan')
      expect(url.searchParams.get('journey')).toBe('application-inprogress')
      expect(url.searchParams.get('url')).toBe('https://grants.example/woodland/summary')
    })

    test('injects a survey URL using the sentence-cased form definition filename when the label is absent', async () => {
      setupManifestSuccess()

      const request = mockGrantRequest({ slug: 'some-other-grant' })

      const contextImport = await importContext()
      const contextResult = await contextImport.context(request)

      const url = new URL(contextResult.feedbackSurveyUrl)
      expect(url.searchParams.get('grant')).toBe('Some other grant')
    })
  })

  describe('Fallback context getAssetPath', () => {
    test('Should use inline asset path function in fallback context', async () => {
      setupManifestSuccess()

      vi.doMock('~/src/config/nunjucks/context/build-navigation.js', () => ({
        buildNavigation: () => {
          throw new Error('Navigation build failed')
        }
      }))

      const contextImport = await importContext()
      const contextResult = await contextImport.context(mockRequest)

      expect(typeof contextResult.getAssetPath).toBe('function')
      expect(contextResult.getAssetPath('images/logo.png')).toBe('/public/images/logo.png')
      expect(contextResult.getAssetPath('test.js')).toBe('/public/test.js')
    })
  })

  describe('Fallback context on error', () => {
    test('preserves resolved branding if another part of the view context fails', async () => {
      setupManifestSuccess()
      vi.doMock('~/src/config/nunjucks/context/build-navigation.js', () => ({
        buildNavigation: () => {
          throw new Error('Navigation build failed')
        }
      }))
      const request = {
        ...mockSimpleRequest(),
        app: { routingDefinition: Promise.resolve({ definition: { definition: { metadata: { phase: 'live' } } } }) }
      }

      const contextImport = await importContext()
      expect(await contextImport.context(request)).toMatchObject({ grantPhase: 'live', govukBranding: true })
    })

    test('returns fallback context with correct structure when buildNavigation throws', async () => {
      setupManifestSuccess()

      vi.doMock('~/src/config/nunjucks/context/build-navigation.js', () => ({
        buildNavigation: () => {
          throw new Error('Navigation build failed')
        }
      }))

      const contextImport = await importContext()
      const contextResult = await contextImport.context(mockRequest)

      expect(mockLog).toHaveBeenCalledWith(
        MockLogCodes.SYSTEM.SERVER_ERROR,
        { errorMessage: expect.stringContaining('Error building context:') },
        mockRequest
      )

      expect(contextResult).toMatchObject({
        assetPath: '/public/assets/rebrand',
        serviceName: 'Farm and Land Service',
        serviceUrl: '/',
        cookiePolicyUrl: '/cookies',
        cookieConsentName: 'cookie_consent',
        cookieConsentExpiryDays: 365,
        sessionCookieTtl: 14400000,
        breadcrumbs: [],
        navigation: [],
        auth: {
          isAuthenticated: false,
          sbi: null,
          crn: null,
          name: null,
          organisationName: null,
          relationshipId: null
        }
      })
      expect(contextResult.cookieBannerConfig).toBeDefined()
      expect(contextResult.environmentBanner).toEqual(getExpectedContext().environmentBanner)
      expect(contextResult.cookieBannerNoscriptConfig).toBeUndefined()
      expect(typeof contextResult.getAssetPath).toBe('function')
    })
  })
})
