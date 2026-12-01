import { beforeEach, describe, expect, it, vi } from 'vitest'
import { log, LogCodes } from '../../helpers/logging/log.js'
import { cacheAccountBarNames, clearAccountBarNames, readAccountBarNames } from './account-bar-names.js'

function createRequest(values = new Map()) {
  return {
    auth: { isAuthenticated: true, credentials: { sessionId: 'session-1', sbi: '800000001', crn: '900000001' } },
    app: {},
    server: {
      app: {
        cache: {
          get: vi.fn((key) => values.get(key)),
          set: vi.fn((key, value) => values.set(key, value)),
          drop: vi.fn((key) => values.delete(key))
        }
      }
    }
  }
}

const names = { organisationName: 'Original Farm', name: 'John Smith' }
const key = 'account-bar:session-1:800000001:900000001'

describe('account bar names cache', () => {
  beforeEach(() => vi.clearAllMocks())

  it('stores and reads the whole entry across requests', async () => {
    const values = new Map()
    const request = createRequest(values)
    await cacheAccountBarNames(request, names)

    expect(request.server.app.cache.set).toHaveBeenCalledExactlyOnceWith(key, { names }, undefined)
    expect(await readAccountBarNames(createRequest(values))).toEqual(names)
    expect(await readAccountBarNames(request)).toEqual(names)
    expect(request.server.app.cache.get).not.toHaveBeenCalled()
  })

  it('remembers a failed lookup locally and in a short-lived shared entry', async () => {
    const values = new Map()
    const request = createRequest(values)
    await cacheAccountBarNames(request, null)

    expect(request.server.app.cache.set).toHaveBeenCalledExactlyOnceWith(key, { names: null }, 30_000)
    expect(await readAccountBarNames(request)).toBeNull()
    expect(await readAccountBarNames(createRequest(values))).toBeNull()
  })

  it('invalidates the request and shared entry', async () => {
    const request = createRequest()
    await cacheAccountBarNames(request, names)

    await clearAccountBarNames(request)

    expect(request.app).not.toHaveProperty('accountBarNames')
    expect(request.server.app.cache.drop).toHaveBeenCalledExactlyOnceWith(key)
    expect(await readAccountBarNames(request)).toBeUndefined()
  })

  it('does not access the cache without a signed-in session', async () => {
    const request = createRequest()
    request.auth.isAuthenticated = false

    await cacheAccountBarNames(request, names)
    await clearAccountBarNames(request)

    expect(await readAccountBarNames(request)).toBeUndefined()
    expect(request.server.app.cache.get).not.toHaveBeenCalled()
    expect(request.server.app.cache.set).not.toHaveBeenCalled()
    expect(request.server.app.cache.drop).not.toHaveBeenCalled()
  })

  it.each(['get', 'set', 'drop'])('logs a cache %s failure without blocking the page', async (operation) => {
    const request = createRequest()
    const error = new Error('Cache unavailable')
    request.server.app.cache[operation].mockRejectedValue(error)

    if (operation === 'get') {
      await expect(readAccountBarNames(request)).resolves.toBeUndefined()
    } else if (operation === 'set') {
      await cacheAccountBarNames(request, names)
      expect(await readAccountBarNames(request)).toEqual(names)
    } else {
      await expect(clearAccountBarNames(request)).resolves.toBeUndefined()
    }

    expect(log).toHaveBeenCalledExactlyOnceWith(
      { ...LogCodes.SYSTEM.ACCOUNT_BAR_CACHE_ERROR, error },
      { errorMessage: error.message },
      request
    )
  })
})
