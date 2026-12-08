import Hapi from '@hapi/hapi'
import Yar from '@hapi/yar'
import { load } from 'cheerio'
import { FormModel } from '@defra/forms-engine-plugin/engine/models/FormModel.js'
import { getRoutes } from '@defra/forms-engine-plugin/engine/routes/questions.js'
import DeclarationPageController from './declaration-page.controller.js'
import { createPageRenderer } from '../common/test-helpers/component-helpers.js'
import { persistSubmissionToApi } from '../common/helpers/state/persist-submission-helper.js'
import { submitGrantApplication } from '../common/services/grant-application/grant-application.service.js'

vi.unmock('@defra/forms-model')
vi.mock('@defra/forms-engine-plugin/controllers/SummaryPageController.js', () =>
  vi.importActual('@defra/forms-engine-plugin/engine/pageControllers/SummaryPageController.js')
)
vi.mock('../common/helpers/state/persist-submission-helper.js')
vi.mock('../common/services/grant-application/grant-application.service.js')

const declarationView = 'declaration-page.html'
const woodlandView = 'woodland-declaration-page.html'
const render = {
  [declarationView]: createPageRenderer(import.meta.url, declarationView, {}, ['src/server/declaration/views']),
  [woodlandView]: createPageRenderer(import.meta.url, woodlandView, {}, ['src/server/woodland/views'])
}

const hiddenFields = { guidanceRead: true, isRenewal: false, quotedFlag: 'true', guidanceTitle: 'Water & land' }
const route = '/declaration'

async function createJourney(view = declarationView, previousAnswers = {}) {
  const slug = view === woodlandView ? 'woodland' : 'example-grant'
  const url = `/${slug}${route}`
  const model = new FormModel(
    {
      name: 'Example grant',
      engine: 'V2',
      startPage: '/applicant',
      lists: [],
      sections: [],
      conditions: [],
      metadata: {
        version: '1.1.0',
        ...(view === declarationView && { pageConfig: { [route]: { hiddenFields, showOptionalConsent: true } } })
      },
      pages: [
        {
          path: '/applicant',
          title: 'Applicant',
          components: [{ type: 'TextField', name: 'applicantName', title: 'Applicant name' }]
        },
        {
          path: route,
          title: 'Declaration',
          controller: 'DeclarationPageController',
          view,
          components:
            view === woodlandView
              ? []
              : [
                  {
                    type: 'DeclarationField',
                    name: 'agreement',
                    title: 'Declaration',
                    content: 'Check the declaration before submitting.',
                    options: { required: true }
                  }
                ]
        }
      ]
    },
    { basePath: slug },
    { formsService: { getFormMetadata: async () => ({}) } },
    { DeclarationPageController }
  )
  const server = Hapi.server()
  let state = { $$__referenceNumber: 'TEST-REF', applicantName: 'Test Applicant', ...previousAnswers }
  await server.register([
    {
      plugin: Yar,
      options: { cookieOptions: { password: 'test-password-with-at-least-32-characters', isSecure: false } }
    },
    {
      name: 'forms-engine-plugin',
      register(pluginServer) {
        pluginServer.expose('cacheService', {
          getState: async () => structuredClone(state),
          getFlash: () => undefined,
          setState: async (_request, nextState) => {
            state = structuredClone(nextState)
            return state
          }
        })
      }
    }
  ])
  server.auth.scheme('test-session', () => ({
    authenticate: (_request, h) => h.authenticated({ credentials: { crn: 'test-crn', sbi: 'test-sbi' } })
  }))
  server.auth.strategy('test-session', 'test-session')
  server.ext('onPreHandler', (request, h) => {
    request.app.model = model
    return h.continue
  })
  server.decorate('toolkit', 'view', function (name, viewModel) {
    return this.response(render[name](viewModel).html())
  })
  server.route(getRoutes({ auth: 'test-session' }, { auth: 'test-session' }))
  await server.initialize()
  return {
    server,
    slug,
    state: () => state,
    get: () => server.inject(url),
    post: (payload) =>
      server.inject({
        method: 'POST',
        url,
        payload: payload.toString(),
        headers: { 'content-type': 'application/x-www-form-urlencoded' }
      })
  }
}

function declarationPayload(html, { agree = true } = {}) {
  const $ = load(html)
  const payload = new URLSearchParams()
  $('main form input').each((_, input) => {
    const { type, name, value } = input.attribs
    if (type === 'hidden' || (type === 'checkbox' && (name !== 'agreement' || agree))) {
      payload.append(name, value)
    }
  })
  return payload
}

describe('Declaration POST through the forms engine', () => {
  let journey

  beforeEach(() => {
    submitGrantApplication.mockResolvedValue({ status: 204 })
  })

  afterEach(async () => {
    await journey?.server.stop()
    vi.clearAllMocks()
  })

  it.each([
    [declarationView, { guidanceRead: true, isRenewal: false, quotedFlag: true, guidanceTitle: 'Water & land' }],
    [woodlandView, { guidanceRead: true, includedAllEligibleWoodland: true, applicationConfirmation: true }]
  ])('sends only valid component answers and the posted flags from %s', async (view, flags) => {
    journey = await createJourney(view)
    const page = await journey.get()
    expect(page.statusCode).toBe(200)

    const payload = declarationPayload(page.payload)
    if (view === declarationView) {
      expect(payload.getAll('agreement').sort()).toEqual(['true', 'unchecked'])
    }
    payload.append('applicantName', 'Do not replace the saved applicant')
    payload.append('unconfiguredFlag', 'true')

    const response = await journey.post(payload)

    expect(response.headers.location).toBe(`/${journey.slug}/confirmation`)
    expect(submitGrantApplication).toHaveBeenCalledOnce()
    const [code, submission] = submitGrantApplication.mock.calls[0]
    expect(code).toBe(journey.slug)
    expect(submission.answers).toEqual({
      ...(view === woodlandView
        ? { landParcels: [], payments: { agreement: [] }, totalAgreementPaymentPence: 0 }
        : { referenceNumber: 'TEST-REF' }),
      applicantName: 'Test Applicant',
      ...(view === declarationView && { agreement: true }),
      ...flags
    })
    for (const flag of Object.keys(flags)) {
      expect(journey.state()).not.toHaveProperty(flag)
    }
    expect(persistSubmissionToApi).toHaveBeenCalledOnce()
  })

  it.each(['unchecked', 'omitted'])('allows retry after a saved declaration is submitted %s', async (checkbox) => {
    journey = await createJourney(declarationView, { agreement: true })
    const initialPage = await journey.get()
    const payload = declarationPayload(initialPage.payload, { agree: false })
    if (checkbox === 'omitted') {
      payload.delete('agreement')
    }
    payload.append('action', 'send')

    const invalid = await journey.post(payload)

    expect(invalid.statusCode).toBe(200)
    expect(load(invalid.payload)('.govuk-error-summary a').attr('href')).toBe('#agreement')
    expect(submitGrantApplication).not.toHaveBeenCalled()
    expect(load(invalid.payload)('input[type="checkbox"][name="agreement"]').attr('checked')).toBeUndefined()

    const result = await journey.post(declarationPayload(invalid.payload))

    expect(result.headers.location).toBe('/example-grant/confirmation')
    expect(submitGrantApplication).toHaveBeenCalledOnce()
    expect(submitGrantApplication.mock.calls[0][1].answers).toMatchObject({ agreement: true, guidanceRead: true })
  })

  it.each(['changed', 'duplicated', 'missing'])('does not submit a %s hidden value', async (change) => {
    journey = await createJourney()
    const page = await journey.get()
    const payload = declarationPayload(page.payload)
    if (change === 'changed') {
      payload.set('guidanceRead', 'false')
    } else if (change === 'duplicated') {
      payload.append('guidanceRead', 'false')
    } else {
      payload.delete('guidanceRead')
    }

    const response = await journey.post(payload)

    expect(response.statusCode).toBe(303)
    expect(response.headers.location).toBe('/example-grant/declaration')
    expect(submitGrantApplication).not.toHaveBeenCalled()
  })
})
