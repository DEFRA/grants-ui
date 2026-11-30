import { beforeEach, describe, expect, it, vi } from 'vitest'
import { log, LogCodes } from '../../helpers/logging/log.js'
import {
  cacheAccountBarNames,
  clearAccountBarNames,
  formatAccountBarNames,
  readAccountBarNames
} from './account-bar-names.js'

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

const initialData = {
  business: { info: { name: 'Original Farm' } },
  customer: { info: { name: { title: 'Dr', first: 'John', middle: 'James', last: 'Smith' } } }
}

describe('account bar names', () => {
  beforeEach(() => vi.clearAllMocks())

  it.each([
    [{ first: 'Jane' }, 'Jane Smith'],
    [{ last: 'Jones' }, 'John Jones'],
    [{ title: 'Mrs', middle: 'Anne' }, 'John Smith'],
    [{ first: null }, 'Smith'],
    [{ last: '' }, 'John'],
    [{ first: '  Jane  ', last: ' Jones ' }, 'Jane Jones'],
    [null, null]
  ])('merges returned name parts and always displays first last: %j', async (name, expected) => {
    const request = createRequest()
    await cacheAccountBarNames(request, initialData)
    await cacheAccountBarNames(request, { customer: { info: { name } } })

    expect(formatAccountBarNames(await readAccountBarNames(request))).toEqual({
      name: expected,
      organisationName: 'Original Farm'
    })
    expect(await readAccountBarNames(request)).not.toHaveProperty('title')
    expect(await readAccountBarNames(request)).not.toHaveProperty('middle')
  })

  it('preserves the individual name when the response only contains business data', async () => {
    const request = createRequest()
    await cacheAccountBarNames(request, initialData)
    await cacheAccountBarNames(request, { business: { info: { name: 'Updated Farm' } } })

    expect(formatAccountBarNames(await readAccountBarNames(request))).toEqual({
      name: 'John Smith',
      organisationName: 'Updated Farm'
    })
  })

  it('fills missing name parts without replacing previously resolved parts', async () => {
    const request = createRequest()
    await cacheAccountBarNames(request, { customer: { info: { name: { first: 'Jane' } } } })
    await cacheAccountBarNames(request, initialData, { fillMissingOnly: true })

    expect(formatAccountBarNames(await readAccountBarNames(request))).toEqual({
      name: 'Jane Smith',
      organisationName: 'Original Farm'
    })
  })

  it('preserves failed fields while updating successful name parts', async () => {
    const request = createRequest()
    await cacheAccountBarNames(request, initialData)
    await cacheAccountBarNames(
      request,
      {
        business: { info: { name: null } },
        customer: { info: { name: { first: null, last: 'Jones' } } }
      },
      {
        errors: [{ path: ['business', 'info', 'name'] }, { path: ['customer', 'info', 'name', 'first'] }]
      }
    )

    expect(formatAccountBarNames(await readAccountBarNames(request))).toEqual({
      name: 'John Jones',
      organisationName: 'Original Farm'
    })
  })

  it.each([
    { path: ['customer'] },
    { path: ['customer', 'info', 'name'] },
    { path: ['customer', 'info', 'name', 'first'] }
  ])('preserves the whole name when a DAL error nulls its parent: $path', async ({ path }) => {
    const request = createRequest()
    await cacheAccountBarNames(request, initialData)
    await cacheAccountBarNames(request, { customer: { info: { name: null } } }, { errors: [{ path }] })

    expect(formatAccountBarNames(await readAccountBarNames(request)).name).toBe('John Smith')
  })

  it('invalidates both request-local and session-cached names', async () => {
    const request = createRequest()
    await cacheAccountBarNames(request, initialData)

    await clearAccountBarNames(request)

    expect(request.app).not.toHaveProperty('accountBarNames')
    for (const field of ['organisationName', 'first', 'last']) {
      expect(request.server.app.cache.drop).toHaveBeenCalledWith(`account-bar:session-1:800000001:900000001:${field}`)
    }
    expect(await readAccountBarNames(request)).toBeUndefined()
  })

  it('merges against shared values when another request has updated a name part', async () => {
    const values = new Map()
    const earlierRequest = createRequest(values)
    await cacheAccountBarNames(earlierRequest, initialData)
    await cacheAccountBarNames(createRequest(values), { customer: { info: { name: { last: 'Jones' } } } })

    await cacheAccountBarNames(earlierRequest, { customer: { info: { name: { first: 'Jane' } } } })

    expect(formatAccountBarNames(await readAccountBarNames(earlierRequest)).name).toBe('Jane Jones')
    expect(formatAccountBarNames(await readAccountBarNames(createRequest(values))).name).toBe('Jane Jones')
  })

  it('preserves both name parts when separate requests update them concurrently', async () => {
    const values = new Map()
    await cacheAccountBarNames(createRequest(values), initialData)

    await Promise.all([
      cacheAccountBarNames(createRequest(values), { customer: { info: { name: { first: 'Jane' } } } }),
      cacheAccountBarNames(createRequest(values), { customer: { info: { name: { last: 'Jones' } } } })
    ])

    expect(formatAccountBarNames(await readAccountBarNames(createRequest(values)))).toEqual({
      name: 'Jane Jones',
      organisationName: 'Original Farm'
    })
  })

  it('logs cache read failures once and returns no cached names', async () => {
    const request = createRequest()
    const error = new Error('Cache read failed')
    request.server.app.cache.get.mockRejectedValue(error)

    await expect(readAccountBarNames(request)).resolves.toBeUndefined()

    expect(log).toHaveBeenCalledExactlyOnceWith(
      { ...LogCodes.SYSTEM.ACCOUNT_BAR_CACHE_ERROR, error },
      { errorMessage: error.message },
      request
    )
  })

  it('keeps fresh names available for rendering when cache writes fail', async () => {
    const request = createRequest()
    const error = new Error('Cache write failed')
    request.server.app.cache.set.mockRejectedValue(error)

    await cacheAccountBarNames(request, initialData)

    expect(formatAccountBarNames(await readAccountBarNames(request))).toEqual({
      name: 'John Smith',
      organisationName: 'Original Farm'
    })
    expect(log).toHaveBeenCalledExactlyOnceWith(
      { ...LogCodes.SYSTEM.ACCOUNT_BAR_CACHE_ERROR, error },
      { errorMessage: error.message },
      request
    )
  })

  it('logs cache invalidation failures once without blocking a redirect or sign-out', async () => {
    const request = createRequest()
    await cacheAccountBarNames(request, initialData)
    const error = new Error('Cache drop failed')
    request.server.app.cache.drop.mockRejectedValue(error)

    await expect(clearAccountBarNames(request)).resolves.toBeUndefined()

    expect(request.app).not.toHaveProperty('accountBarNames')
    expect(log).toHaveBeenCalledExactlyOnceWith(
      { ...LogCodes.SYSTEM.ACCOUNT_BAR_CACHE_ERROR, error },
      { errorMessage: error.message },
      request
    )
  })
})
