import { errorRoutes } from '../index.js'

/**
 * Build tools configuration for the dev home page.
 *
 * Form definitions are resolved per request from grants-ui-backend, so there
 * is no list of known grants to offer as example links — the demo tools are
 * opened by slug URL instead.
 *
 * @returns {Array} Array of tool configurations
 */
export function buildToolsConfig() {
  return [
    {
      name: 'Demo Confirmation Pages',
      description:
        'Test the config-driven confirmation page: open /dev/demo-confirmation/{slug} for a grant whose definition configures confirmationContent',
      pattern: '/dev/demo-confirmation/{slug}'
    },
    {
      name: 'Demo Details Pages',
      description:
        'Test the config-driven details page (check-details): open /dev/demo-details/{slug} for a grant whose definition configures detailsPage',
      pattern: '/dev/demo-details/{slug}'
    },
    {
      name: 'Demo Print Application',
      description:
        'Preview the print submitted application page with demo data: open /dev/demo-print-application/{slug}',
      pattern: '/dev/demo-print-application/{slug}'
    },
    {
      name: 'Test Error Pages',
      description: 'Trigger HTTP error responses to test error page templates',
      pattern: '/dev/test-{code}',
      examples: errorRoutes.map(({ code, message }) => ({
        name: `${code} - ${message}`,
        path: `/dev/test-${code}`,
        slug: `test-${code}`
      }))
    }
  ]
}

/**
 * @param {object} _request
 * @param {object} h
 */
export function devHomeHandler(_request, h) {
  return h.view('dev-tools/home', {
    pageTitle: 'Development Tools',
    tools: buildToolsConfig(),
    nodeEnvironment: process.env.NODE_ENV || 'unknown',
    hideAccountBar: true,
    hidePhaseBanner: true
  })
}
