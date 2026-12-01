import { vi } from 'vitest'
import { ConfirmationService } from './confirmation.service.js'
import { ComponentsRegistry } from './components.registry.js'
import { MOCK_FORM_CACHE } from '../__test-fixtures__/confirmation-test-fixtures.js'

vi.mock('./components.registry.js', () => ({
  ComponentsRegistry: {
    replaceComponents: vi.fn()
  }
}))

describe('ConfirmationService', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    ComponentsRegistry.replaceComponents.mockImplementation((content) => content)
  })

  describe('loadConfirmationContent', () => {
    test('should return confirmation content when available', async () => {
      const validForm = MOCK_FORM_CACHE[0]
      const result = await ConfirmationService.loadConfirmationContent(validForm)

      expect(result).toEqual({
        confirmationContent: MOCK_FORM_CACHE[0].metadata.pageConfig['/confirmation']
      })
    })

    test('should resolve content for the requested page path', async () => {
      const form = {
        metadata: {
          pageConfig: {
            '/confirmation': { html: '<p>submitted</p>' },
            '/claim-confirmation': { html: '<p>claim</p>' }
          }
        }
      }

      const result = await ConfirmationService.loadConfirmationContent(form, '/claim-confirmation')

      expect(result).toEqual({
        confirmationContent: { html: '<p>claim</p>' }
      })
    })

    test('should return null when no confirmation content exists', async () => {
      const formWithNoConfirmationContent = MOCK_FORM_CACHE[1]

      const result = await ConfirmationService.loadConfirmationContent(formWithNoConfirmationContent)

      expect(result).toEqual({
        confirmationContent: null
      })
    })

    test('should handle invalid form gracefully', async () => {
      const result = await ConfirmationService.loadConfirmationContent(null)

      expect(result).toEqual({
        confirmationContent: null
      })
    })
  })

  describe('buildViewModel', () => {
    const baseOptions = {
      referenceNumber: 'REF123',
      businessName: 'Test Business Ltd',
      sbi: '123456789',
      contactName: 'John Doe',
      confirmationContent: { html: '<h2>Test content</h2>' },
      form: { name: 'Test Form' },
      slug: 'test-form'
    }

    test('should build basic view model', () => {
      const result = ConfirmationService.buildViewModel(baseOptions)

      expect(result).toEqual({
        pageTitle: 'Confirmation',
        referenceNumber: 'REF123',
        businessName: 'Test Business Ltd',
        sbi: '123456789',
        contactName: 'John Doe',
        confirmationContent: { html: '<h2>Test content</h2>' },
        components: null,
        serviceName: 'Test Form',
        serviceUrl: '/test-form',
        breadcrumbs: [],
        supportEmail: null
      })
    })

    test('should include rendered components on the view model when provided', () => {
      const components = [{ type: 'Html', model: { content: '<p>Ref WMP-123</p>' } }]

      const result = ConfirmationService.buildViewModel({
        ...baseOptions,
        components
      })

      expect(result.components).toEqual(components)
    })

    test('should include development mode properties when enabled', () => {
      const result = ConfirmationService.buildViewModel({
        ...baseOptions,
        isDevelopmentMode: true
      })

      expect(result.isDevelopmentMode).toBe(true)
      expect(result.formTitle).toBe('Test Form')
      expect(result.formSlug).toBe('/test-form')
      expect(result.accountBar.name).toBe('Dev Mode User')
      expect(result.accountBar.organisationName).toBe('Dev Mode Organisation')
      expect(result.accountBar.sbi).toBe('999999999')
    })
  })

  describe('hasConfigDrivenConfirmation', () => {
    test('should return true when confirmation content exists', async () => {
      const testForm = MOCK_FORM_CACHE[0]
      const result = await ConfirmationService.hasConfigDrivenConfirmation(testForm)

      expect(result).toBe(true)
    })

    test('should return false when no confirmation content exists', async () => {
      const testForm = MOCK_FORM_CACHE[1]
      const result = await ConfirmationService.hasConfigDrivenConfirmation(testForm)

      expect(result).toBe(false)
    })
  })

  describe('processConfirmationContent', () => {
    test('should process confirmation content with HTML and replace components', () => {
      const rawContent = {
        html: '<h2>Test content</h2> {{TESTCOMPONENT}}'
      }
      const processedHtml = '<h2>Test content</h2> <div>Test Component</div>'

      ComponentsRegistry.replaceComponents.mockReturnValue(processedHtml)

      const result = ConfirmationService.processConfirmationContent(rawContent)

      expect(ComponentsRegistry.replaceComponents).toHaveBeenCalledWith('<h2>Test content</h2> {{TESTCOMPONENT}}')
      expect(result).toEqual({
        html: processedHtml
      })
    })

    test('should preserve other properties while processing HTML', () => {
      const rawContent = {
        html: '<h2>Test content</h2> {{TESTCOMPONENT}}',
        title: 'Test Title',
        metadata: { key: 'value' }
      }
      const processedHtml = '<h2>Test content</h2> <div>Test Component</div>'

      ComponentsRegistry.replaceComponents.mockReturnValue(processedHtml)

      const result = ConfirmationService.processConfirmationContent(rawContent)

      expect(result).toEqual({
        html: processedHtml,
        title: 'Test Title',
        metadata: { key: 'value' }
      })
    })

    test('should replace {{SLUG}} placeholders with provided slug', () => {
      const rawContent = {
        html: '<a href="/{{SLUG}}/page">Link</a>'
      }

      const result = ConfirmationService.processConfirmationContent(rawContent, 'farm-payments')

      expect(result.html).toBe('<a href="/farm-payments/page">Link</a>')
    })

    test('should render dynamic state tokens in html', () => {
      const rawContent = {
        html: '<p>Ref {{ referenceNumber }}</p>'
      }

      const result = ConfirmationService.processConfirmationContent(rawContent, 'woodland', {
        referenceNumber: 'WMP-123'
      })

      expect(result.html).toBe('<p>Ref WMP-123</p>')
    })

    test('should return content unchanged if no HTML property', () => {
      const rawContent = {
        title: 'Test Title',
        metadata: { key: 'value' }
      }

      const result = ConfirmationService.processConfirmationContent(rawContent)

      expect(ComponentsRegistry.replaceComponents).not.toHaveBeenCalled()
      expect(result).toEqual(rawContent)
    })

    test('should return null for null input', () => {
      const result = ConfirmationService.processConfirmationContent(null)

      expect(ComponentsRegistry.replaceComponents).not.toHaveBeenCalled()
      expect(result).toBeNull()
    })

    test('should return content unchanged for empty HTML', () => {
      const rawContent = { html: '' }

      const result = ConfirmationService.processConfirmationContent(rawContent)

      expect(ComponentsRegistry.replaceComponents).not.toHaveBeenCalled()
      expect(result).toEqual(rawContent)
    })
  })
})
