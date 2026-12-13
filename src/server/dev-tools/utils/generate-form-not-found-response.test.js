import { vi } from 'vitest'
import { generateFormNotFoundResponse } from './generate-form-not-found-response.js'
import { mockHapiResponseToolkit } from '~/src/__mocks__/hapi-mocks.js'
import { createPageRenderer } from '~/src/server/common/test-helpers/component-helpers.js'
import { buildEnvironmentBannerConfig } from '~/src/config/nunjucks/context/build-environment-banner-config.js'
import { HTML_INJECTION } from '~/src/__mocks__/escape-mocks.js'

const render = createPageRenderer(import.meta.url, 'dev-tools/error.njk', {}, ['src/server/views'])

describe('generate-form-not-found-response', () => {
  let mockH

  beforeEach(() => {
    vi.clearAllMocks()
    mockH = mockHapiResponseToolkit()
  })

  test('should generate a 404 error response naming the slug', async () => {
    await generateFormNotFoundResponse('invalid-slug', mockH)

    expect(mockH.view).toHaveBeenCalledWith('dev-tools/error', expect.any(Object))
    const $ = render({ ...mockH.view.mock.calls[0][1], environmentBanner: buildEnvironmentBannerConfig('local') })

    expect($('[data-testid="environment-banner"]')).toHaveLength(1)
    expect($('main').text()).toContain('Form slug "invalid-slug" not found')
    expect(mockH.code).toHaveBeenCalledWith(404)
  })

  test('should use custom options when provided', async () => {
    const options = {
      backLink: '/custom-back',
      title: 'Custom Title',
      errorMessage: 'Custom Error'
    }

    await generateFormNotFoundResponse('invalid-slug', mockH, options)

    const $ = render(mockH.view.mock.calls[0][1])
    expect($('title').text()).toContain('Custom Title')
    expect($('main h1').text()).toBe('⚠️ Custom Error')
    expect($('main a').attr('href')).toBe('/custom-back')
  })

  test('should escape the slug before writing it into the HTML', async () => {
    await generateFormNotFoundResponse(HTML_INJECTION, mockH)

    const $ = render(mockH.view.mock.calls[0][1])

    expect($('main p').first().text()).toContain(HTML_INJECTION)
    expect($('main script')).toHaveLength(0)
  })
})
