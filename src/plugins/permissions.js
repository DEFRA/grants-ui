import { randomUUID } from 'node:crypto'
import { fetchBusinessPermissions } from '~/src/server/common/services/consolidated-view/consolidated-view.service.js'
import { can } from '~/src/server/common/helpers/permissions/can.js'
import { LogCodes } from '~/src/server/common/helpers/logging/log.js'
import { logHandledError } from '~/src/server/common/helpers/logging/handled-error.js'
import { statusCodes } from '~/src/server/common/constants/status-codes.js'
import { isSbiMissing } from '~/src/server/common/helpers/auth/is-sbi-missing.js'

const EXCLUDED_PATHS = ['/health', '/auth']

/**
 * @param {AnyRequest} request
 * @returns {boolean}
 */
function shouldSkip(request) {
  return EXCLUDED_PATHS.some((path) => request.path === path || request.path.startsWith(`${path}/`))
}

function getPermissionsCacheKey(request) {
  const { credentials: { crn, sbi } = {} } = request.auth ?? {}
  return `permissions:${crn}:${sbi}`
}

/** @param {AnyRequest} request */
function logMissingSbi(request) {
  const { sbi, crn, version, relationships, currentRelationshipId } = request.auth?.credentials ?? {}

  const currentRelationship = Array.isArray(relationships)
    ? relationships.find(
        (relationship) => typeof relationship === 'string' && relationship.split(':')[0] === currentRelationshipId
      )
    : undefined

  logHandledError('Signed-in organisation has no SBI', request, {
    fallbackCode: LogCodes.PERMISSIONS.MISSING_SBI,
    fallbackDetails: {
      // Safe to log as-is: only missing values reach here. Strings are quoted so the
      // string "undefined" (from `String(undefined)`) can be told apart from undefined.
      sbiValue: typeof sbi === 'string' ? JSON.stringify(sbi) : String(sbi),
      relationshipFieldCount: currentRelationship ? currentRelationship.split(':').length : 'not_found',
      sessionVersion: version ?? 'none',
      userId: crn,
      path: request.path
    }
  })
}

async function getBusinessPermissions(request) {
  const cacheKey = getPermissionsCacheKey(request)
  const cached = request.yar?.get(cacheKey)

  if (cached && !Array.isArray(cached)) {
    return cached
  }

  const businessPermissions = await fetchBusinessPermissions(request)

  request.yar?.set(cacheKey, businessPermissions)

  return businessPermissions
}

/**
 * @param {AnyRequest} request
 * @param {{ sessionId: string, crn: string, sbi: string }} context
 */
function getAnalyticsBusinessContext(request, { sessionId, crn, sbi }) {
  const previous = /** @type {{ sessionId: string, crn: string, sbi: string, token: string } | undefined} */ (
    request.yar?.get('analyticsBusinessContext')
  )
  const current =
    previous?.sessionId === sessionId && previous?.crn === crn && previous?.sbi === sbi
      ? previous
      : { sessionId, crn, sbi, token: randomUUID() }
  request.yar?.set('analyticsBusinessContext', current)
  return current
}

/**
 * @param {AnyRequest} request
 * @param {unknown} role
 */
function setUserRoleAnalytics(request, role) {
  const { sessionId, crn, sbi } = /** @type {{ sessionId?: string, crn?: string, sbi?: string }} */ (
    request.auth.credentials
  )
  if (typeof role === 'string' && role && sessionId && crn && sbi) {
    const current = getAnalyticsBusinessContext(request, { sessionId, crn, sbi })
    const app = /** @type {{ userRoleAnalytics?: { role: string, token: string } }} */ (request.app)
    app.userRoleAnalytics = { role, token: current.token }
  }
}

export default {
  plugin: {
    name: 'permissions',

    /**
     * @param {Server} server
     */
    register: async (server) => {
      server.decorate(
        'request',
        'can',
        /**
         * @this {PipelineRequest & { auth: { credentials: PermissionCredentials } }}
         * @param {PermissionAction} action
         * @param {PermissionResource} resource
         * @returns {boolean}
         */
        function (action, resource) {
          return can(
            /** @type {Array<{ id: string, level: PermissionLevel }>} */ (this.auth.credentials?.permissions ?? []),
            action,
            resource
          )
        }
      )

      server.ext(
        'onPostAuth',
        /**
         * @param {AnyRequest} request
         * @param {ResponseToolkit} h
         */
        async (request, h) => {
          if (!request.auth.isAuthenticated) {
            return h.continue
          }

          const isUnauthorisedLandingPage = request.path === '/auth/journey-unauthorised'
          if (shouldSkip(request) && !isUnauthorisedLandingPage) {
            return h.continue
          }

          if (isSbiMissing(request.auth.credentials?.sbi)) {
            logMissingSbi(request)
            const redirect = encodeURIComponent(request.url.pathname + request.url.search)
            return h
              .view('errors/403-missing-sbi', {
                accountBar: { showSignOut: true },
                switchOrganisationUrl: `/auth/organisation?redirect=${redirect}`
              })
              .code(statusCodes.forbidden)
              .takeover()
          }

          // This landing page must render even if DAL is unavailable. Reuse only
          // permissions already resolved for the active business before the redirect.
          const businessPermissions = isUnauthorisedLandingPage
            ? request.yar?.get(getPermissionsCacheKey(request))
            : await getBusinessPermissions(/** @type {AnyFormRequest} */ (request))
          if (!businessPermissions || Array.isArray(businessPermissions)) {
            return h.continue
          }
          const { role, permissionGroups } = businessPermissions

          const pipelineRequest = /** @type {PipelineRequest & { auth: { credentials: PermissionCredentials } }} */ (
            /** @type {unknown} */ (request)
          )
          pipelineRequest.auth.credentials.permissions = permissionGroups
          setUserRoleAnalytics(request, role)

          return h.continue
        }
      )
    }
  }
}

/**
 * @typedef {{ permissions?: Array<{ id: string, level: string, functions?: string[] }> }} PermissionCredentials
 */

/**
 * @import { Server, ResponseToolkit } from '@hapi/hapi'
 * @import { AnyRequest, AnyFormRequest } from '@defra/forms-engine-plugin/engine/types.js'
 * @import { PipelineRequest } from '~/src/server/common/request-pipeline/types.js'
 * @import { PermissionAction, PermissionLevel } from '~/src/server/common/helpers/permissions/permission-rules.js'
 * @import { PermissionResource } from '~/src/server/common/helpers/permissions/can.js'
 */
