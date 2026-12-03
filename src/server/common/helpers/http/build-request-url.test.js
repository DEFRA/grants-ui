import { describe, expect, it } from 'vitest'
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

  it('serialises arrays comma-joined', () => {
    expect(buildRequestUrl('https://api.example/path', { sectors: ['Soft & Cane Fruit', 'Cereals'] })).toBe(
      'https://api.example/path?sectors=Soft+%26+Cane+Fruit%2CCereals'
    )
  })
})
