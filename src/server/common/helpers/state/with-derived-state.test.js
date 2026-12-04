import { isSafeStatePath, readStatePath, withDerivedState } from './with-derived-state.js'
import { catchAll } from '../errors.js'
import { log } from '../logging/log.js'
import { ExternalApiError } from '~/src/server/common/utils/errors/ExternalApiError.js'

function fixture(options = {}) {
  class Page extends withDerivedState(class {}, {
    stateKeys: ['total'],
    requiresAcknowledgement: true,
    ...options
  }) {
    path = '/calculation'
    getCalculatedAnswers = vi.fn((_request, state) => ({ total: state.quantity * 2 }))
    setState = vi.fn(async (_request, state) => JSON.parse(JSON.stringify(state)))
  }
  const page = new Page()
  const context = {
    state: { quantity: 10, additionalAnswers: { total: 20, otherResult: 'keep' } },
    relevantPages: [page]
  }
  return { page, context, request: {} }
}

const UNSAFE_STATE_PATHS = ['', 'a..b', 'items[0].name', '__proto__', '__proto__.x', 'x.constructor', 'a.prototype']

describe('withDerivedState', () => {
  describe('configured calculation inputs', () => {
    it('reads input paths from the form definition', () => {
      const Page = withDerivedState(class {})
      const page = new Page(
        {
          def: {
            metadata: {
              pageConfig: {
                '/result': {
                  derivedState: {
                    stateKeys: ['result'],
                    calculationInputs: ['county'],
                    requiresAcknowledgement: true
                  }
                }
              }
            }
          }
        },
        { path: '/result' }
      )
      expect(page.derivedState.calculationInputs).toEqual(['county'])
      expect(Object.isFrozen(page.derivedState.calculationInputs)).toBe(true)
    })

    it('migrates missing snapshots and skips both calculation and writes when fresh', async () => {
      const { page, context, request } = fixture({ calculationInputs: ['quantity'] })
      await expect(page.isStateStale(request, context)).resolves.toBe(true)
      expect(page.getCalculatedAnswers).not.toHaveBeenCalled()
      const before = structuredClone(context.state)
      const saved = await page.refreshState(request, context)
      expect(context.state).toEqual(before)
      expect(saved.additionalAnswers).toEqual(before.additionalAnswers)
      context.state = JSON.parse(JSON.stringify(saved))
      await expect(page.isStateStale(request, context)).resolves.toBe(false)
      await expect(page.refreshState(request, context)).resolves.toBe(context.state)
      expect(page.getCalculatedAnswers).toHaveBeenCalledTimes(1)
      expect(page.setState).toHaveBeenCalledTimes(1)
    })

    it('tracks nested configured inputs while ignoring unrelated state', async () => {
      const { page, context, request } = fixture({ calculationInputs: ['quantity', 'additionalAnswers.otherResult'] })
      context.state = await page.refreshState(request, context)
      context.state.unrelated = 'changed'
      await expect(page.isStateStale(request, context)).resolves.toBe(false)
      context.state.additionalAnswers.otherResult = 'changed'
      await expect(page.isStateStale(request, context)).resolves.toBe(true)
      expect(page.getCalculatedAnswers).toHaveBeenCalledTimes(1)
    })

    it('keeps missing inputs stable across persistence and distinguishes null', async () => {
      const { page, context, request } = fixture({ calculationInputs: ['optional'] })
      context.state = await page.refreshState(request, context)
      await expect(page.isStateStale(request, context)).resolves.toBe(false)
      context.state.optional = null
      await expect(page.isStateStale(request, context)).resolves.toBe(true)
    })

    it('treats missing results as stale even when inputs match', async () => {
      const { page, context, request } = fixture({ calculationInputs: ['quantity'] })
      context.state = await page.refreshState(request, context)
      delete context.state.additionalAnswers.total
      await expect(page.isStateStale(request, context)).resolves.toBe(true)
    })

    it('preserves other page snapshots and invalidates changed input configuration', async () => {
      const { page, context, request } = fixture({ calculationInputs: ['quantity'] })
      context.state.derivedStateSnapshots = { '/other': { inputs: [] } }
      context.state = await page.refreshState(request, context)
      expect(context.state.derivedStateSnapshots['/other']).toEqual({ inputs: [] })
      const { page: updatedPage } = fixture({ calculationInputs: ['quantity', 'newInput'] })
      await expect(updatedPage.isStateStale(request, context)).resolves.toBe(true)
      expect(updatedPage.getCalculatedAnswers).not.toHaveBeenCalled()
    })

    it('invalidates saved results when the controller calculation config changes', async () => {
      const { page, context, request } = fixture({ calculationInputs: ['quantity'] })
      page.calculationConfig = { path: '/scoring/old' }
      context.state = JSON.parse(JSON.stringify(await page.refreshState(request, context)))
      await expect(page.isStateStale(request, context)).resolves.toBe(false)

      page.calculationConfig = { path: '/scoring/new' }

      await expect(page.isStateStale(request, context)).resolves.toBe(true)
      expect(page.getCalculatedAnswers).toHaveBeenCalledTimes(1)
    })

    it.each(['calculate', 'persist'])('keeps stale results and inputs intact on %s failure', async (stage) => {
      const { page, context, request } = fixture({ calculationInputs: ['quantity'] })
      context.state = await page.refreshState(request, context)
      context.state.quantity = 12
      const before = structuredClone(context.state)
      const operation = stage === 'calculate' ? page.getCalculatedAnswers : page.setState
      operation.mockRejectedValueOnce(new Error('Unavailable'))
      await expect(page.refreshState(request, context)).rejects.toThrow('Failed to refresh derived answers')
      expect(context.state).toEqual(before)
      await expect(page.isStateStale(request, context)).resolves.toBe(true)
    })

    it.each([[], null, 'quantity', ['quantity', 'quantity']])(
      'rejects invalid calculationInputs: %j',
      (calculationInputs) => {
        expect(() => fixture({ calculationInputs })).toThrow('Invalid derived-state calculationInputs')
      }
    )

    it.each(UNSAFE_STATE_PATHS)('rejects the unsafe calculationInputs path %j', (path) => {
      expect(() => fixture({ calculationInputs: [path] })).toThrow('Invalid derived-state calculationInputs')
    })
  })

  it('compares local calculated answers and detects an edited input', async () => {
    const { page, context, request } = fixture()

    await expect(page.isStateStale(request, context)).resolves.toBe(false)
    context.state.quantity = 12
    await expect(page.isStateStale(request, context)).resolves.toBe(true)
    expect(page.setState).not.toHaveBeenCalled()
  })

  it.each([undefined, {}, { total: undefined }, { otherResult: 'keep' }])(
    'treats missing owned answers as stale: %s',
    async (additionalAnswers) => {
      const { page, context, request } = fixture()
      context.state.additionalAnswers = additionalAnswers
      await expect(page.isStateStale(request, context)).resolves.toBe(true)
    }
  )

  it('recognises a zero result as current', async () => {
    const { page, context, request } = fixture()
    context.state.quantity = 0
    context.state.additionalAnswers.total = 0
    await expect(page.isStateStale(request, context)).resolves.toBe(false)
  })

  it('compares JSON result values structurally, ignoring unrelated answers', async () => {
    const { page, context, request } = fixture()
    context.state.additionalAnswers.total = { amounts: [1, 2] }
    page.getCalculatedAnswers.mockReturnValue({ total: { amounts: [1, 2] } })
    await expect(page.isStateStale(request, context)).resolves.toBe(false)
  })

  it('persists owned results without mutating state or replacing unrelated answers', async () => {
    const { page, context, request } = fixture()
    context.state.quantity = 12
    const before = structuredClone(context.state)

    const saved = await page.refreshState(request, context)

    expect(saved).toEqual({ quantity: 12, additionalAnswers: { total: 24, otherResult: 'keep' } })
    expect(context.state).toEqual(before)
    expect(page.setState).toHaveBeenCalledExactlyOnceWith(request, saved)
  })

  it.each(['excluded', 'preview'])('does no calculation or persistence for an %s page', async (mode) => {
    const { page, context, request } = fixture()
    if (mode === 'excluded') {
      context.relevantPages = []
    } else {
      context.isForceAccess = true
    }

    await expect(page.isStateStale(request, context)).resolves.toBe(false)
    await expect(page.refreshState(request, context)).resolves.toBe(context.state)
    expect(page.getCalculatedAnswers).not.toHaveBeenCalled()
    expect(page.setState).not.toHaveBeenCalled()
  })

  it.each([{ wrongKey: 1 }, { total: 20, unrelated: 42 }, { total: undefined }])(
    'rejects output that violates state ownership: %s',
    async (answers) => {
      const { page, context, request } = fixture()
      page.getCalculatedAnswers.mockResolvedValue(answers)
      await expect(page.refreshState(request, context)).rejects.toMatchObject({
        message: 'Calculation must return exactly its owned state keys',
        details: { source: 'withDerivedState', reason: 'derived_state_contract_invalid', status: 500 }
      })
      expect(page.setState).not.toHaveBeenCalled()
    }
  )

  it.each(['total.score', '__proto__'])('rejects the state key %s', (stateKey) => {
    expect(() => fixture({ stateKeys: [stateKey] })).toThrow('Invalid derived-state options')
  })

  it.each(['calculate', 'persist'])('preserves a %s failure and the existing state', async (stage) => {
    const { page, context, request } = fixture()
    const cause = new Error('upstream unavailable')
    const before = structuredClone(context.state)
    const operation = stage === 'calculate' ? page.getCalculatedAnswers : page.setState
    operation.mockRejectedValue(cause)

    const error = await page.refreshState(request, context).catch((error) => error)

    expect(error.details.status).toBe(500)
    expect([...error.causeErrors].map((root) => root.message)).toContain(cause.message)
    expect(context.state).toEqual(before)
    if (stage === 'calculate') {
      expect(page.setState).not.toHaveBeenCalled()
    }
  })

  it.each([
    ['isStateStale', 'getCalculatedAnswers'],
    ['refreshState', 'getCalculatedAnswers'],
    ['refreshState', 'setState']
  ])('preserves a structured error from %s / %s through the global handler', async (method, stage) => {
    const { page, context, request } = fixture()
    const originalError = new ExternalApiError({
      message: 'Calculation service unavailable',
      source: 'calculation-service',
      reason: 'service_unavailable',
      status: 503
    }).from(new Error('Connection refused'))
    const before = structuredClone(context.state)
    page[stage].mockRejectedValue(originalError)
    log.mockClear()

    const error = await page[method](request, context).catch((error) => error)

    expect(error).toBe(originalError)
    expect(error.effectErrors.size).toBe(0)
    expect(context.state).toEqual(before)
    expect(log).not.toHaveBeenCalled()
    const errorRequest = { response: error }
    const h = { view: vi.fn().mockReturnThis(), code: vi.fn().mockReturnThis(), request: { app: {} } }

    catchAll(errorRequest, h)

    expect(log).toHaveBeenCalledTimes(2)
    expect(log).toHaveBeenNthCalledWith(1, originalError.logCode, originalError.details, errorRequest)
    expect(log).toHaveBeenNthCalledWith(
      2,
      expect.any(Object),
      expect.objectContaining({ errorMessage: 'Connection refused', isChainedError: true }),
      errorRequest
    )
    expect(h.view).toHaveBeenCalledWith('errors/503', { supportEmail: null })
    expect(h.code).toHaveBeenCalledWith(503)
  })

  it.each([
    ['isStateStale', 'check'],
    ['refreshState', 'refresh']
  ])('lets the global handler log an ordinary %s failure and render the HTTP 500 page', async (method, operation) => {
    const { page, context, request } = fixture()
    page.getCalculatedAnswers.mockRejectedValue(new Error('API unavailable'))
    log.mockClear()

    const error = await page[method](request, context).catch((error) => error)
    expect(log).not.toHaveBeenCalled()
    const errorRequest = { response: error }
    const h = { view: vi.fn().mockReturnThis(), code: vi.fn().mockReturnThis(), request: { app: {} } }

    catchAll(errorRequest, h)

    expect(log).toHaveBeenCalledWith(
      error.logCode,
      expect.objectContaining({
        errorMessage: `Failed to ${operation} derived answers`,
        source: `withDerivedState.${operation}`,
        reason: 'derived_state_failure'
      }),
      errorRequest
    )
    expect(h.view).toHaveBeenCalledWith('errors/500', { supportEmail: null })
    expect(h.code).toHaveBeenCalledWith(500)
  })
})

describe('state path helpers', () => {
  it('reads own dot-path values and treats inherited or missing keys as absent', () => {
    const state = { a: { b: [1, 2] }, n: null }
    expect(readStatePath(state, 'a.b')).toEqual([1, 2])
    expect(readStatePath(state, 'n')).toBeNull()
    expect(readStatePath(state, 'n.x')).toBeUndefined()
    expect(readStatePath(state, 'a.toString')).toBeUndefined()
    expect(readStatePath(state, 'missing.path')).toBeUndefined()
  })

  it.each(['a', 'a.b'])('isSafeStatePath accepts %j', (path) => {
    expect(isSafeStatePath(path)).toBe(true)
  })

  it.each(UNSAFE_STATE_PATHS)('isSafeStatePath rejects %j', (path) => {
    expect(isSafeStatePath(path)).toBe(false)
  })
})
