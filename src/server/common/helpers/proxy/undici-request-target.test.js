import { describe, expect, it } from 'vitest'

import { undiciRequestTarget } from './undici-request-target.js'

describe('undiciRequestTarget', () => {
  it('returns the origin for a direct request', () => {
    expect(undiciRequestTarget({ origin: 'https://grants-ui-backend:3001', path: '/state/' })).toBe(
      'https://grants-ui-backend:3001'
    )
  })

  it('returns the absolute path for a plain-HTTP request sent through a forward proxy', () => {
    expect(
      undiciRequestTarget({ origin: 'http://proxy.example.com:3128', path: 'HTTP://grants-ui-backend:3001/state/' })
    ).toBe('HTTP://grants-ui-backend:3001/state/')
  })

  it('returns a URL origin unchanged', () => {
    const origin = new URL('https://example.com')

    expect(undiciRequestTarget({ origin, path: '/' })).toBe(origin)
  })

  it.each([{}, { path: 42 }, { origin: undefined, path: 'ftp://example.com' }])(
    'returns the origin when the path is not an absolute HTTP URL: %o',
    (request) => {
      expect(undiciRequestTarget(request)).toBe(request.origin)
    }
  )
})
