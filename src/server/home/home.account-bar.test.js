import Hapi from '@hapi/hapi'
import { load } from 'cheerio'
import { afterEach, expect, it, vi } from 'vitest'
import { config } from '~/src/config/config.js'
import { nunjucksConfig } from '~/src/config/nunjucks/nunjucks.js'
import { home } from './index.js'

vi.mock('~/src/server/auth/services/allowlist.client.js', () => ({
  fetchAllowedGrantDetails: vi.fn().mockResolvedValue([{ code: 'test-grant', title: 'Test grant' }])
}))

const originalConsolidatedView = config.get('consolidatedView')
const originalExternalLinks = config.get('externalLinks')

afterEach(() => {
  vi.restoreAllMocks()
  config.set('consolidatedView', originalConsolidatedView)
  config.set('externalLinks', originalExternalLinks)
})

it('loads DAL names on a cold /home request before check-details and reuses them on the next request', async () => {
  config.set('consolidatedView.apiEndpoint', 'https://dal.example/graphql')
  config.set('consolidatedView.authEnabled', false)
  config.set('externalLinks.sfd.enabled', false)
  const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
    ok: true,
    json: async () => ({
      data: {
        business: { info: { name: 'DAL Farm' } },
        customer: { info: { name: { first: 'John', last: 'Smith' } } }
      }
    })
  })
  const server = Hapi.server()
  const values = new Map()
  server.app.cache = {
    get: async (key) => values.get(key),
    set: async (key, value) => {
      values.set(key, value)
    },
    drop: async (key) => {
      values.delete(key)
    }
  }
  server.auth.scheme('test-session', () => ({
    authenticate: (_request, h) =>
      h.authenticated({
        credentials: {
          sessionId: 'session-1',
          sbi: '800000001',
          crn: '900000001',
          name: 'Defra ID User',
          organisationName: 'Defra ID Farm'
        }
      })
  }))
  server.auth.strategy('session', 'test-session')
  server.auth.default('session')

  try {
    await server.register(nunjucksConfig)
    await server.register(home)

    for (let visit = 0; visit < 2; visit++) {
      const response = await server.inject('/home')
      expect(response.statusCode).toBe(200)
      const $ = load(response.payload)
      expect($('.defra-account-bar').text()).toContain('DAL Farm')
      expect($('.defra-account-bar').text()).toContain('John Smith')
      expect($('main').text()).toContain('for DAL Farm')
      expect($.root().text()).not.toContain('Defra ID')
    }
    expect(fetch).toHaveBeenCalledTimes(1)
  } finally {
    await server.stop()
  }
})
