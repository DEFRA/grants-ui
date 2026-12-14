/**
 * @param {PipelineRequest} request
 * @returns {PermissionConfig | undefined}
 */
export function getPermissionConfig(request) {
  return /** @type {PermissionConfig | undefined} */ (request.app.model?.def?.metadata?.permissions)
}

/**
 * Finds the page access rule whose `paths` include the given page path.
 *
 * A single form definition can mix journeys (e.g. the application journey and
 * the claims journey) whose pages are governed by different resources, so the
 * matched rule is the anchor for resolving both the required permission and the
 * resource for a page.
 *
 * @param {PermissionConfig | undefined} permissionConfig
 * @param {string | undefined} pagePath - The page path as the forms engine routes it (`request.params.path`)
 * @returns {PageAccessRule | undefined}
 */
function findPageAccessRule(permissionConfig, pagePath) {
  return pagePath === undefined
    ? undefined
    : permissionConfig?.pageAccess?.rules?.find((/** @type {PageAccessRule} */ rule) => rule.paths.includes(pagePath))
}

/**
 * The permission a page requires: its matched rule's, else `pageAccess.default`.
 *
 * @param {PermissionConfig | undefined} permissionConfig
 * @param {string | undefined} pagePath
 * @returns {string | undefined}
 */
export function requiredPermissionFor(permissionConfig, pagePath) {
  return findPageAccessRule(permissionConfig, pagePath)?.permission ?? permissionConfig?.pageAccess?.default
}

/**
 * The resource enforced for a page: its matched rule's (so claims journey pages can enforce `csAgreements` while
 * the rest of the grant enforces `csApplications`), else the top-level `resource`, the grant-wide default.
 *
 * @param {PermissionConfig | undefined} permissionConfig
 * @param {string | undefined} pagePath
 * @param {string | undefined} slug - The grant, for the error message
 * @returns {string}
 */
export function permissionResourceFor(permissionConfig, pagePath, slug) {
  if (!permissionConfig) {
    throw new Error('Permission config missing')
  }

  const resource = findPageAccessRule(permissionConfig, pagePath)?.resource ?? permissionConfig.resource

  if (!resource) {
    throw new Error(`Permission enforcement enabled but no resource configured for grant ${slug}`)
  }

  return resource
}

/**
 * @param {PipelineRequest} request
 * @returns {string | undefined}
 */
export function getRequiredPermission(request) {
  return requiredPermissionFor(getPermissionConfig(request), request.params?.path)
}

/**
 * Resolves the resource enforced for the current page.
 *
 * @param {PipelineRequest} request
 * @returns {string}
 */
export function getPermissionResource(request) {
  return permissionResourceFor(getPermissionConfig(request), request.params?.path, request.params?.slug)
}

/**
 * @typedef {object} PageAccessRule
 * @property {string[]} paths
 * @property {string} [permission] Required permission for the matched paths;
 *   falls back to `pageAccess.default` when omitted.
 * @property {string} [resource] Resource enforced for the matched paths (e.g.
 *   `csAgreements` for claims journey pages); falls back to the top-level
 *   `resource` when omitted.
 */

/**
 * @typedef {object} PageAccess
 * @property {PageAccessRule[]} [rules]
 * @property {string} [default]
 */

/**
 * @typedef {object} PermissionConfig
 * @property {PageAccess} [pageAccess]
 * @property {string} [resource]
 * @property {boolean} [enforce] - `false` turns page permission enforcement off
 */

/**
 * @import { PipelineRequest } from '~/src/server/common/request-pipeline/types.js'
 */
