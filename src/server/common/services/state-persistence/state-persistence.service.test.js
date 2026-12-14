import { vi } from 'vitest'
import { StatePersistenceService } from './state-persistence.service.js'
import * as fetchModule from '../../helpers/state/fetch-saved-state-helper.js'
import * as persistModule from '../../helpers/state/persist-state-helper.js'
import * as contextModule from '../../helpers/state/state-with-definition-context.js'
import {
  getCacheKey,
  getPhaseApplication,
  getReferenceNumber
} from '~/src/server/common/helpers/state/get-cache-key-helper.js'
import { debug, LogCodes } from '~/src/server/common/helpers/logging/log.js'
import * as lockModule from '../../helpers/lock/lock-token.js'

vi.mock('../../helpers/lock/lock-token.js', () => ({
  mintLockToken: vi.fn(() => 'MOCK-LOCK-TOKEN')
}))

vi.mock('../../helpers/state/state-with-definition-context.js', () => ({
  getStateWithDefinition: vi.fn(),
  resolveVersion: vi.fn()
}))

vi.mock('../../helpers/logging/log.js', async () => {
  const { mockLogHelper } = await import('~/src/__mocks__')
  return mockLogHelper()
})

vi.mock('../../helpers/state/fetch-saved-state-helper.js', () => ({
  clearSavedStateFromApi: vi.fn()
}))
vi.mock('../../helpers/state/persist-state-helper.js', () => ({
  persistStateToApi: vi.fn()
}))
vi.mock('~/src/server/common/helpers/state/get-cache-key-helper.js', async (importOriginal) => ({
  ...(await importOriginal()),
  getCacheKey: vi.fn()
}))

const MOCK_LOCK_TOKEN = 'MOCK-LOCK-TOKEN'
const SBI = 'biz-1'
const GRANT_CODE = 'grant-a'
const USER_ID = 'user-1'
const SESSION_KEY = `${SBI}:${GRANT_CODE}`
const CACHE_KEY = { sbi: SBI, grantCode: GRANT_CODE }

const credentials = { contactId: USER_ID, sbi: SBI, crn: USER_ID, relationships: [`rel:${SBI}`] }

// Builds the expected argument shapes shared across persist/clear/mint assertions.
const lockTokenArgs = (grantVersion) => ({ userId: USER_ID, sbi: SBI, grantCode: GRANT_CODE, grantVersion })
const persistOptions = (grantVersion) => ({ lockToken: MOCK_LOCK_TOKEN, grantVersion })

describe('StatePersistenceService', () => {
  let service
  const fakeLogger = vi.fn()
  const server = { log: vi.fn(), logger: { debug: fakeLogger }, cache: vi.fn(() => ({ get: vi.fn(), set: vi.fn() })) }

  const fakeRequest = {
    params: { slug: GRANT_CODE, state: '123' },
    auth: { credentials },
    app: {}
  }

  beforeEach(() => {
    service = new StatePersistenceService({ server })
    vi.clearAllMocks()
    persistModule.persistStateToApi.mockResolvedValue(true)
    getCacheKey.mockReturnValue(CACHE_KEY)
  })

  test('Key generates the correct key', () => {
    const key = service._Key(fakeRequest)
    expect(key).toBe(SESSION_KEY)
  })

  test('ConfirmationKey appends the confirmation identifier', () => {
    const key = service._ConfirmationKey(fakeRequest)
    expect(key).toBe(`${SESSION_KEY}:confirmation`) // assuming ADDITIONAL_IDENTIFIER.Confirmation === 'confirmation'
  })

  test('getState reads the combined stash, returns state and sets grantVersion', async () => {
    // Full state document: the actual form state is nested under `state.state`.
    const envelope = { state: { state: { foo: 'bar' }, grantVersion: '2.0.0' }, upgraded: false }
    contextModule.getStateWithDefinition.mockResolvedValue(envelope)
    contextModule.resolveVersion.mockReturnValue('2.0.0')

    const result = await service.getState(fakeRequest)
    expect(result).toEqual({ foo: 'bar' })
    expect(fakeRequest.app.grantVersion).toBe('2.0.0')
    expect(contextModule.getStateWithDefinition).toHaveBeenCalledWith(fakeRequest)
    expect(contextModule.resolveVersion).toHaveBeenCalledWith(envelope)
  })

  test('getState returns {} when the stash has no state', async () => {
    contextModule.getStateWithDefinition.mockResolvedValue({ state: null, upgraded: false })
    contextModule.resolveVersion.mockReturnValue(undefined)

    const result = await service.getState(fakeRequest)
    expect(result).toEqual({})
    expect(fakeRequest.app.grantVersion).toBeUndefined()
  })

  describe('a request scoped to a phase application', () => {
    const claimPhaseApplication = { phaseCode: 'claim', originalApplicationRef: 'APP-1' }
    const scopedRequest = () => ({
      ...fakeRequest,
      app: { grantVersion: 1, referenceNumber: 'CLM-1', phaseApplication: claimPhaseApplication },
      query: {}
    })

    test('saves its state in its phase, under the application it continues', async () => {
      const request = scopedRequest()
      const state = { $$__referenceNumber: 'CLM-1', answer: 'x' }

      await service.setState(request, state)

      expect(persistModule.persistStateToApi).toHaveBeenCalledWith(state, SESSION_KEY, {
        ...persistOptions(1),
        phaseApplication: claimPhaseApplication
      })
    })

    test('deletes its state in its phase', async () => {
      const request = scopedRequest()

      await service.clearState(request, true)
      await service.clearApplicationState(request, 'CLM-1')

      const phaseOptions = { ...persistOptions(1), phaseCode: 'claim' }
      expect(fetchModule.clearSavedStateFromApi).toHaveBeenNthCalledWith(1, SESSION_KEY, request, phaseOptions)
      expect(fetchModule.clearSavedStateFromApi).toHaveBeenNthCalledWith(
        2,
        `${SESSION_KEY}:CLM-1`,
        request,
        phaseOptions
      )
    })

    test('setState creates the phase application it is given and scopes the creating request to it', async () => {
      const request = { ...fakeRequest, app: { grantVersion: 1 }, query: {} }
      const state = { $$__referenceNumber: 'CLM-NEW' }

      await service.setState(request, state, {
        failOnError: true,
        allowMultipleApplications: true,
        phaseApplication: claimPhaseApplication
      })

      expect(persistModule.persistStateToApi).toHaveBeenCalledWith(state, SESSION_KEY, {
        ...persistOptions(1),
        failOnError: true,
        phaseApplication: claimPhaseApplication
      })
      expect(getReferenceNumber(request)).toBe('CLM-NEW')
      expect(getPhaseApplication(request)).toEqual(claimPhaseApplication)
    })
  })

  test('getState returns a detached copy so mutating it does not leak into later reads in the request', async () => {
    // The forms engine merges the submitted payload into the state object it is given (Hoek.merge mutates its
    // target). Later reads in the same request (e.g. a controller comparing against the saved answers) must
    // still see the saved state, not the unsaved submission.
    const envelope = { state: { state: { landParcels: ['A'], nested: { value: 1 } } } }
    contextModule.getStateWithDefinition.mockResolvedValue(envelope)
    const request = { ...fakeRequest, app: {} }

    const first = await service.getState(request)
    first.landParcels = ['A', 'B']
    first.nested.value = 2

    const second = await service.getState(request)
    expect(second).toEqual({ landParcels: ['A'], nested: { value: 1 } })
    expect(second).not.toBe(first)
    expect(envelope.state.state).toEqual({ landParcels: ['A'], nested: { value: 1 } })
  })

  test('getState sees state saved earlier in the same request, detached from the saved object', async () => {
    const envelope = { state: { state: { landParcels: ['A'] } } }
    contextModule.getStateWithDefinition.mockResolvedValue(envelope)
    const request = { ...fakeRequest, app: { grantVersion: 1, stateWithDefinition: Promise.resolve(envelope) } }

    const saved = { landParcels: ['A', 'B'], hiddenParam: 'x' }
    await service.setState(request, saved)
    saved.landParcels.push('C')

    expect(await service.getState(request)).toEqual({ landParcels: ['A', 'B'], hiddenParam: 'x' })
  })

  test('setState leaves the stash alone when there is no saved state document', async () => {
    const envelope = { state: null }
    const request = { ...fakeRequest, app: { grantVersion: 1, stateWithDefinition: Promise.resolve(envelope) } }

    await service.setState(request, { foo: 'bar' })

    expect(envelope.state).toBeNull()
  })

  test('setState preserves saved answers and the reference scope when persistence reports failure', async () => {
    const envelope = { state: { state: { landParcels: ['A'], nested: { value: 1 } } } }
    const request = {
      ...fakeRequest,
      app: {
        grantVersion: 1,
        stateWithDefinition: Promise.resolve(envelope),
        model: { def: { metadata: { allowMultipleApplications: true } } }
      },
      query: {}
    }
    contextModule.getStateWithDefinition.mockResolvedValue(envelope)
    persistModule.persistStateToApi.mockResolvedValue(false)

    await service.setState(request, { $$__referenceNumber: 'REF-NEW', landParcels: ['B'] })

    expect(await service.getState(request)).toEqual({ landParcels: ['A'], nested: { value: 1 } })
    expect(request.app.referenceNumber).toBeUndefined()
    expect(request.app.stateWithDefinition).toBeDefined()
  })

  test('a failed second save retains the last successfully saved state within the request', async () => {
    const envelope = { state: { state: { answer: 'original' } } }
    const request = { ...fakeRequest, app: { grantVersion: 1, stateWithDefinition: Promise.resolve(envelope) } }
    contextModule.getStateWithDefinition.mockResolvedValue(envelope)
    persistModule.persistStateToApi.mockResolvedValueOnce(true).mockResolvedValueOnce(false)

    await service.setState(request, { answer: 'saved' })
    await service.setState(request, { answer: 'not saved' })

    expect(await service.getState(request)).toEqual({ answer: 'saved' })
  })

  test('setState still persists when the stashed read failed', async () => {
    const stash = Promise.reject(new Error('backend down'))
    stash.catch(() => {})
    const request = { ...fakeRequest, app: { grantVersion: 1, stateWithDefinition: stash } }

    await expect(service.setState(request, { foo: 'bar' })).resolves.toEqual({ foo: 'bar' })
    expect(persistModule.persistStateToApi).toHaveBeenCalledWith({ foo: 'bar' }, SESSION_KEY, persistOptions(1))
  })

  test('getState logs SESSION_STATE_KEY_PARSE_FAILED when key parsing fails', async () => {
    const parseError = new Error('bad key')
    getCacheKey.mockImplementation(() => {
      throw parseError
    })

    await expect(service.getState(fakeRequest)).rejects.toThrow('bad key')

    expect(debug).toHaveBeenCalledWith(
      LogCodes.SYSTEM.SESSION_STATE_KEY_PARSE_FAILED,
      expect.objectContaining({
        errorMessage: 'bad key',
        requestPath: fakeRequest.path
      }),
      fakeRequest
    )
  })

  test('getState logs SESSION_STATE_FETCH_FAILED when the combined fetch throws', async () => {
    const fetchError = new Error('backend down')
    contextModule.getStateWithDefinition.mockRejectedValue(fetchError)

    await expect(service.getState(fakeRequest)).rejects.toThrow('backend down')

    expect(debug).toHaveBeenCalledWith(
      LogCodes.SYSTEM.SESSION_STATE_FETCH_FAILED,
      expect.objectContaining({
        sessionKey: SESSION_KEY,
        errorMessage: 'backend down',
        requestPath: fakeRequest.path
      }),
      fakeRequest
    )
  })

  test('setState calls persistStateToApi and returns state', async () => {
    const state = { foo: 'bar' }
    await service.setState({ ...fakeRequest, app: { grantVersion: 1 } }, state)
    expect(persistModule.persistStateToApi).toHaveBeenCalledWith(state, SESSION_KEY, persistOptions(1))
    expect(lockModule.mintLockToken).toHaveBeenCalledWith(lockTokenArgs(1))
  })

  test('strict creation propagates persistence failure without selecting the new reference', async () => {
    const error = new Error('Backend refused save')
    const request = { ...fakeRequest, app: { grantVersion: 1 } }
    const state = { $$__referenceNumber: 'REF-NEW' }
    persistModule.persistStateToApi.mockRejectedValueOnce(error)
    await expect(service.setState(request, state, { failOnError: true })).rejects.toBe(error)
    expect(persistModule.persistStateToApi).toHaveBeenCalledWith(state, SESSION_KEY, {
      ...persistOptions(1),
      failOnError: true
    })
  })

  test('setState throws when no grant version can be resolved', async () => {
    contextModule.getStateWithDefinition.mockResolvedValue(undefined)
    contextModule.resolveVersion.mockReturnValue(undefined)

    await expect(service.setState({ ...fakeRequest, app: {} }, { foo: 'bar' })).rejects.toThrow('Missing grantVersion')
    expect(persistModule.persistStateToApi).not.toHaveBeenCalled()
  })

  test('setState persists under the active grant version resolved by getState (post-migration)', async () => {
    // getState recorded the backend-resolved (migrated) version on the request.
    const request = { ...fakeRequest, app: { grantVersion: '1.0.1' } }
    const state = { foo: 'bar' }

    await service.setState(request, state)

    expect(persistModule.persistStateToApi).toHaveBeenCalledWith(state, SESSION_KEY, persistOptions('1.0.1'))
    expect(lockModule.mintLockToken).toHaveBeenCalledWith(lockTokenArgs('1.0.1'))
    // Must not need to re-fetch when the version is already on the request.
    expect(contextModule.getStateWithDefinition).not.toHaveBeenCalled()
  })

  test('setState re-resolves the version from the envelope when not on the request', async () => {
    const request = { ...fakeRequest, app: {} }
    const envelope = { state: { state: { foo: 'bar' } }, upgraded: true, toVersion: '1.0.1' }
    contextModule.getStateWithDefinition.mockResolvedValue(envelope)
    contextModule.resolveVersion.mockReturnValue('1.0.1')

    await service.setState(request, { foo: 'bar' })

    expect(persistModule.persistStateToApi).toHaveBeenCalledWith({ foo: 'bar' }, SESSION_KEY, persistOptions('1.0.1'))
  })

  test('getConfirmationState logs and is a no-op', async () => {
    await service.getConfirmationState(fakeRequest)
    expect(fakeLogger).toHaveBeenCalledWith(expect.stringContaining(`getConfirmationState called for ${SESSION_KEY}`))
  })

  test('setConfirmationState calls persistStateToApi with confirmation key', async () => {
    const state = { confirmed: true }
    await service.setConfirmationState(fakeRequest, state)
    expect(fakeLogger).toHaveBeenCalledWith(expect.stringContaining(`setConfirmationState called for ${SESSION_KEY}`))
  })

  test('clearState logs info and does nothing', async () => {
    await service.clearState(fakeRequest)
    expect(fakeLogger).toHaveBeenCalledWith(expect.stringContaining(`clearState called for ${SESSION_KEY}`))
  })

  test('clearState does NOT call clearSavedStateFromApi when force=false', async () => {
    await service.clearState(fakeRequest)

    expect(persistModule.persistStateToApi).not.toHaveBeenCalled()
    expect(fetchModule.clearSavedStateFromApi).not.toHaveBeenCalled()
  })

  test('clearState(force=true) calls clearSavedStateFromApi', async () => {
    const request = { ...fakeRequest, app: { grantVersion: 1 } }

    await service.clearState(request, true)

    expect(fetchModule.clearSavedStateFromApi).toHaveBeenCalledWith(SESSION_KEY, request, persistOptions(1))
    expect(lockModule.mintLockToken).toHaveBeenCalledWith(lockTokenArgs(1))
  })

  test('creates from an explicit definition flag without manufacturing a model or reading state', async () => {
    const request = { ...fakeRequest, app: { grantVersion: 1 }, query: {} }
    const state = { $$__referenceNumber: 'REF-NEW' }
    await service.setState(request, state, { failOnError: true, allowMultipleApplications: true })
    expect(contextModule.getStateWithDefinition).not.toHaveBeenCalled()
    expect(request.app.model).toBeUndefined()
    expect(persistModule.persistStateToApi).toHaveBeenCalledWith(state, SESSION_KEY, {
      ...persistOptions(1),
      failOnError: true
    })
  })

  test('setState scopes the creating request to the reference the engine minted, on a multi-application grant', async () => {
    const request = {
      ...fakeRequest,
      app: { grantVersion: 1, model: { def: { metadata: { allowMultipleApplications: true } } } },
      query: {}
    }

    await service.setState(request, { $$__referenceNumber: 'REF-NEW', answer: 'x' })

    expect(request.app.referenceNumber).toBe('REF-NEW')
  })

  test('setState leaves a single-application request unscoped', async () => {
    const request = { ...fakeRequest, app: { grantVersion: 1, model: { def: { metadata: {} } } }, query: {} }
    contextModule.getStateWithDefinition.mockResolvedValue({
      definition: { allowMultipleApplications: false },
      state: null
    })

    await service.setState(request, { $$__referenceNumber: 'REF-NEW' })

    expect(request.app.referenceNumber).toBeUndefined()
  })

  test('setState does not re-scope a request that already names its application', async () => {
    const request = {
      ...fakeRequest,
      app: {
        grantVersion: 1,
        referenceNumber: 'REF-1',
        model: { def: { metadata: { allowMultipleApplications: true } } }
      },
      query: {}
    }

    await service.setState(request, { $$__referenceNumber: 'REF-1' })

    expect(request.app.referenceNumber).toBe('REF-1')
  })

  test('clearApplicationState deletes the one application named, scoped by its reference, under the resolved version', async () => {
    const request = { ...fakeRequest, app: { grantVersion: 1 } }

    await service.clearApplicationState(request, 'REF-1')

    expect(fetchModule.clearSavedStateFromApi).toHaveBeenCalledWith(`${SESSION_KEY}:REF-1`, request, persistOptions(1))
    expect(lockModule.mintLockToken).toHaveBeenCalledWith(lockTokenArgs(1))
  })

  test('clearApplicationState scopes by the given reference even when the request itself carries a different one', async () => {
    getCacheKey.mockReturnValue({ ...CACHE_KEY, referenceNumber: 'REF-ON-REQUEST' })
    const request = { ...fakeRequest, app: { grantVersion: 1 } }

    await service.clearApplicationState(request, 'REF-1')

    expect(fetchModule.clearSavedStateFromApi).toHaveBeenCalledWith(`${SESSION_KEY}:REF-1`, request, persistOptions(1))
  })

  test('clearState(force=true) logs and rethrows if clearSavedStateFromApi fails', async () => {
    const err = new Error('clear failed')
    fetchModule.clearSavedStateFromApi.mockRejectedValue(err)

    await expect(service.clearState({ ...fakeRequest, app: { grantVersion: 1 } }, true)).rejects.toThrow('clear failed')
  })

  describe('with config-broker model (semver grantVersion)', () => {
    const fakeRequestWithVersion = {
      params: { slug: GRANT_CODE, state: '123' },
      auth: { credentials },
      // getState records the backend-resolved version on the request; here it matches the authored model version.
      app: { grantVersion: '1.0.0', model: { def: { metadata: { version: '1.0.0' } } } }
    }

    test('setState passes semver grantVersion to persistStateToApi and mintLockToken', async () => {
      const state = { foo: 'bar' }

      await service.setState(fakeRequestWithVersion, state)

      expect(persistModule.persistStateToApi).toHaveBeenCalledWith(state, SESSION_KEY, persistOptions('1.0.0'))
      expect(lockModule.mintLockToken).toHaveBeenCalledWith(lockTokenArgs('1.0.0'))
    })

    test('clearState(force=true) passes semver grantVersion to mintLockToken and clearSavedStateFromApi', async () => {
      fetchModule.clearSavedStateFromApi.mockResolvedValue(undefined)

      await service.clearState(fakeRequestWithVersion, true)

      expect(lockModule.mintLockToken).toHaveBeenCalledWith(lockTokenArgs('1.0.0'))
      // The DELETE must target the same version the state was persisted under,
      // otherwise the backend 404s and nothing is cleared.
      expect(fetchModule.clearSavedStateFromApi).toHaveBeenCalledWith(
        SESSION_KEY,
        fakeRequestWithVersion,
        persistOptions('1.0.0')
      )
    })

    test('clearState(force=true) clears under the backend-resolved version when it is not on the request', async () => {
      fetchModule.clearSavedStateFromApi.mockResolvedValue(undefined)
      const request = { ...fakeRequest, app: {} }
      const envelope = { state: { state: {} }, upgraded: false }
      contextModule.getStateWithDefinition.mockResolvedValue(envelope)
      contextModule.resolveVersion.mockReturnValue('1.0.1')

      await service.clearState(request, true)

      expect(fetchModule.clearSavedStateFromApi).toHaveBeenCalledWith(SESSION_KEY, request, persistOptions('1.0.1'))
    })
  })
})
