import { applicationsSelectorPath } from '~/src/server/common/constants/applications-path.js'

/**
 * @param {Partial<ExtendedRequest> | null | undefined} request
 * @param {FormMetadata} [metadata]
 */
export function buildNavigation(request, metadata = request?.app?.model?.def?.metadata) {
  const slug = request?.params?.slug
  const allowMultipleApplications =
    request?.app?.stageGrantAllowsMultipleApplications ?? metadata?.allowMultipleApplications
  if (!slug || allowMultipleApplications !== true) {
    return []
  }

  const href = applicationsSelectorPath(slug)
  return [
    {
      text: 'Manage your applications',
      href,
      current: request.path === href
    }
  ]
}

/**
 * @import { ExtendedRequest, FormMetadata } from './context.js'
 */
