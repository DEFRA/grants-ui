import { fileURLToPath } from 'node:url'
import path from 'node:path'
import nunjucks from 'nunjucks'
import { load } from 'cheerio'
import * as filters from '~/src/config/nunjucks/filters/filters.js'
import * as globals from '~/src/config/nunjucks/globals.js'
import { buildNavigation } from '~/src/config/nunjucks/context/build-navigation.js'
import { buildCookieBannerConfig } from '~/src/config/nunjucks/context/build-cookie-banner-config.js'
import { buildEnvironmentBannerConfig } from '~/src/config/nunjucks/context/build-environment-banner-config.js'
import { templatePaths } from '~/src/extended-forms-engine/index.js'

const dirname = path.dirname(fileURLToPath(import.meta.url))
const projectRoot = path.resolve(dirname, '../../../../..')

const env = nunjucks.configure(
  [
    path.join(projectRoot, 'node_modules/govuk-frontend/dist/'),
    path.normalize(path.resolve(dirname, '..')),
    path.normalize(path.join(projectRoot, 'src/server/common/components')),
    ...templatePaths
  ],
  {
    trimBlocks: true,
    lstripBlocks: true
  }
)

Object.entries(globals).forEach(([name, global]) => env.addGlobal(name, global))
Object.entries(filters).forEach(([name, filter]) => env.addFilter(name, filter))
env.addFilter('evaluate', (value) => value)

/**
 * @param {{ govukBranding?: boolean, layout?: string, request?: Parameters<typeof buildNavigation>[0], [key: string]: unknown }} branding
 */
const renderPage = ({ govukBranding = false, layout = 'layouts/page.njk', request, ...context }) =>
  load(
    env.render(layout, {
      govukBranding,
      grantPhase: govukBranding ? 'public-beta' : 'private-beta',
      assetPath: '/public/assets/rebrand',
      defraAssetPath: '/public/assets/defra',
      serviceName: 'Farm and Land Service',
      serviceUrl: '/',
      navigation: buildNavigation(request),
      getAssetPath: (asset) => `/public/${asset}`,
      cookiesPolicy: { confirmed: true, analytics: false },
      breadcrumbs: [],
      auth: {},
      ...context
    })
  )

describe.each(['layouts/page.njk', 'layouts/dxt-form.njk'])('%s branding phases', (layout) => {
  describe('environment banner', () => {
    test.each(['local', 'dev', 'test', 'perf-test', 'ext-test'])(
      'renders one accessible warning immediately after the skip link in %s for every grant phase',
      (cdpEnvironment) => {
        for (const govukBranding of [false, true]) {
          const environmentBanner = buildEnvironmentBannerConfig(cdpEnvironment)
          const $ = renderPage({
            layout,
            govukBranding,
            cdpEnvironment,
            environmentBanner,
            cookiesPolicy: { confirmed: false },
            cookieBannerConfig: buildCookieBannerConfig(
              'Farm and Land Service',
              'consent',
              365,
              undefined,
              '/cookies',
              undefined
            )
          })
          const $banner = $('[data-testid="environment-banner"]')

          expect($banner).toHaveLength(1)
          expect(
            $banner.is(`div.app-environment-banner--${cdpEnvironment}[role="region"][aria-label="Environment"]`)
          ).toBe(true)
          expect($banner.attr('data-environment')).toBe(cdpEnvironment)
          expect($banner.find('strong').text()).toBe(cdpEnvironment.toUpperCase())
          expect($banner.find('p').text()).toBe(environmentBanner?.message)
          expect($banner.find('a, button, input, select, textarea, [tabindex], [contenteditable]')).toHaveLength(0)
          expect($banner.prev().is('body > .govuk-skip-link')).toBe(true)
          expect($banner.next().find('.govuk-cookie-banner')).toHaveLength(1)
          expect($banner.nextAll('header')).toHaveLength(1)
        }
      }
    )

    test.each(['prod', 'infra-dev', 'infra-test', 'management', '', undefined, 'unknown'])(
      'omits the banner for %j',
      (cdpEnvironment) => {
        const $ = renderPage({
          layout,
          cdpEnvironment,
          environmentBanner: buildEnvironmentBannerConfig(cdpEnvironment)
        })

        expect($('[data-testid="environment-banner"]')).toHaveLength(0)
      }
    )
  })

  test('renders the Beta notice and account bar inside named landmarks', () => {
    const $ = renderPage({
      layout,
      environmentBanner: buildEnvironmentBannerConfig('test'),
      accountBar: { sbi: '800000602' }
    })

    expect($('section[aria-label="Service phase"] > .govuk-phase-banner')).toHaveLength(1)
    expect($('section[aria-label="Your account"] > .defra-account-bar')).toHaveLength(1)
  })

  describe('service navigation links', () => {
    test.each([undefined, false, 'true', true])('renders the applications link only when enabled (%j)', (enabled) => {
      const $ = renderPage({
        govukBranding: false,
        layout,
        request: {
          path: '/test-grant/confirmation',
          params: { slug: 'test-grant' },
          app: { model: { def: { metadata: { allowMultipleApplications: /** @type {any} */ (enabled) } } } }
        }
      })
      const $links = $('.govuk-service-navigation__list a')

      if (enabled === true) {
        expect($links).toHaveLength(1)
        expect($links.text().trim()).toBe('Manage your applications')
        expect($links.attr('href')).toBe('/test-grant/applications')
        expect($links.attr('aria-current')).toBeUndefined()
        expect($('.govuk-service-navigation__item--active')).toHaveLength(0)
      } else {
        expect($links).toHaveLength(0)
      }
    })
  })

  test.each([false, true])('uses the refreshed GDS service navigation with govukBranding=%s', (govukBranding) => {
    const $ = renderPage({ govukBranding, layout })

    expect($('html').attr('class')).toContain('govuk-template--rebranded')
    expect($('section.govuk-service-navigation[data-module="govuk-service-navigation"]')).toHaveLength(1)
    expect($('.govuk-service-navigation__service-name a').attr('href')).toBe('/')
    expect($('.govuk-service-navigation__service-name').text().trim()).toBe('Farm and Land Service')
  })

  describe('private beta (restricted branding)', () => {
    const $ = renderPage({ govukBranding: false, layout })

    test('renders the blue DEFRA crest brand bar instead of the GOV.UK crown header', () => {
      expect($('.govuk-header')).toHaveLength(0)

      const $logo = $('.defra-brand-bar a.defra-brand-bar__link img.defra-brand-bar__logotype')
      expect($logo.attr('src')).toBe('/public/assets/defra/images/defra-crest.png')
      expect($logo.attr('alt')).toBe('Department for Environment, Food & Rural Affairs')
    })

    test('applies the restricted typography body class', () => {
      expect($('body').attr('class')).toContain('app-brand-restricted')
    })

    test('links the DEFRA favicon and no GOV.UK crown icons', () => {
      const iconHrefs = $('link[rel="icon"], link[rel="mask-icon"], link[rel="apple-touch-icon"]')
        .map((_i, el) => $(el).attr('href'))
        .get()

      expect(iconHrefs).toEqual(['/public/assets/defra/images/defra-favicon.ico'])
    })

    test('renders the footer without the GOV.UK rebrand crown', () => {
      expect($('.govuk-footer__crown')).toHaveLength(0)
    })
  })

  describe('public beta (full GOV.UK branding)', () => {
    const $ = renderPage({ govukBranding: true, layout })

    test('renders the official GOV.UK header with the crown logo', () => {
      expect($('.govuk-header .govuk-header__logotype')).toHaveLength(1)
      expect($('.defra-brand-bar')).toHaveLength(0)
    })

    test('does not apply the restricted typography body class', () => {
      expect($('body').attr('class')).not.toContain('app-brand-restricted')
      expect($('html').attr('class')).toContain('govuk-template--rebranded')
    })

    test('links the GOV.UK favicon set', () => {
      const iconHrefs = $('link[rel="icon"], link[rel="mask-icon"], link[rel="apple-touch-icon"]')
        .map((_i, el) => $(el).attr('href'))
        .get()

      expect(iconHrefs).toContain('/public/assets/rebrand/images/favicon.ico')
      expect(iconHrefs).not.toContain('/public/assets/defra/images/defra-favicon.ico')
    })
  })
})

describe('business role analytics markup', () => {
  test('exposes the raw role to browser code without pushing it from the template', () => {
    const $ = renderPage({
      gaTrackingId: 'GTM-TEST',
      cookiesPolicy: { confirmed: true, analytics: true },
      userRoleAnalytics: { role: 'Business Partner', token: 'opaque-context' }
    })
    expect($('#user-role-analytics').attr('data-role')).toBe('Business Partner')
    expect($('#user-role-analytics').attr('data-context')).toBe('opaque-context')
    const scripts = $('script')
      .map((_index, script) => $(script).html())
      .get()
      .join('\n')
    expect(scripts).not.toContain('userRole:')
    expect(scripts).toContain("event: 'gtm.js'")
  })
})
