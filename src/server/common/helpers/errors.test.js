import { vi } from 'vitest'
import { statusCodes } from '~/src/server/common/constants/status-codes.js'
import { catchAll, createBoomError, readUpstreamStatus } from '~/src/server/common/helpers/errors.js'
import Wreck from '@hapi/wreck'
import { log } from '~/src/server/common/helpers/logging/log.js'
import { createServer } from '~/src/server/index.js'
import { BaseError } from '~/src/server/common/utils/errors/BaseError.js'

vi.hoisted(() => {
  process.env.DEFRA_ID_CLIENT_ID = 'test-client-id'
})

vi.unmock('~/src/server/index.js')

vi.mock('hapi-pino', async () => {
  const { mockHapiPino } = await import('~/src/__mocks__')
  const hapiPino = mockHapiPino()
  return {
    default: hapiPino,
    ...hapiPino
  }
})

vi.mock('@defra/forms-engine-plugin', async (importActual) => ({
  ...(await importActual()),
  default: {
    plugin: {
      name: 'forms-engine-plugin',
      register: vi.fn()
    }
  }
}))

vi.mock('@defra/forms-engine-plugin/controllers/QuestionPageController.js', () => ({
  QuestionPageController: class {
    constructor(model, pageDef) {
      this.model = model
      this.pageDef = pageDef
    }
  }
}))

vi.mock('@defra/forms-engine-plugin/controllers/TerminalPageController.js', () => ({
  TerminalPageController: class {
    constructor(model, pageDef) {
      this.model = model
      this.pageDef = pageDef
      this.path = pageDef?.path
    }
  }
}))

vi.mock('~/src/server/common/forms/services/forms-redis.js', () => ({
  getFormsRedisClient: vi.fn(() => ({ status: 'ready' })),
  setFormMeta: vi.fn(async () => {}),
  setSlugReverse: vi.fn(async () => {}),
  setAllSlugs: vi.fn(async () => {}),
  getFormMeta: vi.fn(async () => null),
  getSlugByFormId: vi.fn(async () => null),
  getAllSlugs: vi.fn(async () => []),
  getAllFormMetas: vi.fn(async () => [])
}))

describe('#errors', () => {
  /** @type {Server} */
  let server

  beforeAll(async () => {
    // Mock the well-known OIDC config before server starts
    Wreck.get.mockResolvedValue({
      payload: {
        authorization_endpoint: 'https://mock-auth/authorize',
        token_endpoint: 'https://mock-auth/token'
      }
    })
    server = await createServer()
    await server.initialize()
  })

  afterAll(async () => {
    await server.stop({ timeout: 0 })
  })

  test('Should provide expected Not Found page', async () => {
    const { result, statusCode } = await server.inject({
      method: 'GET',
      url: '/non-existent-path'
    })

    expect(result).toEqual(expect.stringMatching(/<title>\s*Page not found\s*<\/title>/))
    expect(result).toEqual(expect.stringContaining('Page not found'))
    expect(statusCode).toBe(statusCodes.notFound)
  })
})

describe('#catchAll', () => {
  const mockErrorLogger = vi.fn()
  const mockStack = 'Mock error stack'
  const errorPage = 'errors/500'
  const mockToolkitView = vi.fn()
  const mockToolkitCode = vi.fn()
  const mockToolkit = {
    view: mockToolkitView.mockReturnThis(),
    code: mockToolkitCode.mockReturnThis(),
    request: { app: { model: null } }
  }
  const SERVER_ERROR_STATUS = statusCodes.internalServerError
  const HTTP_METHOD = 'GET'

  const expectLogCall = () =>
    expect.objectContaining({
      level: expect.anything(),
      messageFunc: expect.any(Function)
    })

  const mockRequest = (/** @type {number} */ statusCode) => ({
    response: {
      isBoom: true,
      stack: mockStack,
      message: 'Mock error message',
      output: {
        statusCode
      }
    },
    logger: { error: mockErrorLogger },
    path: '/test-path',
    method: HTTP_METHOD
  })

  beforeEach(() => {
    mockErrorLogger.mockClear()
    mockToolkitView.mockClear()
    mockToolkitCode.mockClear()
    log.mockClear()
  })

  const testCases = [
    {
      name: 'Bad Request',
      statusCode: statusCodes.badRequest,
      expectedView: 'errors/400'
    },
    {
      name: 'Unauthorized',
      statusCode: statusCodes.unauthorized,
      expectedView: 'errors/401'
    },
    {
      name: 'Forbidden',
      statusCode: statusCodes.forbidden,
      expectedView: 'errors/403'
    },
    {
      name: 'Not found',
      statusCode: statusCodes.notFound,
      expectedView: 'errors/404'
    },
    {
      name: 'Locked',
      statusCode: statusCodes.locked,
      expectedView: 'errors/423'
    },
    {
      name: 'Too Many Requests',
      statusCode: statusCodes.tooManyRequests,
      expectedView: 'errors/429'
    },
    {
      name: `I'm a teapot`,
      statusCode: statusCodes.imATeapot,
      expectedView: 'errors/500'
    },
    {
      name: `serviceUnavailable`,
      statusCode: statusCodes.serviceUnavailable,
      expectedView: 'errors/503'
    }
  ]

  test.each(testCases)('Should provide expected "%name" page', ({ name, statusCode, expectedView }) => {
    catchAll(mockRequest(statusCode), mockToolkit)
    expect(mockErrorLogger).not.toHaveBeenCalledWith(mockStack)
    expect(mockToolkitView).toHaveBeenCalledWith(expectedView, { supportEmail: null })
    expect(mockToolkitCode).toHaveBeenCalledWith(statusCode)
  })

  test('Should include upstreamStatus in the SERVER_ERROR log payload when the response carries an upstream 5xx', () => {
    const request = mockRequest(statusCodes.internalServerError)
    request.response.code = statusCodes.badGateway
    request.response.status = statusCodes.badGateway

    catchAll(request, mockToolkit)

    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({ level: 'error' }),
      expect.objectContaining({
        upstreamStatus: statusCodes.badGateway,
        statusCode: statusCodes.internalServerError
      }),
      request
    )
    // Response status is unchanged — 500 stays 500 user-facing.
    expect(mockToolkitView).toHaveBeenCalledWith('errors/500', { supportEmail: null })
    expect(mockToolkitCode).toHaveBeenCalledWith(statusCodes.internalServerError)
  })

  test('readUpstreamStatus reads code first, then status, any numeric value, else undefined', () => {
    expect(readUpstreamStatus({ code: 404 })).toBe(404)
    expect(readUpstreamStatus({ status: 429 })).toBe(429)
    expect(readUpstreamStatus({ code: 500, status: 502 })).toBe(500)
    expect(readUpstreamStatus({ message: 'boom' })).toBeUndefined()
    expect(readUpstreamStatus(null)).toBeUndefined()
    expect(readUpstreamStatus(undefined)).toBeUndefined()
  })

  test('Should provide expected "Something went wrong" page and log error for internalServerError', () => {
    catchAll(mockRequest(statusCodes.internalServerError), mockToolkit)

    // Should use structured logging instead of old logger
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({
        level: 'error',
        messageFunc: expect.any(Function)
      }),
      expect.objectContaining({
        errorMessage: expect.any(String),
        statusCode: statusCodes.internalServerError,
        path: expect.any(String),
        method: expect.any(String),
        stack: mockStack
      }),
      expect.objectContaining({
        logger: expect.any(Object),
        method: expect.any(String),
        path: expect.any(String),
        response: expect.objectContaining({
          isBoom: true,
          message: expect.any(String),
          output: expect.objectContaining({
            statusCode: statusCodes.internalServerError
          }),
          stack: expect.any(String)
        })
      })
    )
    expect(mockErrorLogger).not.toHaveBeenCalled()
    expect(mockToolkitView).toHaveBeenCalledWith(errorPage, { supportEmail: null })
    expect(mockToolkitCode).toHaveBeenCalledWith(statusCodes.internalServerError)
  })

  test('Should provide expected "Something went wrong" page and log system error for internalServerError', () => {
    const statusCode = statusCodes.internalServerError
    const request = mockRequest(statusCode)
    request.response.alreadyLogged = false

    request.path = '/not-auth-or-bell'

    catchAll(request, mockToolkit)

    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({
        level: expect.anything(),
        messageFunc: expect.any(Function)
      }),
      expect.objectContaining({
        errorMessage: 'Mock error message',
        statusCode,
        path: '/not-auth-or-bell',
        method: 'GET',
        stack: mockStack
      }),
      request
    )
    expect(mockToolkitView).toHaveBeenCalledWith(errorPage, { supportEmail: null })
    expect(mockToolkitCode).toHaveBeenCalledWith(statusCode)
  })

  test('Should log Bell error when isBellError is true', () => {
    const statusCode = statusCodes.internalServerError
    const request = mockRequest(statusCode)
    request.response.alreadyLogged = false
    request.path = '/not-auth-bell'
    request.response.message = 'bell authentication failed'

    catchAll(request, mockToolkit)

    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({
        level: expect.anything(),
        messageFunc: expect.any(Function)
      }),
      expect.objectContaining({
        errorMessage: 'bell authentication failed',
        step: 'bell_oauth_error'
      }),
      request
    )
    expect(mockToolkitView).toHaveBeenCalledWith(errorPage, { supportEmail: null })
    expect(mockToolkitCode).toHaveBeenCalledWith(statusCode)
  })

  test('Should skip repeated logging if alreadyLogged=true', () => {
    const statusCode = statusCodes.internalServerError
    const request = mockRequest(statusCode)
    request.response.alreadyLogged = true
    request.path = '/any-path'
    request.response.message = 'alreadyLogged'

    catchAll(request, mockToolkit)

    const callArgs = log.mock.calls.map((call) => call[1]?.step)
    expect(callArgs).not.toContain('auth_flow_error')
    expect(callArgs).not.toContain('bell_oauth_error')
    expect(mockToolkitView).toHaveBeenCalledWith(errorPage, { supportEmail: null })
    expect(mockToolkitCode).toHaveBeenCalledWith(statusCode)
  })

  test('Should not log auth_flow_error when /auth error alreadyLogged=true', () => {
    const request = {
      response: {
        isBoom: true,
        alreadyLogged: true,
        message: 'x',
        output: { statusCode: statusCodes.internalServerError }
      },
      path: '/auth/x',
      method: 'GET'
    }
    const toolkit = {
      view: vi.fn().mockReturnThis(),
      code: vi.fn().mockReturnThis(),
      request: { app: { model: null } }
    }

    catchAll(request, toolkit)

    const steps = log.mock.calls.map((c) => c[1]?.step)
    expect(steps).not.toContain('auth_flow_error')
  })

  test('Should write debug log for server errors', () => {
    const request = {
      response: { isBoom: true, message: 'boom', output: { statusCode: statusCodes.internalServerError } },
      path: '/x',
      method: 'GET',
      headers: {}
    }
    const toolkit = {
      view: vi.fn().mockReturnThis(),
      code: vi.fn().mockReturnThis(),
      request: { app: { model: null } }
    }

    catchAll(request, toolkit)

    expect(log).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({
        mode: 'error_processing',
        errorDetails: expect.objectContaining({ statusCode: statusCodes.internalServerError })
      }),
      request
    )
  })

  test('Should log auth error when path starts with /auth', () => {
    const statusCode = statusCodes.internalServerError
    const request = mockRequest(statusCode)
    request.response.alreadyLogged = false
    request.path = '/auth/login'
    request.response.message = 'Authentication failed'
    request.auth = {
      credentials: { contactId: 'user123' },
      isAuthenticated: false,
      strategy: 'session',
      mode: 'required'
    }
    request.headers = {
      'user-agent': 'Test Browser',
      referer: 'https://example.com'
    }
    request.query = { redirect: '/dashboard' }

    catchAll(request, mockToolkit)

    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({
        level: expect.anything(),
        messageFunc: expect.any(Function)
      }),
      expect.objectContaining({
        userId: 'user123',
        errorMessage: 'Authentication failed',
        step: 'auth_flow_error',
        authContext: expect.objectContaining({
          path: '/auth/login',
          isAuthenticated: false,
          strategy: 'session',
          mode: 'required',
          hasCredentials: true,
          hasToken: false,
          hasProfile: false,
          userAgent: 'Test Browser',
          referer: 'https://example.com',
          queryParams: { redirect: '/dashboard' },
          isBellError: false,
          statusCode
        })
      }),
      request
    )
  })

  test('Should log auth error with default user and message when credentials missing', () => {
    const request = mockRequest(SERVER_ERROR_STATUS)
    request.response.alreadyLogged = false
    request.path = '/auth/callback'
    request.response.message = undefined
    request.auth = undefined
    request.headers = {}
    request.query = {}

    catchAll(request, mockToolkit)

    expect(log).toHaveBeenCalledWith(
      expectLogCall(),
      expect.objectContaining({
        userId: 'unknown',
        errorMessage: 'Authentication error',
        step: 'auth_flow_error'
      }),
      request
    )
  })

  test('Should log Bell error with default user when credentials missing', () => {
    const request = mockRequest(SERVER_ERROR_STATUS)
    request.response.alreadyLogged = false
    request.path = '/oauth-callback'
    request.response.message = 'OAuth configuration error'
    request.auth = undefined
    request.headers = {}

    catchAll(request, mockToolkit)

    expect(log).toHaveBeenCalledWith(
      expectLogCall(),
      expect.objectContaining({
        userId: 'unknown',
        errorMessage: 'OAuth configuration error',
        step: 'bell_oauth_error'
      }),
      request
    )
  })

  test('Should log Bell error with default message when response message missing', () => {
    const request = mockRequest(SERVER_ERROR_STATUS)
    request.response.alreadyLogged = false
    request.path = '/oauth-callback'
    request.response.message = 'bell'
    request.response.name = 'BellError'
    request.auth = { credentials: { contactId: 'user456' } }
    request.headers = {}

    catchAll(request, mockToolkit)

    expect(log).toHaveBeenCalledWith(
      expectLogCall(),
      expect.objectContaining({
        userId: 'user456',
        errorMessage: 'bell',
        step: 'bell_oauth_error'
      }),
      request
    )
  })

  test('Should log Bell error with fallback message when response message is undefined', () => {
    const request = mockRequest(SERVER_ERROR_STATUS)
    request.response.alreadyLogged = false
    request.path = '/somewhere'
    request.response.message = 'Bell'
    request.auth = undefined
    request.headers = {}

    catchAll(request, mockToolkit)

    expect(log).toHaveBeenCalledWith(
      expectLogCall(),
      expect.objectContaining({
        userId: 'unknown',
        errorMessage: 'Bell',
        step: 'bell_oauth_error'
      }),
      request
    )
  })

  test('Should include errorOutput in authContext when available', () => {
    const request = mockRequest(SERVER_ERROR_STATUS)
    request.response.alreadyLogged = false
    request.path = '/auth/sign-in'
    request.response.message = 'Auth failure'
    request.response.output.payload = { message: 'Detailed error payload message' }
    request.auth = { credentials: { contactId: 'user789' } }
    request.headers = {}

    catchAll(request, mockToolkit)

    expect(log).toHaveBeenCalledWith(
      expectLogCall(),
      expect.objectContaining({
        authContext: expect.objectContaining({
          errorOutput: 'Detailed error payload message'
        })
      }),
      request
    )
  })

  test('Should log system error with default message when response message missing', () => {
    const request = mockRequest(SERVER_ERROR_STATUS)
    request.response.alreadyLogged = false
    request.response.message = undefined
    request.path = '/some-system-path'

    catchAll(request, mockToolkit)

    expect(log).toHaveBeenCalledWith(
      expectLogCall(),
      expect.objectContaining({
        errorMessage: 'Internal server error',
        statusCode: SERVER_ERROR_STATUS,
        path: '/some-system-path',
        method: HTTP_METHOD
      }),
      request
    )
  })

  test('Should include responseOutput in debug log when available', () => {
    const request = mockRequest(SERVER_ERROR_STATUS)
    request.response.alreadyLogged = false
    request.response.output.payload = { message: 'Debug payload message' }
    request.path = '/debug-path'

    catchAll(request, mockToolkit)

    expect(log).toHaveBeenCalledWith(
      expectLogCall(),
      expect.objectContaining({
        errorDetails: expect.objectContaining({
          responseOutput: 'Debug payload message'
        })
      }),
      request
    )
  })

  test('Should default to 200 if no statusCode on non-Boom response', () => {
    const responseObj = { payload: 'OK' }
    const mockResponse = vi.fn().mockReturnThis()
    const mockCode = vi.fn().mockReturnThis()

    catchAll({ response: responseObj }, { response: mockResponse, code: mockCode })

    expect(mockResponse).toHaveBeenCalledWith(responseObj)
    expect(mockCode).toHaveBeenCalledWith(200)
  })
})

describe('#catchAll 404 Logging', () => {
  const mockToolkit = {
    view: vi.fn().mockReturnThis(),
    code: vi.fn().mockReturnThis(),
    request: { app: { model: null } }
  }
  const NOT_FOUND_STATUS = statusCodes.notFound
  const HTTP_METHOD = 'GET'

  const expectInfoLogCall = () =>
    expect.objectContaining({
      level: 'info',
      messageFunc: expect.any(Function)
    })

  const create404Request = (
    message,
    path,
    userId = 'user123',
    sbi = '105001234',
    userAgent = 'Chrome',
    referer = 'none'
  ) => ({
    response: {
      isBoom: true,
      message,
      output: { statusCode: NOT_FOUND_STATUS }
    },
    path,
    method: HTTP_METHOD,
    auth: userId ? { credentials: { contactId: userId, sbi } } : undefined,
    headers: { referer, 'user-agent': userAgent }
  })

  beforeEach(() => {
    log.mockClear()
  })

  test('Should log form not found with context', () => {
    const request = create404Request(
      "Form 'example-grant-with-auth' not found",
      '/example-grant-with-auth/start',
      'user123',
      '105001234',
      'Mozilla/5.0',
      'https://gov.uk'
    )

    catchAll(request, mockToolkit)

    expect(log).toHaveBeenCalledWith(
      expectInfoLogCall(),
      expect.objectContaining({
        slug: 'example-grant-with-auth',
        userId: 'user123',
        sbi: '105001234',
        reason: 'not_found',
        referer: 'https://gov.uk',
        userAgent: 'Mozilla/5.0',
        environment: expect.any(String)
      }),
      request
    )
  })

  test('Should log form disabled in production', () => {
    const request = create404Request(
      "Form 'test-grant' is not available in production",
      '/test-grant/eligibility',
      'user456',
      '105009999'
    )

    catchAll(request, mockToolkit)

    expect(log).toHaveBeenCalledWith(
      expectInfoLogCall(),
      expect.objectContaining({
        slug: 'test-grant',
        userId: 'user456',
        sbi: '105009999',
        reason: 'disabled_in_production',
        environment: expect.any(String)
      }),
      request
    )
  })

  test('Should log generic page not found for anonymous user', () => {
    const request = create404Request('Not Found', '/unknown-path', null, null, 'curl/7.68.0')

    catchAll(request, mockToolkit)

    expect(log).toHaveBeenCalledWith(
      expectInfoLogCall(),
      expect.objectContaining({
        path: '/unknown-path',
        userId: 'anonymous',
        sbi: 'unknown',
        referer: 'none',
        userAgent: 'curl/7.68.0'
      }),
      request
    )
  })

  test('Should not log 404s at error or warn level (info-level context log only)', () => {
    const request = create404Request('Not Found', '/wp-content/plugins/some-plugin/x.js', null, null, 'scanner')

    catchAll(request, mockToolkit)

    expect(log).not.toHaveBeenCalledWith(
      expect.objectContaining({ level: 'error' }),
      expect.anything(),
      expect.anything()
    )
    expect(log).not.toHaveBeenCalledWith(
      expect.objectContaining({ level: 'warn' }),
      expect.anything(),
      expect.anything()
    )
  })

  test('Should log client errors (e.g. 400) at warn level via SYSTEM.CLIENT_ERROR, not error', () => {
    const request = {
      response: { isBoom: true, message: 'Bad', output: { statusCode: statusCodes.badRequest } },
      path: '/x',
      method: 'GET'
    }

    const toolkit = {
      view: vi.fn().mockReturnThis(),
      code: vi.fn().mockReturnThis(),
      request: { app: { model: null } }
    }
    catchAll(request, toolkit)

    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({ level: 'warn' }),
      expect.objectContaining({ statusCode: statusCodes.badRequest, path: '/x' }),
      request
    )
    expect(log).not.toHaveBeenCalledWith(
      expect.objectContaining({ level: 'error' }),
      expect.anything(),
      expect.anything()
    )
  })

  test('Should log BaseError instances', () => {
    class TestError extends BaseError {}
    const request = {
      response: new TestError({
        message: 'Test error',
        statusCode: 400,
        source: 'test',
        reason: 'testing'
      }),
      path: '/x',
      method: 'GET'
    }

    const toolkit = {
      view: vi.fn().mockReturnThis(),
      code: vi.fn().mockReturnThis(),
      request: { app: { model: null } }
    }
    catchAll(request, toolkit)

    expect(log).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({ statusCode: statusCodes.badRequest, reason: 'testing' }),
      request
    )
  })
})

describe('#catchAll Redirect Handling', () => {
  const mockToolkitRedirect = vi.fn()
  const mockToolkit = {
    redirect: mockToolkitRedirect,
    view: vi.fn().mockReturnThis(),
    code: vi.fn().mockReturnThis(),
    request: { app: { model: null } }
  }

  const createRedirectRequest = (statusCode, location) => ({
    response: {
      isBoom: true,
      output: {
        statusCode,
        headers: location ? { location } : {}
      }
    }
  })

  beforeEach(() => {
    mockToolkitRedirect.mockClear()
  })

  test('returns non-Boom response with its statusCode', () => {
    const responseObj = { payload: 'OK', statusCode: 201 }
    const mockResponse = vi.fn().mockReturnThis()
    const mockCode = vi.fn().mockReturnThis()

    catchAll({ response: responseObj }, { response: mockResponse, code: mockCode })

    expect(mockResponse).toHaveBeenCalledWith(responseObj)
    expect(mockCode).toHaveBeenCalledWith(201)
  })

  test('should handle redirects when status code is 302 and location header is present', () => {
    const redirectUrl = '/somewhere-else'
    const mockRequest = createRedirectRequest(statusCodes.redirect, redirectUrl)
    catchAll(mockRequest, mockToolkit)
    expect(mockToolkitRedirect).toHaveBeenCalledWith(redirectUrl)
  })

  test('should not handle redirect if location header is missing', () => {
    const mockRequest = createRedirectRequest(statusCodes.redirect)
    catchAll(mockRequest, mockToolkit)
    expect(mockToolkitRedirect).not.toHaveBeenCalled()
  })

  test('should not handle redirect if status code is not 302', () => {
    const mockRequest = createRedirectRequest(statusCodes.notFound, '/not-a-redirect')
    catchAll(mockRequest, mockToolkit)
    expect(mockToolkitRedirect).not.toHaveBeenCalled()
  })
})

describe('#createBoomError', () => {
  test('Should return badRequest (400) for status code 400', () => {
    const error = createBoomError(400, 'Bad request message')

    expect(error.isBoom).toBe(true)
    expect(error.output.statusCode).toBe(400)
    expect(error.message).toBe('Bad request message')
    expect(error.output.payload.error).toBe('Bad Request')
  })

  test('Should return unauthorized (401) for status code 401', () => {
    const error = createBoomError(401, 'Unauthorized message')

    expect(error.isBoom).toBe(true)
    expect(error.output.statusCode).toBe(401)
    expect(error.message).toBe('Unauthorized message')
    expect(error.output.payload.error).toBe('Unauthorized')
  })

  test('Should return forbidden (403) for status code 403', () => {
    const error = createBoomError(403, 'Forbidden message')

    expect(error.isBoom).toBe(true)
    expect(error.output.statusCode).toBe(403)
    expect(error.message).toBe('Forbidden message')
    expect(error.output.payload.error).toBe('Forbidden')
  })

  test('Should return notFound (404) for status code 404', () => {
    const error = createBoomError(404, 'Not found message')

    expect(error.isBoom).toBe(true)
    expect(error.output.statusCode).toBe(404)
    expect(error.message).toBe('Not found message')
    expect(error.output.payload.error).toBe('Not Found')
  })

  test('Should return conflict (409) for status code 409', () => {
    const error = createBoomError(409, 'Conflict message')

    expect(error.isBoom).toBe(true)
    expect(error.output.statusCode).toBe(409)
    expect(error.message).toBe('Conflict message')
    expect(error.output.payload.error).toBe('Conflict')
  })

  test('Should return badData (422) for status code 422', () => {
    const error = createBoomError(422, 'Bad data message')

    expect(error.isBoom).toBe(true)
    expect(error.output.statusCode).toBe(422)
    expect(error.message).toBe('Bad data message')
    expect(error.output.payload.error).toBe('Unprocessable Entity')
  })

  test('Should return locked (423) for status code 423', () => {
    const error = createBoomError(423, 'Locked message')

    expect(error.isBoom).toBe(true)
    expect(error.output.statusCode).toBe(423)
    expect(error.message).toBe('Locked message')
    expect(error.output.payload.error).toBe('Locked')
  })

  test('Should return tooManyRequests (429) for status code 429', () => {
    const error = createBoomError(429, 'Too many requests message')

    expect(error.isBoom).toBe(true)
    expect(error.output.statusCode).toBe(429)
    expect(error.message).toBe('Too many requests message')
    expect(error.output.payload.error).toBe('Too Many Requests')
  })

  test('Should return internal (500) for unmatched status codes', () => {
    const error = createBoomError(502, 'Bad gateway message')

    expect(error.isBoom).toBe(true)
    expect(error.output.statusCode).toBe(500)
    expect(error.message).toBe('Bad gateway message')
    expect(error.output.payload.error).toBe('Internal Server Error')
  })

  test('Should return internal (500) for status code 500', () => {
    const error = createBoomError(500, 'Internal server error message')

    expect(error.isBoom).toBe(true)
    expect(error.output.statusCode).toBe(500)
    expect(error.message).toBe('Internal server error message')
    expect(error.output.payload.error).toBe('Internal Server Error')
  })

  test('Should return internal (500) for unknown status codes', () => {
    const error = createBoomError(999, 'Unknown error message')

    expect(error.isBoom).toBe(true)
    expect(error.output.statusCode).toBe(500)
    expect(error.message).toBe('Unknown error message')
  })

  test('Should handle empty message string', () => {
    const error = createBoomError(400, '')

    expect(error.isBoom).toBe(true)
    expect(error.output.statusCode).toBe(400)
    expect(error.message).toBe('Bad Request')
  })

  test('Should handle undefined message', () => {
    const error = createBoomError(404, undefined)

    expect(error.isBoom).toBe(true)
    expect(error.output.statusCode).toBe(404)
  })

  test('Should not have isServer property set to true for client errors', () => {
    const error = createBoomError(400, 'Client error')

    expect(error.isServer).toBe(false)
  })

  test('Should have isServer property set to true for server errors', () => {
    const error = createBoomError(500, 'Server error')

    expect(error.isServer).toBe(true)
  })
})

/**
 * @import { Server } from '@hapi/hapi'
 */
