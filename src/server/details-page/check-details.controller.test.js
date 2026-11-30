import { beforeEach, describe, expect, it, vi } from 'vitest'
import { QuestionPageController } from '@defra/forms-engine-plugin/controllers/QuestionPageController.js'
import { TerminalPageController } from '@defra/forms-engine-plugin/controllers/TerminalPageController.js'
import CheckDetailsController, { UpdateDetailsPageController } from './check-details.controller.js'
import { buildGraphQLQuery, mapResponse, processSections } from '../common/services/details-page/index.js'
import {
  executeConfigDrivenQuery,
  getAccountBarNames
} from '../common/services/consolidated-view/consolidated-view.service.js'
import { log, LogCodes } from '../common/helpers/logging/log.js'
import { setupControllerMocks } from '~/src/__mocks__/controller-mocks.js'
import { config } from '~/src/config/config.js'
import { mockContext } from '~/src/__mocks__/index.js'
import { ConsolidatedViewError } from '../common/utils/errors/ConsolidatedViewError.js'

vi.mock('~/src/config/config.js', () => ({
  config: {
    get: vi.fn((key) => {
      if (key === 'externalLinks.sfd.enabled') {
        return false
      }
      if (key === 'externalLinks.sfd.updateUrl') {
        return 'http://localhost:3000/sfd/update-sbi'
      }
      return undefined
    })
  }
}))

vi.mock('@defra/forms-model', () => ({
  ComponentType: {
    Html: 'Html',
    RadiosField: 'RadiosField'
  },
  ControllerType: {
    Terminal: 'SomeTerminalController'
  }
}))

vi.mock('@defra/forms-engine-plugin/controllers/TerminalPageController.js', () => ({
  TerminalPageController: class {
    constructor(model, pageDef) {
      this.model = model
      this.pageDef = pageDef
      this.path = pageDef.path
      this.collection = { components: [] }
    }

    makeGetRouteHandler() {
      return async () => 'terminal-get'
    }

    getRelevantPath(_request, context) {
      return context.paths.at(-1) ?? '/start'
    }

    makePostRouteHandler() {
      throw new Error('POST method not allowed for terminal pages')
    }
  }
}))

vi.mock('../common/services/details-page/index.js')
vi.mock('../common/services/consolidated-view/consolidated-view.service.js')
vi.mock('~/src/server/task-list/task-list.helper.js', () => ({
  withTaskContext: (Base) => Base
}))
vi.mock('../common/helpers/logging/log.js', async () => {
  const { mockLogHelper } = await import('~/src/__mocks__')
  return mockLogHelper()
})

vi.mock('@defra/forms-engine-plugin/controllers/QuestionPageController.js', () => {
  return {
    QuestionPageController: class {
      constructor(model, pageDef) {
        this.model = model
        this.pageDef = pageDef
        this.collection = {
          getViewErrors: vi.fn((errors) => errors)
        }
      }

      getViewModel(request, context) {
        return {
          serviceName: 'Test Service',
          serviceUrl: '/test-form'
        }
      }

      setState() {
        return Promise.resolve()
      }

      proceed() {
        return 'redirected'
      }

      getNextPath() {
        return '/next-path'
      }

      filterConditionalComponents() {
        return []
      }
    }
  }
})

const TEST_FORM_ENDPOINT = '/test-form'

const mockApiResponse = {
  data: {
    business: { name: 'Test Business' },
    customer: { name: { first: 'John', last: 'Doe' } }
  }
}

const mockMappedData = {
  businessName: 'Test Business',
  customerName: 'John Doe'
}

const mockSections = [
  {
    heading: 'Business Details',
    rows: [{ key: { text: 'Name' }, value: { text: 'Test Business' } }]
  }
]

const mockConfig = {
  query: {
    type: 'business',
    fields: ['name']
  },
  responseMapping: {
    businessName: 'business.name'
  },
  displaySections: [
    {
      heading: 'Business Details',
      fields: ['businessName']
    }
  ]
}

describe('CheckDetailsController', () => {
  let controller
  let mockModel
  let mockPageDef
  let mockRequest
  let mockContext
  let mockH

  beforeEach(() => {
    // Reset all mocks FIRST so controller is constructed with correct config state
    vi.clearAllMocks()

    // Restore default config.get mock before constructing controller
    vi.mocked(config.get).mockImplementation((key) => {
      if (key === 'externalLinks.sfd.enabled') {
        return false
      }
      if (key === 'externalLinks.sfd.updateUrl') {
        return 'http://localhost:3000/sfd/update-sbi'
      }
      return undefined
    })

    mockModel = {
      basePath: TEST_FORM_ENDPOINT,
      lists: [],
      pages: [],
      pageMap: new Map(),
      conditions: {},
      def: {
        pages: [],
        metadata: {
          detailsPage: mockConfig,
          toleratedFailurePaths: ['countyParishHoldings']
        }
      }
    }

    mockPageDef = {
      path: '/check-details',
      title: 'Check your details',
      components: []
    }

    controller = new CheckDetailsController(mockModel, mockPageDef)
    // Simulate what FormModel does after construction: add the controller to model.pages
    // so ensureUpdateDetailsPage sees a non-empty pages array (as it would at runtime).
    mockModel.pages.push(controller)
    setupControllerMocks(controller)

    // Setup default mocks
    vi.mocked(buildGraphQLQuery).mockReturnValue('query { business { name } }')
    vi.mocked(executeConfigDrivenQuery).mockResolvedValue(mockApiResponse)
    vi.mocked(mapResponse).mockReturnValue(mockMappedData)
    vi.mocked(processSections).mockReturnValue(mockSections)

    mockRequest = {
      app: {},
      path: '/test-form/check-details',
      url: new URL('http://localhost/test-form/check-details'),
      params: { slug: 'test-form' },
      query: {},
      auth: {
        isAuthenticated: true,
        credentials: {
          sbi: 'SBI123456',
          crn: '9000000603'
        }
      },
      payload: {}
    }

    mockContext = {
      state: { someState: 'value' },
      payload: {},
      errors: null,
      evaluationState: {}
    }

    mockH = {
      view: vi.fn().mockReturnValue('mocked-view'),
      redirect: vi.fn().mockReturnValue('mocked-redirect')
    }
  })

  describe('class properties', () => {
    it('should have correct viewName', () => {
      expect(controller.viewName).toBe('check-details')
    })

    it('should extend QuestionPageController', () => {
      expect(controller).toBeInstanceOf(QuestionPageController)
    })

    it('should store model reference', () => {
      expect(controller.model).toBe(mockModel)
    })

    it('should set confirmationFieldName from metadata', () => {
      const modelWithFieldName = {
        ...mockModel,
        lists: [],
        def: { metadata: { detailsPage: { ...mockConfig, confirmationFieldName: 'myConfirmField' } } }
      }
      const ctrl = new CheckDetailsController(modelWithFieldName, mockPageDef)
      expect(ctrl.confirmationFieldName).toBe('myConfirmField')
    })

    it('should default confirmationFieldName to detailsConfirmed when not in metadata', () => {
      const modelWithoutFieldName = {
        ...mockModel,
        lists: [],
        def: { metadata: { detailsPage: mockConfig } }
      }
      const ctrl = new CheckDetailsController(modelWithoutFieldName, mockPageDef)
      expect(ctrl.confirmationFieldName).toBe('detailsConfirmed')
    })

    it('should inject yesNo list into model if not present', () => {
      expect(mockModel.lists.some((l) => l.name === 'yesNo')).toBe(true)
    })

    it('should not duplicate yesNo list if already present', () => {
      const modelWithYesNo = {
        ...mockModel,
        lists: [{ name: 'yesNo' }],
        def: { metadata: { detailsPage: mockConfig } }
      }
      const ctrl = new CheckDetailsController(modelWithYesNo, mockPageDef)
      expect(ctrl).toBeDefined()
      expect(modelWithYesNo.lists.filter((l) => l.name === 'yesNo')).toHaveLength(1)
    })

    it('should patch pageDef with Html placeholder and RadiosField components', () => {
      expect(controller.pageDef.components).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ type: 'Html', name: 'placeholder' }),
          expect.objectContaining({ type: 'RadiosField', name: 'detailsConfirmed' })
        ])
      )
    })

    it('should handle missing components in pageDef during patching', () => {
      const pageDefWithoutComponents = {
        path: '/check-details',
        title: 'Check your details'
      }
      const ctrl = new CheckDetailsController(mockModel, pageDefWithoutComponents)
      expect(ctrl.pageDef.components).toHaveLength(2)
      expect(ctrl.pageDef.components[0].name).toBe('placeholder')
    })
  })

  describe('makeGetRouteHandler', () => {
    it.each(['GET', 'POST'])('invalidates account bar names before the %s redirect to SFD', async (method) => {
      vi.mocked(config.get).mockImplementation((key) => {
        if (key === 'externalLinks.sfd.enabled') {
          return true
        }
        if (key === 'externalLinks.sfd.updateUrl') {
          return 'http://localhost:3000/sfd/update-sbi?source=grants'
        }
        return undefined
      })
      const sfdModel = { ...mockModel, lists: [], pages: [], def: { ...mockModel.def, pages: [] } }
      const sfdController = new CheckDetailsController(sfdModel, mockPageDef)
      setupControllerMocks(sfdController)
      mockRequest.query = method === 'GET' ? { updateDetailsOnSfd: 'true' } : {}
      mockRequest.auth.credentials.currentRelationshipId = 'REL123'
      mockRequest.auth.credentials.sessionId = 'session-1'
      mockRequest.app.accountBarNames = { first: 'John', last: 'Smith', organisationName: 'Original Farm' }
      const events = []
      const cache = {
        drop: vi.fn(async () => {
          await Promise.resolve()
          events.push('cleared')
        })
      }
      mockH.redirect.mockImplementation(() => {
        events.push('redirected')
        return 'mocked-redirect'
      })
      mockRequest.server = { app: { cache } }
      mockContext.state = { someState: 'value', detailsConfirmed: false }
      mockContext.payload = { detailsConfirmed: false }

      const handler = method === 'GET' ? sfdController.makeGetRouteHandler() : sfdController.makePostRouteHandler()
      const result = await handler(mockRequest, mockContext, mockH)

      expect(sfdController.setState).toHaveBeenCalledWith(mockRequest, {
        someState: 'value',
        checkDetailsChangesPending: true
      })
      expect(mockH.redirect).toHaveBeenCalledWith('http://localhost:3000/sfd/update-sbi?source=grants&ssoOrgId=REL123')
      for (const field of ['organisationName', 'first', 'last']) {
        expect(cache.drop).toHaveBeenCalledWith(`account-bar:session-1:SBI123456:9000000603:${field}`)
      }
      expect(events).toEqual(['cleared', 'cleared', 'cleared', 'redirected'])
      expect(mockRequest.app).not.toHaveProperty('accountBarNames')
      expect(mockH.view).not.toHaveBeenCalled()
      expect(result).toBe('mocked-redirect')
    })

    it('preserves cached account bar names when the SFD URL is invalid', async () => {
      vi.mocked(config.get).mockReturnValue('invalid-url')
      mockRequest.auth.credentials.sessionId = 'session-1'
      const names = { first: 'John', last: 'Smith', organisationName: 'Original Farm' }
      mockRequest.app.accountBarNames = names
      const cache = { drop: vi.fn() }
      mockRequest.server = { app: { cache } }

      await expect(
        controller.redirectToSfdForDetailsUpdate(mockRequest, mockContext.state, mockH)
      ).resolves.toBeUndefined()

      expect(cache.drop).not.toHaveBeenCalled()
      expect(mockRequest.app.accountBarNames).toEqual(names)
      expect(controller.setState).not.toHaveBeenCalled()
      expect(mockH.redirect).not.toHaveBeenCalled()
    })

    it.each([true, false])('forces an account bar refresh only for pending SFD changes: %s', async (pending) => {
      mockContext.state.checkDetailsChangesPending = pending

      await controller.makeGetRouteHandler()(mockRequest, mockContext, mockH)

      if (pending) {
        expect(getAccountBarNames).toHaveBeenCalledExactlyOnceWith(mockRequest, { refresh: true })
      } else {
        expect(getAccountBarNames).not.toHaveBeenCalled()
      }
    })

    it('provides the scoped SFD update action URL to the view', async () => {
      vi.mocked(config.get).mockImplementation((key) => {
        if (key === 'externalLinks.sfd.enabled') {
          return true
        }
        if (key === 'externalLinks.sfd.updateUrl') {
          return 'http://localhost:3000/sfd/update-sbi'
        }
        return undefined
      })
      const sfdModel = { ...mockModel, lists: [], pages: [], def: { ...mockModel.def, pages: [] } }
      const sfdController = new CheckDetailsController(sfdModel, mockPageDef)
      setupControllerMocks(sfdController)

      await sfdController.makeGetRouteHandler()(mockRequest, mockContext, mockH)

      expect(mockH.view).toHaveBeenCalledWith(
        'check-details',
        expect.objectContaining({ sfdUpdateDetailsUrl: '/test-form/check-details?updateDetailsOnSfd=true' })
      )
    })

    it('preserves existing query parameters in the SFD update action URL', async () => {
      vi.mocked(config.get).mockImplementation((key) => {
        if (key === 'externalLinks.sfd.enabled') {
          return true
        }
        if (key === 'externalLinks.sfd.updateUrl') {
          return 'http://localhost:3000/sfd/update-sbi'
        }
        return undefined
      })
      const sfdModel = { ...mockModel, lists: [], pages: [], def: { ...mockModel.def, pages: [] } }
      const sfdController = new CheckDetailsController(sfdModel, mockPageDef)
      setupControllerMocks(sfdController)
      mockRequest.url = new URL('http://localhost/test-form/check-details?source=summary')

      await sfdController.makeGetRouteHandler()(mockRequest, mockContext, mockH)

      expect(mockH.view).toHaveBeenCalledWith(
        'check-details',
        expect.objectContaining({
          sfdUpdateDetailsUrl: '/test-form/check-details?source=summary&updateDetailsOnSfd=true'
        })
      )
    })

    it('caches the configured SFD update URL for subsequent action URL calls', () => {
      vi.mocked(config.get).mockImplementation((key) => {
        if (key === 'externalLinks.sfd.enabled') {
          return true
        }
        if (key === 'externalLinks.sfd.updateUrl') {
          return ' http://localhost:3000/sfd/update-sbi '
        }
        return undefined
      })
      const sfdModel = { ...mockModel, lists: [], pages: [], def: { ...mockModel.def, pages: [] } }
      const sfdController = new CheckDetailsController(sfdModel, mockPageDef)

      expect(sfdController.getSfdUpdateDetailsActionUrl(mockRequest)).toBe(
        '/test-form/check-details?updateDetailsOnSfd=true'
      )
      expect(sfdController.getSfdUpdateDetailsActionUrl(mockRequest)).toBe(
        '/test-form/check-details?updateDetailsOnSfd=true'
      )
      expect(vi.mocked(config.get).mock.calls.filter(([key]) => key === 'externalLinks.sfd.updateUrl')).toHaveLength(1)
    })

    it('should fetch and render view with sections on success', async () => {
      const handler = controller.makeGetRouteHandler()

      const result = await handler(mockRequest, mockContext, mockH)

      expect(buildGraphQLQuery).toHaveBeenCalledWith(mockConfig.query, mockRequest)
      expect(executeConfigDrivenQuery).toHaveBeenCalledWith(mockRequest, 'query { business { name } }', {
        toleratedPaths: ['countyParishHoldings']
      })
      expect(mapResponse).toHaveBeenCalledWith(mockConfig.responseMapping, mockApiResponse)
      expect(processSections).toHaveBeenCalledWith(mockConfig.displaySections, mockMappedData, mockRequest)

      expect(mockRequest.app.detailsPageData).toEqual(mockMappedData)
      expect(mockH.view).toHaveBeenCalledWith('check-details', {
        serviceName: 'Test Service',
        serviceUrl: TEST_FORM_ENDPOINT,
        sections: mockSections
      })
      expect(result).toBe('mocked-view')
    })

    it('should call handleError on API error', async () => {
      const error = new Error('API unavailable')
      vi.mocked(executeConfigDrivenQuery).mockRejectedValue(error)

      const handler = controller.makeGetRouteHandler()

      await handler(mockRequest, mockContext, mockH)

      expect(log).toHaveBeenCalledWith(
        { ...LogCodes.SYSTEM.EXTERNAL_API_ERROR, error },
        { endpoint: 'ConsolidatedView', errorMessage: 'API unavailable' },
        mockRequest
      )
      expect(mockH.view).toHaveBeenCalledWith('check-details', {
        serviceName: 'Test Service',
        serviceUrl: TEST_FORM_ENDPOINT,
        error: {
          titleText: 'There is a problem',
          errorList: [{ text: 'Unable to retrieve your details. Please try again later.', href: '' }]
        }
      })
    })

    it('should call getViewModel with request and context', async () => {
      const getViewModelSpy = vi.spyOn(QuestionPageController.prototype, 'getViewModel')
      const handler = controller.makeGetRouteHandler()

      await handler(mockRequest, mockContext, mockH)

      expect(getViewModelSpy).toHaveBeenCalledWith(mockRequest, mockContext)
    })

    it('should handle missing config by showing config error', async () => {
      mockModel.def.metadata = undefined

      const handler = controller.makeGetRouteHandler()
      await handler(mockRequest, mockContext, mockH)

      expect(log).toHaveBeenCalledWith(
        LogCodes.SYSTEM.CONFIG_MISSING,
        { missing: ['metadata.detailsPage'] },
        mockRequest
      )
      expect(mockH.view).toHaveBeenCalledWith('check-details', {
        serviceName: 'Test Service',
        serviceUrl: TEST_FORM_ENDPOINT,
        error: {
          titleText: 'There is a problem',
          errorList: [{ text: 'This page is not configured correctly. Please contact support.', href: '' }]
        }
      })
    })
  })

  describe('makePostRouteHandler', () => {
    describe('with context.errors (validation errors from framework)', () => {
      it('should render view with sections and filtered components on validation errors', async () => {
        mockContext.errors = [{ text: 'Select if these details are correct' }]
        mockContext.payload = {}

        const getViewModelSpy = vi.spyOn(controller, 'getViewModel').mockReturnValue({
          serviceName: 'Test Service',
          serviceUrl: TEST_FORM_ENDPOINT,
          errors: [{ text: 'Select if these details are correct' }],
          components: []
        })
        controller.collection = { getViewErrors: vi.fn((e) => e) }

        const handler = controller.makePostRouteHandler()
        await handler(mockRequest, mockContext, mockH)

        expect(mockH.view).toHaveBeenCalledWith(
          'check-details',
          expect.objectContaining({
            sections: mockSections
          })
        )
        getViewModelSpy.mockRestore()
      })
    })

    describe('confirmationValue === false (user says details are wrong)', () => {
      it('should save state and proceed via getNextPath (update-details via condition)', async () => {
        mockContext.payload = { detailsConfirmed: false }
        mockRequest.params = { slug: 'test-form' }

        const handler = controller.makePostRouteHandler()
        const result = await handler(mockRequest, mockContext, mockH)

        expect(controller.setState).toHaveBeenCalledWith(mockRequest, { someState: 'value' })
        expect(controller.proceed).toHaveBeenCalledWith(mockRequest, mockH, '/next-path')
        expect(mockH.view).not.toHaveBeenCalled()
        expect(result).toBe('redirected')
      })

      it('should save pending state and proceed to update-details when sfd.enabled is true', async () => {
        vi.mocked(config.get).mockImplementation((key) => {
          if (key === 'externalLinks.sfd.enabled') {
            return true
          }
          return undefined
        })
        const sfdModel = { ...mockModel, lists: [], pages: [], def: { ...mockModel.def, pages: [] } }
        const sfdController = new CheckDetailsController(sfdModel, mockPageDef)
        setupControllerMocks(sfdController)
        mockContext.state = { someState: 'value', detailsConfirmed: true }
        mockContext.payload = { detailsConfirmed: false }

        const result = await sfdController.makePostRouteHandler()(mockRequest, mockContext, mockH)

        expect(sfdController.setState).toHaveBeenCalledWith(mockRequest, {
          someState: 'value',
          checkDetailsChangesPending: true
        })
        expect(sfdController.proceed).toHaveBeenCalledWith(mockRequest, mockH, '/next-path')
        expect(mockH.redirect).not.toHaveBeenCalled()
        expect(result).toBe('redirected')
      })
    })

    describe('confirmationValue is truthy (user confirms details)', () => {
      it('should call handleDetailsConfirmed and proceed', async () => {
        mockContext.payload = { detailsConfirmed: true }
        const mockDate = new Date('2024-01-15T10:00:00.000Z')
        vi.setSystemTime(mockDate)

        const handler = controller.makePostRouteHandler()
        const result = await handler(mockRequest, mockContext, mockH)

        expect(controller.setState).toHaveBeenCalledTimes(2)
        // First setState saves state
        expect(controller.setState).toHaveBeenNthCalledWith(1, mockRequest, { someState: 'value' })
        // Second setState in handleDetailsConfirmed
        expect(controller.setState).toHaveBeenNthCalledWith(2, mockRequest, {
          someState: 'value',
          additionalAnswers: {
            applicant: mockMappedData,
            detailsConfirmedAt: '2024-01-15T10:00:00.000Z'
          }
        })
        expect(controller.proceed).toHaveBeenCalledWith(mockRequest, mockH, '/next-path')
        expect(result).toBe('redirected')

        vi.useRealTimers()
      })
    })

    describe('missing config in POST', () => {
      it('should show config error when metadata is undefined', async () => {
        mockModel.def.metadata = undefined
        mockContext.payload = { detailsConfirmed: true }

        const handler = controller.makePostRouteHandler()
        await handler(mockRequest, mockContext, mockH)

        expect(log).toHaveBeenCalledWith(
          LogCodes.SYSTEM.CONFIG_MISSING,
          { missing: ['metadata.detailsPage'] },
          mockRequest
        )
        expect(mockH.view).toHaveBeenCalledWith('check-details', {
          serviceName: 'Test Service',
          serviceUrl: TEST_FORM_ENDPOINT,
          error: {
            titleText: 'There is a problem',
            errorList: [{ text: 'This page is not configured correctly. Please contact support.', href: '' }]
          }
        })
      })
    })
  })

  describe('handleDetailsConfirmed', () => {
    it('should store applicant in state and proceed', async () => {
      const mockDate = new Date('2024-01-15T10:00:00.000Z')
      vi.setSystemTime(mockDate)

      await controller.handleDetailsConfirmed(mockRequest, mockContext, mockConfig, mockH)

      expect(controller.setState).toHaveBeenCalledWith(mockRequest, {
        someState: 'value',
        additionalAnswers: {
          applicant: mockMappedData,
          detailsConfirmedAt: '2024-01-15T10:00:00.000Z'
        }
      })
      expect(controller.proceed).toHaveBeenCalledWith(mockRequest, mockH, '/next-path')

      vi.useRealTimers()
    })

    it('should log error and show error view when API fails', async () => {
      const error = new Error('Data fetch failed')
      vi.mocked(executeConfigDrivenQuery).mockRejectedValue(error)

      const result = await controller.handleDetailsConfirmed(mockRequest, mockContext, mockConfig, mockH)

      expect(log).toHaveBeenCalledWith(
        { ...LogCodes.SYSTEM.EXTERNAL_API_ERROR, error },
        { endpoint: 'ConsolidatedView', errorMessage: 'Data fetch failed' },
        mockRequest
      )
      expect(controller.setState).not.toHaveBeenCalled()
      expect(controller.proceed).not.toHaveBeenCalled()
      expect(mockH.view).toHaveBeenCalledWith('check-details', {
        serviceName: 'Test Service',
        serviceUrl: TEST_FORM_ENDPOINT,
        error: {
          titleText: 'There is a problem',
          errorList: [{ text: 'Unable to save your details. Please try again later.', href: '' }]
        }
      })
      expect(result).toBe('mocked-view')
    })

    it('should handle null context state', async () => {
      mockContext.state = null

      await controller.handleDetailsConfirmed(mockRequest, mockContext, mockConfig, mockH)

      expect(controller.setState).toHaveBeenCalledWith(
        mockRequest,
        expect.objectContaining({
          additionalAnswers: expect.objectContaining({
            applicant: mockMappedData
          })
        })
      )
    })
  })

  describe('fetchAndProcessData', () => {
    it('refreshes the names for the acting business and signed-in customer', async () => {
      const cache = { get: vi.fn(), set: vi.fn() }
      mockRequest.server = { app: { cache } }
      mockRequest.auth.credentials.sessionId = 'session-1'
      vi.mocked(executeConfigDrivenQuery).mockResolvedValue({
        data: {
          business: { info: { name: 'Updated Farm' } },
          customer: { info: { name: { first: 'Jane', last: 'Test' } } }
        }
      })
      const detailsConfig = {
        ...mockConfig,
        query: {
          entities: [
            { name: 'business', variableName: 'sbi', variableSource: 'credentials.sbi' },
            { name: 'customer', variableName: 'crn', variableSource: 'credentials.crn' }
          ]
        }
      }

      await controller.fetchAndProcessData(mockRequest, detailsConfig)

      const names = { organisationName: 'Updated Farm', first: 'Jane', last: 'Test' }
      for (const [field, value] of Object.entries(names)) {
        expect(cache.set).toHaveBeenCalledWith(`account-bar:session-1:SBI123456:9000000603:${field}`, { value })
      }
      expect(mockRequest.app.accountBarNames).toEqual(names)
    })

    it('should build query, call API, map response, and process sections', async () => {
      const result = await controller.fetchAndProcessData(mockRequest, mockConfig)

      expect(buildGraphQLQuery).toHaveBeenCalledWith(mockConfig.query, mockRequest)
      expect(executeConfigDrivenQuery).toHaveBeenCalledWith(mockRequest, 'query { business { name } }', {
        toleratedPaths: ['countyParishHoldings']
      })
      expect(mapResponse).toHaveBeenCalledWith(mockConfig.responseMapping, mockApiResponse)
      expect(processSections).toHaveBeenCalledWith(mockConfig.displaySections, mockMappedData, mockRequest)

      expect(result).toEqual({
        sections: mockSections,
        mappedData: mockMappedData
      })
    })

    it('should propagate errors from executeConfigDrivenQuery', async () => {
      const error = new Error('Query execution failed')
      vi.mocked(executeConfigDrivenQuery).mockRejectedValue(error)

      await expect(controller.fetchAndProcessData(mockRequest, mockConfig)).rejects.toThrow('Query execution failed')
    })

    it('should continue processing when response contains only tolerated GraphQL errors', async () => {
      const partialResponse = {
        data: {
          business: { name: 'Test Business' },
          customer: { name: { first: 'John', last: 'Doe' } }
        },
        errors: [{ message: 'Forbidden', path: ['business', 'countyParishHoldings'] }]
      }
      vi.mocked(executeConfigDrivenQuery).mockResolvedValue(partialResponse)

      const result = await controller.fetchAndProcessData(mockRequest, mockConfig)

      expect(log).not.toHaveBeenCalledWith(
        LogCodes.SYSTEM.CONSOLIDATED_VIEW_PARTIAL_SUCCESS,
        expect.anything(),
        mockRequest
      )
      expect(mapResponse).toHaveBeenCalledWith(mockConfig.responseMapping, partialResponse)
      expect(result).toEqual({ sections: mockSections, mappedData: mockMappedData })
    })

    it('should use toleratedFailurePaths from detailsConfig if present', async () => {
      const configWithToleratedPaths = {
        ...mockConfig,
        toleratedFailurePaths: ['customPath']
      }
      vi.mocked(executeConfigDrivenQuery).mockResolvedValue({
        errors: [{ message: 'Error' }]
      })

      await controller.fetchAndProcessData(mockRequest, configWithToleratedPaths)

      expect(executeConfigDrivenQuery).toHaveBeenCalledWith(mockRequest, expect.any(String), {
        toleratedPaths: ['customPath']
      })
    })
  })

  describe('ensureUpdateDetailsPage', () => {
    it('should inject update-details terminal page into model.pages', () => {
      controller.ensureUpdateDetailsPage()
      expect(mockModel.pages.some((p) => p.path === '/update-details')).toBe(true)
    })

    it('should inject update-details page def into model.def.pages', () => {
      controller.ensureUpdateDetailsPage()
      expect(mockModel.def.pages.some((p) => p.path === '/update-details')).toBe(true)
    })

    it('should insert update-details immediately after check-details in model.pages', async () => {
      // Use a fresh model so the constructor microtask hasn't injected yet
      const freshModel = {
        ...mockModel,
        lists: [],
        pages: [],
        pageMap: new Map(),
        conditions: {},
        def: { ...mockModel.def, pages: [] }
      }
      const freshController = new CheckDetailsController(freshModel, mockPageDef)
      // Add a status page after check-details to simulate the engine's auto-added status page
      const statusPage = { path: '/status' }
      freshModel.pages.push(freshController)
      freshModel.pages.push(statusPage)

      freshController.ensureUpdateDetailsPage()

      const pages = freshModel.pages
      const checkDetailsIndex = pages.indexOf(freshController)
      const updateDetailsIndex = pages.findIndex((p) => p.path === '/update-details')
      expect(updateDetailsIndex).toBe(checkDetailsIndex + 1)
      // Status page should still be after update-details
      expect(pages.indexOf(statusPage)).toBe(updateDetailsIndex + 1)
    })

    it('should inject update-details when sfd.enabled is true', () => {
      vi.mocked(config.get).mockImplementation((key) => {
        if (key === 'externalLinks.sfd.enabled') {
          return true
        }
        return undefined
      })

      const sfdModel = {
        ...mockModel,
        lists: [],
        pages: [],
        pageMap: new Map(),
        conditions: {},
        def: { ...mockModel.def, pages: [] }
      }
      const sfdController = new CheckDetailsController(sfdModel, mockPageDef)
      sfdModel.pages.push(sfdController)

      sfdController.ensureUpdateDetailsPage()

      expect(sfdModel.pages.some((page) => page.path === '/update-details')).toBe(true)
      expect(sfdModel.def.pages.some((page) => page.path === '/update-details')).toBe(true)
    })

    it('should not inject update-details twice if called multiple times', () => {
      controller.ensureUpdateDetailsPage()
      controller.ensureUpdateDetailsPage()
      const count = mockModel.pages.filter((p) => p.path === '/update-details').length
      expect(count).toBe(1)
    })

    it('should register detailsNotConfirmed condition in model.conditions', () => {
      controller.ensureUpdateDetailsPage()
      expect(mockModel.conditions['detailsNotConfirmed']).toBeDefined()
      expect(mockModel.conditions['detailsNotConfirmed'].fn({ detailsConfirmed: false })).toBe(true)
      expect(mockModel.conditions['detailsNotConfirmed'].fn({ detailsConfirmed: true })).toBe(false)
    })

    it('should set condition on the injected update-details controller', () => {
      controller.ensureUpdateDetailsPage()
      const updateDetailsController = mockModel.pages.find((p) => p.path === '/update-details')
      expect(updateDetailsController.condition).toBe(mockModel.conditions['detailsNotConfirmed'])
    })

    it('should set condition name on the injected update-details page def', () => {
      controller.ensureUpdateDetailsPage()
      const updateDetailsPageDef = mockModel.def.pages.find((p) => p.path === '/update-details')
      expect(updateDetailsPageDef.condition).toBe('detailsNotConfirmed')
    })

    it('should log CHECK_DETAILS_TERMINAL_PAGE_INJECTED when page is injected', () => {
      controller.ensureUpdateDetailsPage()
      expect(log).toHaveBeenCalledWith(LogCodes.SYSTEM.CHECK_DETAILS_TERMINAL_PAGE_INJECTED, {})
    })

    it('should not log CHECK_DETAILS_TERMINAL_PAGE_INJECTED when page is already present', () => {
      controller.ensureUpdateDetailsPage()
      vi.mocked(log).mockClear()
      controller.ensureUpdateDetailsPage()
      expect(log).not.toHaveBeenCalledWith(LogCodes.SYSTEM.CHECK_DETAILS_TERMINAL_PAGE_INJECTED, {})
    })

    it('should log PAGES_NOT_INITIALISED and return early when model.pages is empty', () => {
      const emptyPagesModel = {
        ...mockModel,
        lists: [],
        pages: [],
        pageMap: new Map(),
        conditions: {},
        def: { ...mockModel.def, pages: [], metadata: { grantCode: 'TEST' } }
      }
      const emptyPagesController = new CheckDetailsController(emptyPagesModel, mockPageDef)
      // pages is still empty (microtask hasn't fired), so ensureUpdateDetailsPage should warn and bail
      vi.mocked(log).mockClear()
      emptyPagesController.ensureUpdateDetailsPage()

      expect(log).toHaveBeenCalledWith(LogCodes.SYSTEM.PAGES_NOT_INITIALISED, { grantCode: 'TEST' })
      expect(emptyPagesModel.pages.some((p) => p.path === '/update-details')).toBe(false)
    })

    it('should call ensureUpdateDetailsPage via queueMicrotask after construction', async () => {
      const freshModel = {
        ...mockModel,
        lists: [],
        pages: [],
        pageMap: new Map(),
        conditions: {},
        def: { ...mockModel.def, pages: [] }
      }
      const controller = new CheckDetailsController(freshModel, mockPageDef)
      // Simulate FormModel adding the controller to pages synchronously after construction,
      // before the queued microtask fires — this is the timing assumption ensureUpdateDetailsPage relies on.
      freshModel.pages.push(controller)
      expect(freshModel.pages.some((p) => p.path === '/update-details')).toBe(false)
      await Promise.resolve()
      expect(freshModel.pages.some((p) => p.path === '/update-details')).toBe(true)
    })
  })

  describe('handleError', () => {
    it('logs a handled DAL failure once with its upstream status and renders the retry message', () => {
      const error = new ConsolidatedViewError({
        message: 'Customer not found',
        status: 502,
        statusCode: 200,
        source: 'makeConsolidatedViewRequest',
        reason: 'graphql_errors'
      })
      vi.mocked(log).mockClear()

      const result = controller.handleError(error, {}, mockH, mockRequest)

      expect(log).toHaveBeenCalledExactlyOnceWith(
        error.logCode,
        expect.objectContaining({ statusCode: 200, errorMessage: 'Customer not found' }),
        mockRequest
      )
      expect(mockH.view).toHaveBeenCalledWith('check-details', {
        error: {
          titleText: 'There is a problem',
          errorList: [{ text: 'Unable to retrieve your details. Please try again later.', href: '' }]
        }
      })
      expect(result).toBe('mocked-view')
    })

    it('should log error and return error view model', () => {
      const error = new Error('Test error message')
      const baseViewModel = { serviceName: 'Test Service', serviceUrl: '/test' }

      const result = controller.handleError(error, baseViewModel, mockH, mockRequest)

      expect(log).toHaveBeenCalledWith(
        { ...LogCodes.SYSTEM.EXTERNAL_API_ERROR, error },
        { endpoint: 'ConsolidatedView', errorMessage: 'Test error message' },
        mockRequest
      )
      expect(mockH.view).toHaveBeenCalledWith('check-details', {
        serviceName: 'Test Service',
        serviceUrl: '/test',
        error: {
          titleText: 'There is a problem',
          errorList: [{ text: 'Unable to retrieve your details. Please try again later.', href: '' }]
        }
      })
      expect(result).toBe('mocked-view')
    })
  })
})

describe('UpdateDetailsPageController', () => {
  let updateController
  let mockModel
  let mockRequest
  let mockH

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(config.get).mockImplementation((key) => {
      if (key === 'externalLinks.sfd.enabled') {
        return false
      }
      if (key === 'externalLinks.sfd.updateUrl') {
        return 'http://localhost:3000/sfd/update-sbi'
      }
      return undefined
    })

    mockModel = {
      basePath: '/test-form',
      lists: [],
      pages: [],
      pageMap: new Map(),
      def: {
        pages: [],
        metadata: {}
      }
    }

    const updateDetailsPageDef = {
      title: 'Update your details',
      path: '/update-details',
      controller: 'SomeTerminalController',
      components: []
    }

    updateController = new UpdateDetailsPageController(mockModel, updateDetailsPageDef)

    mockRequest = {
      params: { slug: 'test-form' },
      auth: {
        credentials: {
          currentRelationshipId: 'REL123'
        }
      }
    }

    mockH = {
      view: vi.fn().mockReturnValue('mocked-view'),
      redirect: vi.fn().mockReturnValue('mocked-redirect')
    }
  })

  describe('getRelevantPath', () => {
    it('should keep the pending update-details GET relevant when the ordinary journey stops at check-details', () => {
      const context = {
        state: { checkDetailsChangesPending: true },
        paths: ['/start', '/check-details']
      }

      expect(updateController.getRelevantPath(mockRequest, context)).toBe('/update-details')
    })

    it.each([undefined, false])(
      'should delegate to the inherited relevance result when pending state is %s',
      (pending) => {
        const context = {
          state: { checkDetailsChangesPending: pending },
          paths: ['/start', '/check-details']
        }
        const inheritedGetRelevantPath = vi.spyOn(TerminalPageController.prototype, 'getRelevantPath')

        expect(updateController.getRelevantPath(mockRequest, context)).toBe('/check-details')
        expect(inheritedGetRelevantPath).toHaveBeenCalledWith(mockRequest, context)
        inheritedGetRelevantPath.mockRestore()
      }
    )
  })

  describe('getSfdUpdateUrl', () => {
    it.each([
      ['HTTP', 'http://localhost:3000/sfd/update-sbi'],
      ['HTTPS', 'https://sfd.example/update']
    ])('should accept an %s update URL', (_protocol, updateUrl) => {
      vi.mocked(config.get).mockImplementation((key) => {
        if (key === 'externalLinks.sfd.enabled') {
          return true
        }
        if (key === 'externalLinks.sfd.updateUrl') {
          return updateUrl
        }
        return undefined
      })

      expect(updateController.getSfdUpdateUrl(mockRequest)).toBe(`${updateUrl}?ssoOrgId=REL123`)
    })

    it('caches the configured update URL for subsequent calls', () => {
      vi.mocked(config.get).mockImplementation((key) => {
        if (key === 'externalLinks.sfd.enabled') {
          return true
        }
        if (key === 'externalLinks.sfd.updateUrl') {
          return ' http://localhost:3000/sfd/update-sbi '
        }
        return undefined
      })

      expect(updateController.getSfdUpdateUrl(mockRequest)).toBe('http://localhost:3000/sfd/update-sbi?ssoOrgId=REL123')
      expect(updateController.getSfdUpdateUrl(mockRequest)).toBe('http://localhost:3000/sfd/update-sbi?ssoOrgId=REL123')
      expect(vi.mocked(config.get).mock.calls.filter(([key]) => key === 'externalLinks.sfd.updateUrl')).toHaveLength(1)
    })
  })

  describe('makeGetRouteHandler', () => {
    it('should render incorrect-details view with the model definition metadata', async () => {
      mockModel.def.name = 'Test Form'
      mockModel.def.metadata = {
        incorrectDetailsContent: { heading: 'Update needed' },
        supportEmail: 'support@example.com'
      }

      const handler = updateController.makeGetRouteHandler()
      const result = await handler(mockRequest, mockContext, mockH)
      expect(mockH.view).toHaveBeenCalledWith('incorrect-details', {
        pageTitle: 'Update your details',
        serviceName: 'Test Form',
        serviceUrl: '/test-form',
        backLink: { href: '/test-form/check-details' },
        incorrectDetailsContent: { heading: 'Update needed' },
        supportEmail: 'support@example.com'
      })
      expect(result).toBe('mocked-view')
    })

    it('should render incorrect-details view with model metadata for backend-sourced forms', async () => {
      mockModel.def.name = 'Woodland management plan'
      mockModel.def.metadata = {
        incorrectDetailsContent: {
          heading: 'Update your details',
          paragraphs: ['Make sure your details are correct before you apply.'],
          showRpaSupport: false
        },
        supportEmail: 'woodland@example.com'
      }
      const handler = updateController.makeGetRouteHandler()
      await handler(mockRequest, mockContext, mockH)

      expect(mockH.view).toHaveBeenCalledWith('incorrect-details', {
        pageTitle: 'Update your details',
        serviceName: 'Woodland management plan',
        serviceUrl: '/test-form',
        backLink: { href: '/test-form/check-details' },
        incorrectDetailsContent: {
          heading: 'Update your details',
          paragraphs: ['Make sure your details are correct before you apply.'],
          showRpaSupport: false
        },
        supportEmail: 'woodland@example.com'
      })
    })

    it('should pass null for missing metadata fields', async () => {
      mockModel.def.name = 'Test Form'

      const handler = updateController.makeGetRouteHandler()
      await handler(mockRequest, mockContext, mockH)

      expect(mockH.view).toHaveBeenCalledWith(
        'incorrect-details',
        expect.objectContaining({
          incorrectDetailsContent: null,
          supportEmail: null
        })
      )
    })

    it('should redirect straight to the SFD URL with ssoOrgId when enabled, without rendering a view', async () => {
      vi.mocked(config.get).mockImplementation((key) => {
        if (key === 'externalLinks.sfd.enabled') {
          return true
        }
        if (key === 'externalLinks.sfd.updateUrl') {
          return 'https://sfd.example/update?ssoOrgId=OLD&source=grants'
        }
        return undefined
      })
      mockModel.def.name = 'Test Form'
      mockModel.def.metadata = {
        incorrectDetailsContent: { heading: 'This content must not be rendered' },
        supportEmail: 'support@example.com'
      }
      mockRequest.auth.isAuthenticated = true
      Object.assign(mockRequest.auth.credentials, { sessionId: 'session-1', sbi: '800000001', crn: '900000001' })
      mockRequest.app = { accountBarNames: { first: 'John', last: 'Smith', organisationName: 'Original Farm' } }
      const events = []
      const cache = {
        drop: vi.fn(async () => {
          await Promise.resolve()
          events.push('cleared')
        })
      }
      mockH.redirect.mockImplementation(() => {
        events.push('redirected')
        return 'mocked-redirect'
      })
      mockRequest.server = { app: { cache } }

      const result = await updateController.makeGetRouteHandler()(mockRequest, mockContext, mockH)

      const redirectUrl = new URL(mockH.redirect.mock.calls[0][0])
      expect(redirectUrl.searchParams.get('source')).toBe('grants')
      expect(redirectUrl.searchParams.getAll('ssoOrgId')).toEqual(['REL123'])
      expect(mockH.view).not.toHaveBeenCalled()
      for (const field of ['organisationName', 'first', 'last']) {
        expect(cache.drop).toHaveBeenCalledWith(`account-bar:session-1:800000001:900000001:${field}`)
      }
      expect(events).toEqual(['cleared', 'cleared', 'cleared', 'redirected'])
      expect(mockRequest.app).not.toHaveProperty('accountBarNames')
      expect(result).toBe('mocked-redirect')
    })

    it.each([
      ['missing', ''],
      ['malformed', 'not-a-valid-url'],
      ['JavaScript', 'javascript:alert(1)'],
      ['data', 'data:text/plain,not-allowed'],
      ['FTP', 'ftp://sfd.example/update'],
      ['mailto', 'mailto:support@example.com']
    ])('should omit the SFD redirect when the update URL is %s', async (_description, updateUrl) => {
      vi.mocked(config.get).mockImplementation((key) => {
        if (key === 'externalLinks.sfd.enabled') {
          return true
        }
        if (key === 'externalLinks.sfd.updateUrl') {
          return updateUrl
        }
        return undefined
      })
      mockModel.def.name = 'Test Form'

      await updateController.makeGetRouteHandler()(mockRequest, mockContext, mockH)

      expect(mockH.view).toHaveBeenCalledWith(
        'incorrect-details',
        expect.objectContaining({
          backLink: { href: '/test-form/check-details' }
        })
      )
      expect(mockH.redirect).not.toHaveBeenCalled()
      expect(log).toHaveBeenCalledWith(LogCodes.SYSTEM.SFD_UPDATE_URL_MISSING_ON_REDIRECT, { updateUrl }, mockRequest)
    })
  })
})
