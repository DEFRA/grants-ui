import { vi } from 'vitest'
import { devHomeHandler, buildToolsConfig } from './dev-home.handler.js'
import { createPageRenderer } from '~/src/server/common/test-helpers/component-helpers.js'
import { buildEnvironmentBannerConfig } from '~/src/config/nunjucks/context/build-environment-banner-config.js'
import { mockHapiRequest, mockHapiResponseToolkit } from '~/src/__mocks__/hapi-mocks.js'

vi.mock('~/src/server/common/helpers/logging/log.js', () => ({
  log: vi.fn(),
  debug: vi.fn()
}))

describe('dev-home.handler', () => {
  let mockRequest
  let mockH

  beforeEach(() => {
    vi.clearAllMocks()

    mockRequest = mockHapiRequest()
    mockH = mockHapiResponseToolkit()
  })

  describe('buildToolsConfig', () => {
    test('should describe the slug-driven demo tools and the error pages tool', () => {
      const result = buildToolsConfig()

      expect(result).toHaveLength(4)
      expect(result[0].name).toBe('Demo Confirmation Pages')
      expect(result[0].pattern).toBe('/dev/demo-confirmation/{slug}')
      expect(result[0].examples).toBeUndefined()
      expect(result[1].name).toBe('Demo Details Pages')
      expect(result[1].pattern).toBe('/dev/demo-details/{slug}')
      expect(result[2].name).toBe('Demo Print Application')
      expect(result[2].pattern).toBe('/dev/demo-print-application/{slug}')
      expect(result[3].name).toBe('Test Error Pages')
      expect(result[3].examples.length).toBeGreaterThan(0)
    })
  })

  test('renders the local banner and the available development tools', async () => {
    await devHomeHandler(mockRequest, mockH)

    const [template, viewModel] = mockH.view.mock.calls[0]
    expect(template).toBe('dev-tools/home')

    const render = createPageRenderer(import.meta.url, `${template}.njk`, {}, ['src/server/views'])
    const $ = render({
      ...viewModel,
      cdpEnvironment: 'local',
      environmentBanner: buildEnvironmentBannerConfig('local')
    })

    expect($('[data-testid="environment-banner"]')).toHaveLength(1)
    expect($('[data-testid="environment-banner"]').prev().is('.govuk-skip-link')).toBe(true)
    expect($('main').text()).toContain('Available Tools')
    expect($('main').text()).toContain('/dev/demo-confirmation/{slug}')
    expect($('main').text()).toContain('/dev/demo-details/{slug}')
    expect($('main').text()).toContain('/dev/demo-print-application/{slug}')
    expect($('main').text()).toContain('Test Error Pages')
    expect($('main a[href="/dev/test-500"]')).toHaveLength(1)
  })
})
