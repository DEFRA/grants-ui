import { buildUserCredentials } from '~/src/plugins/auth.js'
import { getSafeRedirect } from '~/src/server/auth/get-safe-redirect.js'
import { validateState } from '~/src/server/auth/state.js'
import { verifyToken } from '~/src/server/auth/verify-token.js'
import { getSignOutRequest, toSignOutUrl } from './get-sign-out-url.js'
import { debug, log, LogCodes } from '~/src/server/common/helpers/logging/log.js'
import {
  logSuccessfulSignIn,
  logAuthFailure,
  logAuthDebugInfo,
  logTokenExchangeFailure
} from '~/src/server/auth/auth-logging.js'
import { releaseAllApplicationLocksForOwnerFromApi } from '../common/helpers/lock/application-lock.js'
import { ViewError } from '~/src/server/common/utils/errors/ViewError.js'
import { AuthError } from '~/src/server/common/utils/errors/AuthError.js'
import { YarKeys } from '~/src/server/common/constants/session-keys.js'
import { clearCachedPermissions } from '../common/helpers/permissions/clear-cached-permissions.js'
import { allowFormActionTo } from '~/src/plugins/content-security-policy.js'
import { getOidcConfig } from '~/src/server/auth/get-oidc-config.js'
import { clearAccountBarNames } from '../common/services/consolidated-view/account-bar-names.js'
import { statusCodes } from '~/src/server/common/constants/status-codes.js'
import { logHandledError } from '~/src/server/common/helpers/logging/handled-error.js'

const UNKNOWN_USER = 'unknown'

// OAuth 2.0 and OpenID Connect authorisation error codes; anything else is logged as unknown.
const OAUTH_ERROR_CODES = new Set([
  'invalid_request',
  'unauthorized_client',
  'unsupported_response_type',
  'invalid_scope',
  'server_error',
  'temporarily_unavailable',
  'interaction_required',
  'login_required',
  'account_selection_required',
  'consent_required',
  'invalid_request_uri',
  'invalid_request_object',
  'request_not_supported',
  'request_uri_not_supported',
  'registration_not_supported'
])
const CORRELATION_ID_PATTERN = /Correlation ID:\s*([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i
const USER_AGENT = 'user-agent'
const HTTP_FOUND = 302

/**
 * @param {RequestWithCookieAuth} request
 * @param {ResponseToolkit} h
 */
function handleAuthSignIn(request, h) {
  try {
    // If there's an auth error, log it specifically
    if (request.auth?.error) {
      log(
        LogCodes.AUTH.SIGN_IN_FAILURE,
        {
          userId: UNKNOWN_USER,
          errorMessage: `Authentication error at /auth/sign-in: ${request.auth.error.message}`,
          step: 'auth_sign_in_route_error',
          authState: {
            isAuthenticated: request.auth.isAuthenticated,
            strategy: request.auth.strategy,
            mode: request.auth.mode
          }
        },
        request
      )
    }

    log(
      LogCodes.AUTH.AUTH_DEBUG,
      {
        path: request.path,
        isAuthenticated: 'redirecting',
        strategy: 'auth_sign_in',
        mode: 'redirect_to_home',
        hasCredentials: false,
        hasToken: false,
        hasProfile: false,
        userAgent: request.headers?.[USER_AGENT] || UNKNOWN_USER,
        referer: request.headers?.referer || 'none',
        queryParams: request.query || {},
        authError: 'none',
        redirectTarget: '/home'
      },
      request
    )

    return h.redirect('/home')
  } catch (error) {
    debug(
      LogCodes.AUTH.SIGN_IN_FAILURE,
      {
        userId: UNKNOWN_USER,
        errorMessage: `Error during /auth/sign-in redirect: ${/** @type {Error} */ (error).message}`,
        step: 'auth_sign_in_redirect_error',
        errorStack: /** @type {Error} */ (error).stack,
        authState: {
          isAuthenticated: request.auth?.isAuthenticated,
          strategy: request.auth?.strategy,
          mode: request.auth?.mode
        }
      },
      request
    )

    return h.redirect('/home').code(HTTP_FOUND)
  }
}

/**
 * @param {any} server - Hapi `Server`. Typed loose because handlers below use a
 *                       project-local `RequestWithCookieAuth` which is narrower
 *                       than Hapi's `Request` (a real fix would augment Hapi's
 *                       Request interface via types/hapi-augmentations.d.ts).
 */
function setupBellOAuthErrorHandling(server) {
  // Add error handling specifically for Bell/OAuth errors
  server.ext('onPreResponse', (/** @type {AnyRequest} */ request, /** @type {ResponseToolkit} */ h) => {
    if (request.path.startsWith('/auth/') && /** @type {Boom} */ (request.response).isBoom) {
      const error = /** @type {Boom} */ (request.response)

      // Log detailed Bell/OAuth errors
      log(
        LogCodes.AUTH.SIGN_IN_FAILURE,
        {
          userId: UNKNOWN_USER,
          errorMessage: `Bell/OAuth error at ${request.path}: ${String(error.message)}`,
          step: 'bell_oauth_error',
          errorDetails: {
            statusCode: error.output?.statusCode,
            payload: error.output?.payload,
            headers: error.output?.headers,
            data: error.data,
            stack: error.stack
          }
        },
        request
      )

      // For token exchange failures, provide more user-friendly error
      if (error.message.includes('Failed obtaining') || error.message.includes('token')) {
        log(
          LogCodes.AUTH.SIGN_IN_FAILURE,
          {
            userId: UNKNOWN_USER,
            errorMessage: 'OAuth2 token exchange failed - possible configuration issue',
            step: 'oauth_token_exchange_failure',
            troubleshooting: {
              checkRedirectUrl: 'Verify DEFRA_ID_REDIRECT_URL matches registration',
              checkClientCredentials: 'Verify DEFRA_ID_CLIENT_ID and DEFRA_ID_CLIENT_SECRET',
              checkNetworkAccess: 'Ensure production can reach token endpoint',
              checkWellKnownUrl: 'Verify DEFRA_ID_WELL_KNOWN_URL is accessible'
            }
          },
          request
        )
      }
    }

    return h.continue
  })
}

/**
 * @param {any} server - Hapi `Server`. See note on `setupBellOAuthErrorHandling`.
 */
function setupAuthRoutes(server) {
  // Register defra-id related routes

  server.route({
    method: 'GET',
    path: '/auth/sign-in',
    options: {
      auth: { strategy: 'defra-id', mode: 'try' }
    },
    handler: handleAuthSignIn
  })

  server.route({
    method: ['GET'],
    path: '/auth/sign-in-oidc',
    options: {
      auth: { strategy: 'defra-id', mode: 'try' },
      ext: { onPreAuth: { method: handleProviderError } }
    },
    handler: handleOidcSignIn
  })

  server.route({
    method: 'GET',
    path: '/auth/sign-out',
    handler: handleSignOut
  })

  server.route({
    method: 'GET',
    path: '/auth/sign-out-oidc',
    handler: handleOidcSignOut
  })

  server.route({
    method: 'GET',
    path: '/auth/organisation',
    options: {
      auth: 'defra-id'
    },
    handler: handleOrganisationRedirect
  })

  server.route({
    method: 'GET',
    path: '/auth/journey-unauthorised',
    handler: handleJourneyUnauthorised
  })
}

/**
 * @satisfies {ServerRegisterPluginObject}
 */
export const auth = {
  plugin: {
    name: 'auth-router',
    register(server) {
      setupAuthRoutes(server)
      setupBellOAuthErrorHandling(server)
    }
  }
}

/**
 * @param {RequestWithCookieAuth} request
 * @param {ResponseToolkit} h
 */
function handleUnauthenticatedRequest(request, h) {
  const authErrorMessage = request.auth?.error?.message || 'Not authenticated'
  const hasCredentials = !!request.auth?.credentials

  logAuthFailure(request, authErrorMessage, hasCredentials)

  if (hasCredentials && authErrorMessage?.includes('access token')) {
    logTokenExchangeFailure(request, hasCredentials)
  }

  return renderUnauthorisedView(request, h)
}

/**
 * @param {RequestWithCookieAuth} request
 * @param {ResponseToolkit} h
 */
function renderUnauthorisedView(request, h) {
  log(
    LogCodes.AUTH.AUTH_DEBUG,
    {
      path: request.path,
      isAuthenticated: false,
      strategy: 'system',
      mode: 'view_render_attempt',
      hasCredentials: false,
      hasToken: false,
      hasProfile: false,
      userAgent: 'server',
      referer: 'none',
      queryParams: {},
      authError: 'Attempting to render unauthorised view',
      viewAttempt: 'errors/401.njk',
      serverWorkingDir: process.cwd(),
      timestamp: new Date().toISOString()
    },
    request
  )

  try {
    const result = h.view('errors/401').code(statusCodes.unauthorized)
    log(
      LogCodes.AUTH.AUTH_DEBUG,
      {
        path: request.path,
        isAuthenticated: false,
        strategy: 'system',
        mode: 'view_render_success',
        hasCredentials: false,
        hasToken: false,
        hasProfile: false,
        userAgent: 'server',
        referer: 'none',
        queryParams: {},
        authError: 'Successfully rendered unauthorised view',
        timestamp: new Date().toISOString()
      },
      request
    )
    return result
  } catch (error) {
    const viewError = new ViewError({
      message: `Failed to render unauthorised view`,
      status: 200,
      source: 'auth-handler',
      reason: 'view_render_failure',
      userId: UNKNOWN_USER,
      step: 'view_render_error',
      errorStack: /** @type {Error} */ (error).stack,
      viewError: 'errors/401.njk',
      serverWorkingDir: process.cwd()
    })
    viewError.from(/** @type {Error} */ (error))
    throw viewError
  }
}

/**
 * @param {RequestWithCookieAuth} request
 * @param {ResponseToolkit} h
 */
async function processAuthenticatedSignIn(request, h) {
  const { profile, token, refreshToken } = request.auth.credentials

  validateProfileData(profile)

  await verifyToken(token)

  await storeSessionData(request, profile, token, refreshToken)
  setCookieAuth(request, profile)

  if (request.auth.credentials.query?.switchOrganisation === 'true') {
    request.yar.clear(YarKeys.GRANT_APPLICATION_CONTEXT)
  }

  logSuccessfulSignIn(profile)

  return redirectAfterSignIn(request, h)
}

/**
 * @param {Profile | undefined} profile
 */
function validateProfileData(profile) {
  if (!profile?.sessionId) {
    const authError = new AuthError({
      message: 'Missing required profile data or sessionId',
      status: 500,
      source: 'validate-profile-data',
      reason: 'profile_validation_failure'
    })
    authError.logCode = LogCodes.AUTH.SIGN_IN_FAILURE
    throw authError
  }
}

/**
 * @param {RequestWithCookieAuth} request
 * @param {Profile} profile
 * @param {string} token
 * @param {string} refreshToken
 */
async function storeSessionData(request, profile, token, refreshToken) {
  const sessionData = buildUserCredentials(profile, {
    isAuthenticated: true,
    token,
    refreshToken
  })

  try {
    await request.server.app.cache.set(profile.sessionId, sessionData)
  } catch (cacheError) {
    const authError = new AuthError({
      message: 'Failed to store session data in cache',
      status: 500,
      source: 'auth-handler',
      reason: 'cache_set_failure'
    })
    authError.from(/** @type {Error} */ (cacheError))
    throw authError
  }
}

/**
 * @param {RequestWithCookieAuth} request
 * @param {Profile} profile
 */
function setCookieAuth(request, profile) {
  try {
    request.cookieAuth.set({ sessionId: profile.sessionId })
  } catch (cookieError) {
    const authError = new AuthError({
      message: 'Failed to set cookie auth',
      step: 'cookie_auth_set_error',
      source: 'auth-handler',
      reason: 'cookie_set_failure'
    })
    authError.from(/** @type {Error} */ (cookieError))
    throw authError
  }
}

/**
 *
 * @param {RequestWithCookieAuth} request
 * @param {ResponseToolkit} h
 * @throws {AuthError}
 * @returns {*}
 */
function redirectAfterSignIn(request, h) {
  try {
    const bellRedirect = request.auth.credentials?.query?.redirect

    // TEMPORARY: sign-ins started before this deployment stored the return URL in yar.
    // Remove this fallback (and the `yar.clear`) once a full deployment/session TTL window has passed.
    const legacyYarRedirect = request.yar.get('redirect')
    request.yar.clear('redirect')

    const redirect = bellRedirect ?? legacyYarRedirect ?? '/home'
    const safeRedirect = getSafeRedirect(redirect)
    return h.redirect(safeRedirect)
  } catch (redirectError) {
    const authError = new AuthError({
      message: 'Failed to redirect after sign in',
      status: 500,
      source: 'redirect-after-signin',
      reason: 'redirect_failure'
    })
    authError.logCode = LogCodes.AUTH.SIGN_IN_FAILURE
    authError.from(/** @type {Error} */ (redirectError))
    throw authError
  }
}

/**
 * Shows the sign-in error page when Defra ID returns an OAuth error.
 * Bell handles only `access_denied`. For any other error without a code, Bell
 * starts a new sign-in and sends the user straight back to Defra ID.
 * @param {AnyRequest} request
 * @param {ResponseToolkit} h
 */
function handleProviderError(request, h) {
  const { error, error_description: errorDescription } = request.query
  if (!error || error === 'access_denied') {
    return h.continue
  }

  // The callback is unauthenticated, so log only a known code and a well-formed correlation ID.
  const errorCode = typeof error === 'string' && OAUTH_ERROR_CODES.has(error) ? error : 'unknown'
  const correlationId =
    typeof errorDescription === 'string' ? CORRELATION_ID_PATTERN.exec(errorDescription)?.[1] : undefined
  logHandledError(`Defra ID returned ${errorCode}`, request, {
    fallbackCode: LogCodes.AUTH.SIGN_IN_FAILURE,
    fallbackDetails: { userId: UNKNOWN_USER, step: 'defra_id_callback_error', correlationId }
  })

  return h.view('sign-in-error').code(statusCodes.serviceUnavailable).takeover()
}

/**
 * @param {RequestWithCookieAuth} request
 * @param {ResponseToolkit} h
 */
async function handleOidcSignIn(request, h) {
  try {
    logAuthDebugInfo(request)

    if (!request.auth.isAuthenticated) {
      return handleUnauthenticatedRequest(request, h)
    }

    return await processAuthenticatedSignIn(request, h)
  } catch (error) {
    const authError = new AuthError({
      message: 'Unexpected error during OIDC sign in',
      status: 500,
      source: 'oidc-sign-in',
      reason: 'unexpected_error'
    })
    authError.logCode = LogCodes.AUTH.SIGN_IN_FAILURE
    authError.from(/** @type {Error} */ (error))
    throw authError
  }
}

/**
 * @param {RequestWithCookieAuth} request
 * @param {ResponseToolkit} h
 */
async function handleSignOut(request, h) {
  clearCachedPermissions(request)

  if (!request.auth.isAuthenticated) {
    log(
      LogCodes.AUTH.UNAUTHORIZED_ACCESS,
      {
        path: request.path,
        userId: UNKNOWN_USER
      },
      request
    )
    return h.redirect('/')
  }

  const ownerId = request.auth.credentials.contactId

  log(LogCodes.APPLICATION_LOCKS.RELEASE_ATTEMPTED, {
    ownerId
  })
  releaseAllApplicationLocksForOwnerFromApi({ ownerId })
    .then((result) => {
      if (!result.ok) {
        log(LogCodes.APPLICATION_LOCKS.RELEASE_FAILED, {
          ownerId,
          releasedCount: result.releasedCount
        })
      }
    })
    .catch((err) => {
      log(LogCodes.APPLICATION_LOCKS.RELEASE_FAILED, {
        ownerId,
        errorName: err.name,
        errorMessage: err.message
      })
    })

  log(
    LogCodes.AUTH.SIGN_OUT,
    {
      userId: request.auth.credentials.contactId,
      sessionId: request.auth.credentials.sessionId
    },
    request
  )

  // A page, not a 302: the token in the end-session request would push the
  // response headers past the CDP SSL sidecar's 4KB limit (nginx 502).
  // Defra ID recommends POST. The submission is redirected from the hub to B2C
  // and back, so this page may post to those two origins.
  const form = await getSignOutRequest(request, request.auth.credentials.token)
  const { authorization_endpoint: b2cEndpoint } = await getOidcConfig()
  allowFormActionTo(request, [new URL(form.endpoint).origin, new URL(b2cEndpoint).origin])
  return h.view('signing-out', { form, signOutUrl: toSignOutUrl(form) }).header('cache-control', 'no-store')
}

/**
 * @param {RequestWithCookieAuth} request
 * @param {ResponseToolkit} h
 */
async function handleOidcSignOut(request, h) {
  clearCachedPermissions(request)

  // Drop the grant application context first and unconditionally: the yar cookie
  // outlives the session cookie, so a later sign-in on the same browser must not
  // inherit a previous session's grantCode/clientRef and view another business'
  // agreement. Done before the cookie/cache teardown below so a failure there
  // cannot leave the stale context behind.
  request.yar?.clear(YarKeys.GRANT_APPLICATION_CONTEXT)

  if (request.auth.isAuthenticated) {
    validateState(request, request.query.state)

    log(LogCodes.AUTH.SIGN_OUT, {
      userId: request.auth.credentials.contactId,
      sessionId: request.auth.credentials.sessionId
    })

    if (request.auth.credentials?.sessionId) {
      // Clear the session cache
      await request.server.app.cache.drop(request.auth.credentials.sessionId)
      await clearAccountBarNames(request)
    }
    request.cookieAuth.clear()
  }
  return h.redirect('/')
}

/**
 * @param {RequestWithCookieAuth} request
 * @param {ResponseToolkit} h
 */
function handleOrganisationRedirect(request, h) {
  const redirect = request.yar.get('redirect') ?? '/home'
  request.yar.clear('redirect')
  // Switching organisation changes the acting business, so any stored grant
  // application context belongs to the previous SBI - drop it.
  request.yar.clear(YarKeys.GRANT_APPLICATION_CONTEXT)
  const safeRedirect = getSafeRedirect(redirect)
  return h.redirect(safeRedirect)
}

/**
 * @param {RequestWithCookieAuth} _request
 * @param {ResponseToolkit} h
 */
function handleJourneyUnauthorised(_request, h) {
  return h.view('errors/401')
}

/**
 * @import { Boom } from '@hapi/boom'
 * @import { AnyRequest } from '@defra/forms-engine-plugin/engine/types.js'
 */

/**
 * @typedef {import('@hapi/hapi').ServerRegisterPluginObject<void>} ServerRegisterPluginObject
 * @typedef {import('@hapi/hapi').ResponseToolkit} ResponseToolkit
 * @typedef {import('@hapi/hapi').Server} Server
 * @typedef {{ set: (value: any) => void, clear: () => void }} CookieAuth
 * @typedef {{ get: (id: string) => Promise<any>, set: (id: string, value: any) => Promise<void>, drop: (id: string) => Promise<void> }} SessionCache
 * @typedef {import('@hapi/hapi').Request & { server: Server & { app: { cache: SessionCache } }, cookieAuth: CookieAuth, yar: any, auth: { credentials: any, isAuthenticated: boolean, error?: any, strategy: string, mode: string } }} RequestWithCookieAuth
 * @typedef {{
 *   sessionId: string,
 *   crn: string,
 *   organisationId: string,
 *   contactId: string,
 *   firstName: string,
 *   lastName: string,
 *   currentRelationshipId?: string,
 *   [key: string]: any
 * }} Profile
 */
