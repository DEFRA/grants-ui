import { statusCodes } from '../../common/constants/status-codes.js'

/**
 * Generate error response for invalid form slug
 * @param {string} slug - Invalid slug
 * @param {object} h - Hapi response toolkit
 * @param {object} [options] - Optional configuration
 * @param {string} [options.backLink='/dev'] - Back navigation link
 * @param {string} [options.title='Invalid Form Slug'] - Page title
 * @param {string} [options.errorMessage='Local Mode Error'] - Error message prefix
 * @returns {Promise<object>} Hapi response
 */
export async function generateFormNotFoundResponse(slug, h, options = {}) {
  const { backLink = '/dev', title = 'Invalid Form Slug', errorMessage = 'Local Mode Error' } = options

  return h
    .view('dev-tools/error', {
      pageTitle: title,
      errorHeading: `⚠️ ${errorMessage}`,
      errorDetail: `Form slug "${slug}" not found in grants-ui-backend.`,
      backLink,
      backLinkText: '← Back to Dev Tools',
      hideAccountBar: true,
      hidePhaseBanner: true
    })
    .code(statusCodes.notFound)
}
