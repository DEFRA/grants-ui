import { describe, expect, it } from 'vitest'
import { SystemError } from '~/src/server/common/utils/errors/SystemError.js'
import { buildRequestUrl } from './build-request-url.js'

describe('buildRequestUrl', () => {
  it('returns the URL unchanged without query parameters', () => {
    expect(buildRequestUrl('https://api.example/path')).toBe('https://api.example/path')
  })

  it('returns the URL unchanged when every parameter is absent', () => {
    expect(buildRequestUrl('https://api.example/path', { a: undefined, b: null })).toBe('https://api.example/path')
  })

  it('appends encoded parameters and omits null and undefined values', () => {
    expect(buildRequestUrl('https://api.example/path', { a: 'x y', b: 3, c: false, d: null, e: undefined })).toBe(
      'https://api.example/path?a=x+y&b=3&c=false'
    )
  })

  it('appends to a URL that already has a query string', () => {
    expect(buildRequestUrl('https://api.example/path?version=2', { a: 'x' })).toBe(
      'https://api.example/path?version=2&a=x'
    )
  })

  it('serialises arrays comma-joined', () => {
    expect(buildRequestUrl('https://api.example/path', { sectors: ['Soft & Cane Fruit', 'Cereals'] })).toBe(
      'https://api.example/path?sectors=Soft+%26+Cane+Fruit%2CCereals'
    )
  })

  it('throws a SystemError naming only the parameter for a plain object value', () => {
    const error = (() => {
      try {
        return buildRequestUrl('https://api.example/path', { location: { easting: 'secret-answer' } })
      } catch (caught) {
        return caught
      }
    })()

    expect(error).toBeInstanceOf(SystemError)
    expect(error.message).toBe('Query parameter location is not a primitive or an array')
    expect(error.message).not.toContain('secret-answer')
  })
})
