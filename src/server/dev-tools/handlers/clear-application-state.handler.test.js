import { beforeEach, describe, expect, it, vi } from 'vitest'
import { clearApplicationStateHandler } from './clear-application-state.handler.js'
import { getFormsCacheService } from '../../common/helpers/forms-cache/forms-cache.js'

import { resolveFormDefinition } from '../utils/index.js'
import { clearSavedStateFromApiByContext } from '~/src/server/common/helpers/state/fetch-saved-state-helper.js'
import { mintLockToken } from '~/src/server/common/helpers/lock/lock-token.js'
import { log } from '../../common/helpers/logging/log.js'
import { YarKeys } from '~/src/server/common/constants/session-keys.js'
import { clearParcelCache } from '~/src/server/land-grants/services/parcel-cache.js'

vi.mock('../../common/helpers/forms-cache/forms-cache.js', () => ({
  getFormsCacheService: vi.fn()
}))

vi.mock('../utils/index.js', () => ({
  resolveFormDefinition: vi.fn()
}))

vi.mock('~/src/server/common/helpers/state/fetch-saved-state-helper.js', () => ({
  clearSavedStateFromApiByContext: vi.fn()
}))

vi.mock('~/src/server/common/helpers/lock/lock-token.js', () => ({
  mintLockToken: vi.fn().mockReturnValue('mock-lock-token')
}))

vi.mock('~/src/server/land-grants/services/parcel-cache.js', () => ({
  clearParcelCache: vi.fn()
}))

vi.mock('../../common/helpers/logging/log.js', () => ({
  log: vi.fn(),
  LogCodes: { SYSTEM: { SERVER_ERROR: 'SERVER_ERROR' } }
}))

describe('clearApplicationStateHandler', () => {
  let mockRequest
  let mockGetFormService
  let mockFormService
  let mockH
  let mockCacheService

  beforeEach(() => {
    vi.clearAllMocks()

    mockCacheService = {
      _Key: vi.fn().mockReturnValue('test-session-key'),
      clearState: vi.fn().mockResolvedValue(undefined),
      resetStage: vi.fn().mockResolvedValue('ABC-DEF-234-K8M')
    }

    getFormsCacheService.mockReturnValue(mockCacheService)

    mockFormService = vi.fn()
    mockGetFormService = vi.fn().mockReturnValue(mockFormService)
    mockRequest = {
      params: {},
      server: { methods: { getFormService: mockGetFormService } },
      app: { model: {} },
      logger: { warn: vi.fn() }
    }

    mockH = {
      redirect: vi.fn((url) => ({ redirect: url }))
    }
  })

  describe('when a stage reference is resolved', () => {
    beforeEach(() => {
      mockRequest.params.slug = 'my-application'
      mockRequest.app.stageReference = 'ABC-DEF-234-K7M'
    })

    it('clears the stage and redirects to the new stage reference', async () => {
      const result = await clearApplicationStateHandler(mockRequest, mockH)

      expect(mockCacheService.resetStage).toHaveBeenCalledWith(mockRequest, 'ABC-DEF-234-K7M')
      expect(mockCacheService.clearState).not.toHaveBeenCalled()
      expect(result).toEqual({ redirect: '/my-application?stageRef=ABC-DEF-234-K8M' })
    })

    it('propagates a failure to clear the stage without redirecting', async () => {
      const error = new Error('Stage reset failed')
      mockCacheService.resetStage.mockRejectedValue(error)

      await expect(clearApplicationStateHandler(mockRequest, mockH)).rejects.toBe(error)
      expect(mockH.redirect).not.toHaveBeenCalled()
    })
  })

  describe('when slug is provided', () => {
    it('should clear state and redirect to slug path', async () => {
      mockRequest.params.slug = 'my-application'

      const result = await clearApplicationStateHandler(mockRequest, mockH)

      expect(getFormsCacheService).toHaveBeenCalledWith(mockRequest.server)
      expect(mockCacheService.clearState).toHaveBeenCalledWith(mockRequest, true)
      expect(mockH.redirect).toHaveBeenCalledWith('/my-application')
      expect(result).toEqual({ redirect: '/my-application' })
    })

    it("should clear the signed-in SBI's cached parcels", async () => {
      mockRequest.params.slug = 'my-application'
      mockRequest.auth = { credentials: { sbi: '123456789' } }

      await clearApplicationStateHandler(mockRequest, mockH)

      expect(clearParcelCache).toHaveBeenCalledWith('123456789')
    })

    it('should handle different slug values', async () => {
      const slugs = ['test', 'another-slug', '123', 'application-form']

      for (const slug of slugs) {
        vi.clearAllMocks()
        mockRequest.params.slug = slug

        await clearApplicationStateHandler(mockRequest, mockH)

        expect(mockCacheService.clearState).toHaveBeenCalledWith(mockRequest, true)
        expect(mockH.redirect).toHaveBeenCalledWith(`/${slug}`)
      }
    })

    it('forgets the deleted application ref so the redirect is not re-scoped to it', async () => {
      mockRequest.params.slug = 'my-application'
      mockRequest.query = { ref: 'REF-1', other: 'kept' }
      mockRequest.app.referenceNumber = 'REF-1'

      await clearApplicationStateHandler(mockRequest, mockH)

      expect(mockRequest.app.referenceNumber).toBeUndefined()
      expect(mockRequest.query).toEqual({ other: 'kept' })
      expect(mockH.redirect).toHaveBeenCalledWith('/my-application')
    })

    it('should pass correct parameters to clearState', async () => {
      mockRequest.params.slug = 'test-slug'

      await clearApplicationStateHandler(mockRequest, mockH)

      expect(mockCacheService.clearState).toHaveBeenCalledTimes(1)
      expect(mockCacheService.clearState).toHaveBeenCalledWith(mockRequest, true)
    })

    it('should log error and still redirect when clearState fails', async () => {
      mockRequest.params.slug = 'test-slug'
      mockCacheService.clearState.mockRejectedValue(new Error('Cache clear failed'))

      const result = await clearApplicationStateHandler(mockRequest, mockH)

      expect(log).toHaveBeenCalledWith(
        'SERVER_ERROR',
        expect.objectContaining({ errorMessage: expect.stringContaining('Cache clear failed') }),
        mockRequest
      )
      expect(mockH.redirect).toHaveBeenCalledWith('/test-slug')
      expect(result).toEqual({ redirect: '/test-slug' })
    })
  })

  describe('when slug is not provided', () => {
    it('should not clear state when params.slug is undefined', async () => {
      mockRequest.params.slug = undefined

      const result = await clearApplicationStateHandler(mockRequest, mockH)

      expect(getFormsCacheService).not.toHaveBeenCalled()
      expect(mockCacheService.clearState).not.toHaveBeenCalled()
      expect(mockH.redirect).toHaveBeenCalledWith('/')
      expect(result).toEqual({ redirect: '/' })
    })

    it('should not clear state when params.slug is empty string', async () => {
      mockRequest.params.slug = ''

      const result = await clearApplicationStateHandler(mockRequest, mockH)

      expect(getFormsCacheService).not.toHaveBeenCalled()
      expect(mockCacheService.clearState).not.toHaveBeenCalled()
      expect(mockH.redirect).toHaveBeenCalledWith('/')
      expect(result).toEqual({ redirect: '/' })
    })

    it('should not clear state when params is undefined', async () => {
      mockRequest.params = undefined

      const result = await clearApplicationStateHandler(mockRequest, mockH)

      expect(getFormsCacheService).not.toHaveBeenCalled()
      expect(mockCacheService.clearState).not.toHaveBeenCalled()
      expect(mockH.redirect).toHaveBeenCalledWith('/')
      expect(result).toEqual({ redirect: '/' })
    })

    it('should not clear state when params is null', async () => {
      mockRequest.params = null

      const result = await clearApplicationStateHandler(mockRequest, mockH)

      expect(getFormsCacheService).not.toHaveBeenCalled()
      expect(mockCacheService.clearState).not.toHaveBeenCalled()
      expect(mockH.redirect).toHaveBeenCalledWith('/')
      expect(result).toEqual({ redirect: '/' })
    })
  })

  describe('when no slug is provided', () => {
    beforeEach(() => {
      mockRequest.params.slug = undefined
      mockRequest.auth = { credentials: { sbi: '123456789', contactId: 'contact-123' } }
      mockRequest.yar = {
        get: vi.fn().mockReturnValue({ grantCode: 'farm-payments', grantVersion: '2.0.0' }),
        clear: vi.fn()
      }
      clearSavedStateFromApiByContext.mockResolvedValue(undefined)
    })

    it('should call clearSavedStateFromApiByContext with grantCode and grantVersion from yar', async () => {
      await clearApplicationStateHandler(mockRequest, mockH)

      expect(mintLockToken).toHaveBeenCalledWith({
        userId: 'contact-123',
        sbi: '123456789',
        grantCode: 'farm-payments',
        grantVersion: '2.0.0'
      })
      expect(clearSavedStateFromApiByContext).toHaveBeenCalledWith({
        sbi: '123456789',
        grantCode: 'farm-payments',
        grantVersion: '2.0.0',
        lockToken: 'mock-lock-token',
        applicationRef: undefined
      })
    })

    it('scopes the clear to the application the user left the journey from when the context names one', async () => {
      mockRequest.yar.get.mockReturnValue({
        grantCode: 'farm-payments',
        grantVersion: '2.0.0',
        applicationRef: 'REF-1'
      })

      await clearApplicationStateHandler(mockRequest, mockH)

      expect(clearSavedStateFromApiByContext).toHaveBeenCalledWith({
        sbi: '123456789',
        grantCode: 'farm-payments',
        grantVersion: '2.0.0',
        lockToken: 'mock-lock-token',
        applicationRef: 'REF-1'
      })
    })

    it('prefers the ref on the URL over the shared session context, which another tab may have overwritten', async () => {
      mockRequest.query = { ref: 'REF-A' }
      mockRequest.yar.get.mockReturnValue({
        grantCode: 'farm-payments',
        grantVersion: '2.0.0',
        applicationRef: 'REF-B'
      })

      await clearApplicationStateHandler(mockRequest, mockH)

      expect(clearSavedStateFromApiByContext).toHaveBeenCalledWith(expect.objectContaining({ applicationRef: 'REF-A' }))
    })

    it('should clear GRANT_APPLICATION_CONTEXT from yar after successful clear', async () => {
      await clearApplicationStateHandler(mockRequest, mockH)

      expect(mockRequest.yar.clear).toHaveBeenCalledWith(YarKeys.GRANT_APPLICATION_CONTEXT)
    })

    it('should not clear yar when clearSavedStateFromApiByContext fails', async () => {
      clearSavedStateFromApiByContext.mockRejectedValue(new Error('API error'))

      await clearApplicationStateHandler(mockRequest, mockH)

      expect(mockRequest.yar.clear).not.toHaveBeenCalled()
    })

    it('should not call clearSavedStateFromApiByContext when grantVersion is not set in yar', async () => {
      mockRequest.yar = { get: vi.fn().mockReturnValue({ grantCode: 'farm-payments' }), clear: vi.fn() }

      await clearApplicationStateHandler(mockRequest, mockH)

      expect(clearSavedStateFromApiByContext).not.toHaveBeenCalled()
    })

    it('should not call clearSavedStateFromApiByContext when sbi is missing from credentials', async () => {
      mockRequest.auth = { credentials: { contactId: 'contact-123' } }

      await clearApplicationStateHandler(mockRequest, mockH)

      expect(clearSavedStateFromApiByContext).not.toHaveBeenCalled()
    })

    it('should not call clearSavedStateFromApiByContext when auth is absent', async () => {
      mockRequest.auth = undefined

      await clearApplicationStateHandler(mockRequest, mockH)

      expect(clearSavedStateFromApiByContext).not.toHaveBeenCalled()
    })

    it('should not call clearSavedStateFromApiByContext when contactId is absent', async () => {
      mockRequest.auth = { credentials: { sbi: '123456789' } }

      await clearApplicationStateHandler(mockRequest, mockH)

      expect(clearSavedStateFromApiByContext).not.toHaveBeenCalled()
    })

    it('should not call clearSavedStateFromApiByContext when grantCode is not set in yar', async () => {
      mockRequest.yar = { get: vi.fn().mockReturnValue({ grantVersion: '2.0.0' }), clear: vi.fn() }

      await clearApplicationStateHandler(mockRequest, mockH)

      expect(clearSavedStateFromApiByContext).not.toHaveBeenCalled()
    })

    it('should redirect to / by default', async () => {
      const result = await clearApplicationStateHandler(mockRequest, mockH)

      expect(mockH.redirect).toHaveBeenCalledWith('/')
      expect(result).toEqual({ redirect: '/' })
    })
  })

  describe('edge cases', () => {
    it('should handle slug with special characters', async () => {
      mockRequest.params.slug = 'my-app-123'

      await clearApplicationStateHandler(mockRequest, mockH)

      expect(mockCacheService.clearState).toHaveBeenCalledWith(mockRequest, true)
      expect(mockH.redirect).toHaveBeenCalledWith('/my-app-123')
    })

    it('should handle slug with url-encoded characters', async () => {
      mockRequest.params.slug = 'my%20app'

      await clearApplicationStateHandler(mockRequest, mockH)

      expect(mockCacheService.clearState).toHaveBeenCalledWith(mockRequest, true)
      expect(mockH.redirect).toHaveBeenCalledWith('/my%20app')
    })

    it('should await clearState before redirecting', async () => {
      mockRequest.params.slug = 'test'
      const callOrder = []

      mockCacheService.clearState.mockImplementation(async () => {
        callOrder.push('clearState')
      })

      mockH.redirect.mockImplementation((url) => {
        callOrder.push('redirect')
        return { redirect: url }
      })

      await clearApplicationStateHandler(mockRequest, mockH)

      expect(callOrder).toEqual(['clearState', 'redirect'])
    })
  })

  describe('when request.app.model is not set', () => {
    beforeEach(() => {
      mockRequest.app = {}
      mockRequest.params.slug = 'test-slug'
    })

    it('should set the model from the resolved definition when model is not set', async () => {
      const mockDefinition = { pages: [] }
      resolveFormDefinition.mockResolvedValue(mockDefinition)

      await clearApplicationStateHandler(mockRequest, mockH)

      expect(resolveFormDefinition).toHaveBeenCalledWith(mockRequest)
      expect(mockRequest.app.model).toEqual({ def: mockDefinition })
    })

    it('should leave the model unset when no definition resolves', async () => {
      resolveFormDefinition.mockResolvedValue(null)

      await clearApplicationStateHandler(mockRequest, mockH)

      expect(resolveFormDefinition).toHaveBeenCalledWith(mockRequest)
      expect(mockRequest.app.model).toBeUndefined()
    })

    it('should still clear state and redirect even when form is not found', async () => {
      resolveFormDefinition.mockResolvedValue(null)

      const result = await clearApplicationStateHandler(mockRequest, mockH)

      expect(mockCacheService.clearState).toHaveBeenCalledWith(mockRequest, true)
      expect(mockH.redirect).toHaveBeenCalledWith('/test-slug')
      expect(result).toEqual({ redirect: '/test-slug' })
    })
  })

  describe('when request.app.model is already set', () => {
    it('should skip definition resolution when model is already present', async () => {
      mockRequest.params.slug = 'test-slug'
      mockRequest.app.model = { def: { pages: [] } }

      await clearApplicationStateHandler(mockRequest, mockH)

      expect(resolveFormDefinition).not.toHaveBeenCalled()
    })
  })

  describe('getFormsCacheService integration', () => {
    it('should call getFormsCacheService with correct server instance', async () => {
      const mockServer = { name: 'test-server', app: { formsService: { getFormDefinitionBySlug: vi.fn() } } }
      mockRequest.server = mockServer
      mockRequest.params.slug = 'test'

      await clearApplicationStateHandler(mockRequest, mockH)

      expect(getFormsCacheService).toHaveBeenCalledWith(mockServer)
      expect(getFormsCacheService).toHaveBeenCalledTimes(1)
    })

    it('should use the cache service returned by getFormsCacheService', async () => {
      const customCacheService = {
        clearState: vi.fn().mockResolvedValue(undefined)
      }
      getFormsCacheService.mockReturnValue(customCacheService)
      mockRequest.params.slug = 'test'

      await clearApplicationStateHandler(mockRequest, mockH)

      expect(customCacheService.clearState).toHaveBeenCalled()
      expect(mockCacheService.clearState).not.toHaveBeenCalled()
    })
  })
})
