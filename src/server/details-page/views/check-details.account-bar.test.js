import { afterEach, expect, it, vi } from 'vitest'
import { config } from '~/src/config/config.js'
import { context } from '~/src/config/nunjucks/context/context.js'
import CheckDetailsController from '../check-details.controller.js'
import {
  cacheAccountBarNames,
  clearAccountBarNames,
  readAccountBarNames
} from '../../common/services/consolidated-view/account-bar-names.js'
import { createPageRenderer } from '../../common/test-helpers/component-helpers.js'

vi.mock('@defra/forms-engine-plugin/controllers/TerminalPageController.js', () => ({
  TerminalPageController: class {}
}))
vi.mock('~/src/server/task-list/task-list.helper.js', () => ({
  withTaskContext: (Base) => Base
}))

const renderPage = createPageRenderer(import.meta.url, 'check-details.html', {
  pageTitle: 'Check your details',
  components: [],
  page: { def: { metadata: {} } }
})
const originalConsolidatedView = config.get('consolidatedView')

afterEach(() => {
  vi.restoreAllMocks()
  config.set('consolidatedView', originalConsolidatedView)
})

function createPage(detailsPage = {}, values = new Map()) {
  const model = {
    lists: [],
    pages: [{ path: '/update-details' }],
    def: { pages: [], metadata: { detailsPage } }
  }
  const controller = new CheckDetailsController(model, { path: '/check-details', components: [] })
  const request = {
    auth: {
      isAuthenticated: true,
      credentials: {
        sessionId: 'test-session',
        sbi: '800000001',
        crn: '900000001',
        name: 'Defra ID User',
        organisationName: 'Defra ID Farm'
      }
    },
    path: '/test-grant/check-details',
    params: { slug: 'test-grant' },
    app: { model },
    server: {
      app: {
        cache: {
          get: async (key) => values.get(key),
          set: async (key, value) => {
            values.set(key, value)
          },
          drop: async (key) => {
            values.delete(key)
          }
        }
      }
    }
  }
  return { controller, request }
}

it.each(['layouts/page.njk', 'layouts/dxt-form.njk'])(
  'renders refreshed DAL names in the account bar and details during the same request with %s',
  async (baseLayoutPath) => {
    config.set('consolidatedView.apiEndpoint', 'https://dal.example/graphql')
    config.set('consolidatedView.authEnabled', false)
    const { controller, request } = createPage()
    await cacheAccountBarNames(request, {
      business: { info: { name: 'Old Farm' } },
      customer: { info: { name: { first: 'Old', last: 'Name' } } }
    })
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({
        data: {
          business: { info: { name: 'Updated Farm' } },
          customer: { info: { name: { title: 'Dr', first: 'Jane', middle: 'Alex', last: 'Test' } } }
        }
      })
    })
    const detailsConfig = {
      query: {
        name: 'Business',
        entities: [
          {
            name: 'business',
            variableName: 'sbi',
            variableSource: 'credentials.sbi',
            fields: [{ path: 'info', fields: [{ path: 'name' }] }]
          },
          {
            name: 'customer',
            variableName: 'crn',
            variableSource: 'credentials.crn',
            fields: [
              {
                path: 'info',
                fields: [
                  {
                    path: 'name',
                    fields: [{ path: 'title' }, { path: 'first' }, { path: 'middle' }, { path: 'last' }]
                  }
                ]
              }
            ]
          }
        ]
      },
      responseMapping: { businessName: 'data.business.info.name', customerName: 'data.customer.info.name' },
      displaySections: [
        {
          title: 'Your details',
          fields: [
            { label: 'Business name', sourcePath: 'businessName' },
            { label: 'Your name', sourcePath: 'customerName', format: 'fullName' }
          ]
        }
      ]
    }

    const { sections } = await controller.fetchAndProcessData(request, detailsConfig)
    const $ = renderPage({ ...(await context(request)), sections, baseLayoutPath })

    expect($('.defra-account-bar').text()).toContain('Updated Farm')
    expect($('.defra-account-bar').text()).toContain('Jane Test')
    expect($('.defra-account-bar').text()).not.toMatch(/Dr|Alex/)
    expect($('main .govuk-summary-list').text()).toContain('Updated Farm')
    expect($('main .govuk-summary-list').text()).toContain('Dr Jane Alex Test')
    expect($.root().text()).not.toMatch(/Old Farm|Old Name|Defra ID/)
    expect(fetch).toHaveBeenCalledTimes(1)
  }
)

it('refreshes the individual name after SFD even if another tab refilled the cache and the scheme only queries business data', async () => {
  config.set('consolidatedView.apiEndpoint', 'https://dal.example/graphql')
  config.set('consolidatedView.authEnabled', false)
  const { controller, request } = createPage({
    query: {
      name: 'Business',
      entities: [
        {
          name: 'business',
          variableName: 'sbi',
          variableSource: 'credentials.sbi',
          fields: [{ path: 'info', fields: [{ path: 'name' }] }]
        }
      ]
    },
    responseMapping: { businessName: 'data.business.info.name' },
    displaySections: [{ title: 'Business details', fields: [{ label: 'Business name', sourcePath: 'businessName' }] }]
  })
  const oldData = {
    business: { info: { name: 'Old Farm' } },
    customer: { info: { name: { first: 'John', last: 'Smith' } } }
  }
  await cacheAccountBarNames(request, oldData)
  await clearAccountBarNames(request)
  const otherTab = { ...request, app: { model: request.app.model } }
  await cacheAccountBarNames(otherTab, oldData)
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce({
      ok: true,
      json: async () => ({ data: { business: { info: { name: 'Updated Farm' } } } })
    })
    .mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        data: {
          business: { info: { name: 'Updated Farm' } },
          customer: { info: { name: { first: 'Jane', last: 'Jones' } } }
        }
      })
    })
  const h = { view: vi.fn((_template, viewModel) => viewModel) }

  const viewModel = await controller.makeGetRouteHandler()(request, { state: { checkDetailsChangesPending: true } }, h)
  const $ = renderPage({ ...(await context(request)), ...viewModel })

  expect($('.defra-account-bar').text()).toContain('Jane Jones')
  expect($('.defra-account-bar').text()).not.toContain('John Smith')
  expect($('main .govuk-summary-list').text()).toContain('Updated Farm')
  expect($('main .govuk-summary-list').text()).not.toContain('Jane Jones')
  expect(fetch).toHaveBeenCalledTimes(2)
  expect(JSON.parse(fetch.mock.calls[0][1].body).query).not.toContain('customer')
  expect(JSON.parse(fetch.mock.calls[1][1].body).query).toContain('name { first last }')
  expect(await readAccountBarNames({ ...request, app: {} })).toEqual({
    organisationName: 'Updated Farm',
    first: 'Jane',
    last: 'Jones'
  })
})
