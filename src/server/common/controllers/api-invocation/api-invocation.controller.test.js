import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parse } from 'yaml'
import { QuestionPageController } from '@defra/forms-engine-plugin/controllers/QuestionPageController.js'
import { config } from '~/src/config/config.js'
import { catchAll } from '~/src/server/common/helpers/errors.js'
import { log } from '~/src/server/common/helpers/logging/log.js'
import { clearCachedApiAuthProviders } from '~/src/server/common/services/api-invocation/api-invocation-auth.js'
import { ExternalApiError } from '~/src/server/common/utils/errors/ExternalApiError.js'
import { SystemError } from '~/src/server/common/utils/errors/SystemError.js'
import ScoreResultsTaskPageController from '~/src/server/non-land-grants/water-management/controllers/score-results-task-page.controller.js'
import {
  scoreApiInvocation,
  scoreDerivedState,
  scoreResponse,
  scoreState
} from '~/src/server/common/services/api-invocation/__fixtures__/water-management.js'
import ApiInvocationController from './api-invocation.controller.js'
import ApiInvocationTaskPageController from './api-invocation-task-page.controller.js'

vi.mock('~/src/server/common/helpers/retry.js', () => ({
  retry: vi.fn((operation) => operation())
}))

vi.mock('~/src/server/common/helpers/auth/service-token.js', () => ({
  getWebIdentityTokenProvider: vi.fn(() => ({})),
  getServiceToken: vi.fn().mockResolvedValue('mock-token')
}))

vi.mock('~/src/server/common/helpers/auth/scoring-service-token.js', () => ({
  getScoringServiceToken: vi.fn().mockResolvedValue('mock-token')
}))

const PATH = '/score-results'
const pageDef = { path: PATH, title: 'Score results', section: 'project' }

/**
 * @param {object} [pageConfig]
 */
const buildModel = (pageConfig = { derivedState: scoreDerivedState(), apiInvocation: scoreApiInvocation() }) => ({
  basePath: 'water-management',
  def: { metadata: { pageConfig: { [PATH]: pageConfig } } }
})

/**
 * Builds a controller the way the forms engine does, plus the fields the test double of
 * QuestionPageController does not set.
 * @template T
 * @param {new (...args: any[]) => T} Controller
 * @param {object} [model]
 * @returns {any}
 */
const build = (Controller, model = buildModel()) => {
  const controller = /** @type {any} */ (new Controller(model, pageDef))
  controller.path = PATH
  controller.pageDef = pageDef
  controller.model = model
  controller.setState = vi.fn(async (_request, state) => JSON.parse(JSON.stringify(state)))
  return controller
}

const jsonResponse = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

describe('ApiInvocationController', () => {
  /** @type {import('vitest').Mock} */
  let fetchMock
  let h

  beforeEach(() => {
    clearCachedApiAuthProviders()
    vi.mocked(log).mockClear()
    const originalGet = config.get.bind(config)
    vi.spyOn(config, 'get').mockImplementation((key) => {
      if (key === 'cdpEnvironment') {
        return 'local'
      }
      if (key === 'apiInvocation.localCdpServiceUrl') {
        return 'http://mockserver:1080'
      }
      return originalGet(key)
    })
    fetchMock = vi.fn(async () => jsonResponse(200, scoreResponse()))
    vi.stubGlobal('fetch', fetchMock)
    h = { view: vi.fn().mockReturnValue('mocked-view') }
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  const contextFor = (controller, state = scoreState()) => ({ relevantPages: [controller], state })

  describe('construction (form load)', () => {
    it('reads and freezes the page apiInvocation config', () => {
      const controller = build(ApiInvocationController)
      expect(controller.apiInvocation).toEqual(scoreApiInvocation())
      expect(Object.isFrozen(controller.apiInvocation)).toBe(true)
    })

    it('throws a clear error for invalid apiInvocation config', () => {
      const apiInvocation = {
        ...scoreApiInvocation(),
        auth: {
          strategy: 'api-key',
          clientIdEnv: 'API_CREDENTIALS_FOO_CLIENT_ID',
          clientSecretEnv: 'SESSION_COOKIE_PASSWORD'
        }
      }
      expect(() =>
        build(ApiInvocationController, buildModel({ derivedState: scoreDerivedState(), apiInvocation }))
      ).toThrow(/^Invalid apiInvocation config for \/score-results: "auth.clientSecretEnv"/)
    })

    it('throws when the page has no apiInvocation config', () => {
      expect(() => build(ApiInvocationController, buildModel({ derivedState: scoreDerivedState() }))).toThrow(
        SystemError
      )
    })

    it('loads the example grant with API invocation', () => {
      const definition = parse(
        readFileSync(
          'compose/config-broker/example-grants/example-grant-with-api-invocation/grants-ui/example-grant-with-api-invocation.yaml',
          'utf8'
        )
      )
      const page = definition.pages.find((candidate) => candidate.path === PATH)
      const summary = definition.pages.find((candidate) => candidate.controller === 'CheckResponsesPageController')

      expect(page.controller).toBe('ApiInvocationController')
      const controller = build(ApiInvocationController, buildModel(page.config))
      expect(controller.apiInvocation).toMatchObject({
        service: { cdpService: 'grants-scoring-api' },
        path: '/example-grant-with-api-invocation/score',
        query: { businessesUsingWater: 'businessesUsingWater' },
        response: { totalScore: 'totalScore' }
      })
      expect(controller.derivedState).toEqual({
        stateKeys: ['totalScore'],
        calculationInputs: ['businessesUsingWater'],
        requiresAcknowledgement: true
      })
      expect(summary.config.derivedStatePages).toContain(PATH)
    })

    it('has a GAS definition that accepts what the example grant submits', () => {
      const definition = parse(
        readFileSync(
          'compose/config-broker/example-grants/example-grant-with-api-invocation/grants-ui/example-grant-with-api-invocation.yaml',
          'utf8'
        )
      )
      const gas = JSON.parse(
        readFileSync('compose/config-broker/example-grants/example-grant-with-api-invocation/gas/gas.json', 'utf8')
      )
      const questions = gas.phases.find((phase) => phase.code === 'PRE_AWARD').questions
      const answerValues = definition.lists[0].items.map((item) => item.value)

      expect(gas.code).toBe('example-grant-with-api-invocation')
      // The submitted answers are the reference number, the question answer and the saved score.
      expect([...questions.required].sort()).toEqual(['businessesUsingWater', 'referenceNumber', 'totalScore'])
      expect(Object.keys(questions.properties).sort()).toEqual([
        'businessesUsingWater',
        'referenceNumber',
        'totalScore'
      ])
      expect(questions.properties.businessesUsingWater.enum).toEqual(answerValues)
    })

    it('requires calculationInputs so Check answers never calls the API', () => {
      const { calculationInputs: _omitted, ...derivedState } = scoreDerivedState()
      expect(() =>
        build(ApiInvocationController, buildModel({ derivedState, apiInvocation: scoreApiInvocation() }))
      ).toThrow('derivedState.calculationInputs is required')
    })
  })

  describe('makeGetRouteHandler', () => {
    it('refreshes state from the configured API and renders the view', async () => {
      const controller = build(ApiInvocationController)
      const context = contextFor(controller)

      const result = await controller.makeGetRouteHandler()({}, context, h)

      expect(fetchMock).toHaveBeenCalledTimes(1)
      const url = new URL(fetchMock.mock.calls[0][0])
      expect(`${url.origin}${url.pathname}`).toBe('http://mockserver:1080/scoring/water-management')
      expect(Object.fromEntries(url.searchParams)).toEqual({
        sectorsIrrigated: 'Soft & Cane Fruit',
        easting: '286394',
        northing: '286394',
        businessesUsingWater: 'FIVE_OR_MORE',
        planning: 'NN',
        abstraction: 'NN'
      })
      expect(controller.setState).toHaveBeenCalledTimes(1)
      expect(context.state.additionalAnswers).toEqual(scoreResponse())
      expect(h.view).toHaveBeenCalledWith(controller.viewName, controller.getViewModel({}, context))
      expect(result).toBe('mocked-view')
    })

    it('lets an upstream failure reach the global handler as an ExternalApiError, logged once', async () => {
      fetchMock.mockResolvedValue(jsonResponse(503, { message: 'Scoring unavailable' }))
      const controller = build(ApiInvocationController)
      const context = contextFor(controller)

      const error = await controller
        .makeGetRouteHandler()({}, context, h)
        .catch((caught) => caught)

      expect(error).toBeInstanceOf(ExternalApiError)
      expect(controller.setState).not.toHaveBeenCalled()
      expect(log).not.toHaveBeenCalled()

      const errorRequest = { response: error }
      const toolkit = { view: vi.fn().mockReturnThis(), code: vi.fn().mockReturnThis(), request: { app: {} } }
      catchAll(errorRequest, toolkit)

      expect(log).toHaveBeenCalledTimes(1)
      expect(log).toHaveBeenCalledWith(
        error.logCode,
        expect.objectContaining({
          reason: 'api_http_failure',
          upstreamStatus: 503,
          endpoint: 'http://mockserver:1080/scoring/water-management'
        }),
        errorRequest
      )
      expect(toolkit.view).toHaveBeenCalledWith('errors/500', { supportEmail: null })
      expect(toolkit.code).toHaveBeenCalledWith(500)
    })
  })

  describe('freshness', () => {
    it('does not call the API again while the configured inputs are unchanged', async () => {
      const controller = build(ApiInvocationController)
      const context = contextFor(controller)
      // Saved state goes through JSON, as it does when persisted.
      context.state = JSON.parse(JSON.stringify(await controller.refreshState({}, context)))
      fetchMock.mockClear()

      context.state = { ...context.state, unrelatedAnswer: 'changed' }
      await expect(controller.isStateStale({}, context)).resolves.toBe(false)
      await controller.makeGetRouteHandler()({}, context, h)

      expect(fetchMock).not.toHaveBeenCalled()
    })

    it('recalculates after an input changes', async () => {
      const controller = build(ApiInvocationController)
      const context = contextFor(controller)
      context.state = await controller.refreshState({}, context)
      fetchMock.mockClear()
      fetchMock.mockResolvedValue(jsonResponse(200, { ...scoreResponse(), totalScore: 95 }))

      context.state = { ...context.state, havePlanningPermission: 'YY' }
      await expect(controller.isStateStale({}, context)).resolves.toBe(true)
      expect(fetchMock).not.toHaveBeenCalled()
      await controller.makeGetRouteHandler()({}, context, h)

      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(new URL(fetchMock.mock.calls[0][0]).searchParams.get('planning')).toBe('YY')
      expect(context.state.additionalAnswers.totalScore).toBe(95)
    })

    it('recalculates with unchanged inputs after the apiInvocation config changes', async () => {
      const original = build(ApiInvocationController)
      const context = contextFor(original)
      context.state = JSON.parse(JSON.stringify(await original.refreshState({}, context)))
      fetchMock.mockClear()

      const changed = build(
        ApiInvocationController,
        buildModel({
          derivedState: scoreDerivedState(),
          apiInvocation: { ...scoreApiInvocation(), path: '/scoring/water-management-v2' }
        })
      )
      context.relevantPages = [changed]

      await expect(changed.isStateStale({}, context)).resolves.toBe(true)
      await changed.makeGetRouteHandler()({}, context, h)

      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(new URL(fetchMock.mock.calls[0][0]).pathname).toBe('/scoring/water-management-v2')
    })
  })

  describe('getCalculatedAnswers', () => {
    it('returns exactly the configured state keys', async () => {
      const controller = build(ApiInvocationController)
      fetchMock.mockResolvedValue(jsonResponse(200, { ...scoreResponse(), unrelatedField: 'ignored' }))

      await expect(controller.getCalculatedAnswers({}, scoreState())).resolves.toEqual(scoreResponse())
    })
  })
})

describe('ApiInvocationTaskPageController', () => {
  beforeEach(() => {
    clearCachedApiAuthProviders()
    const originalGet = config.get.bind(config)
    vi.spyOn(config, 'get').mockImplementation((key) => {
      if (key === 'cdpEnvironment') {
        return 'local'
      }
      if (key === 'apiInvocation.localCdpServiceUrl') {
        return 'http://mockserver:1080'
      }
      return originalGet(key)
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  it('extends ApiInvocationController via withTaskContext', () => {
    expect(ApiInvocationTaskPageController.prototype).toBeInstanceOf(ApiInvocationController)
  })

  it('matches ScoreResultsTaskPageController: same request, saved additionalAnswers and rendered page', async () => {
    // A view model shaped like the engine's, carrying the saved scores the score-results view renders.
    vi.spyOn(QuestionPageController.prototype, 'getViewModel').mockImplementation((_request, context) => ({
      pageTitle: 'Score results',
      serviceUrl: '/water-management',
      page: { def: { pages: [pageDef], metadata: {} }, model: { pages: [] } },
      additionalAnswers: context.state.additionalAnswers
    }))
    const run = async (Controller, pageConfig) => {
      const fetchMock = vi.fn(async () => jsonResponse(200, scoreResponse()))
      vi.stubGlobal('fetch', fetchMock)
      const controller = build(Controller, buildModel(pageConfig))
      const context = { relevantPages: [controller], state: scoreState() }
      const h = { view: vi.fn().mockReturnValue('mocked-view') }

      await controller.makeGetRouteHandler()({ query: {} }, context, h)

      const [url, options] = fetchMock.mock.calls[0]
      const parsed = new URL(url, 'http://relative.invalid')
      return {
        path: parsed.pathname,
        query: parsed.search,
        method: options.method,
        headers: options.headers,
        additionalAnswers: context.state.additionalAnswers,
        view: h.view.mock.calls
      }
    }

    const existing = await run(ScoreResultsTaskPageController, {
      derivedState: { ...scoreDerivedState(), calculationInputs: undefined }
    })
    const generic = await run(ApiInvocationTaskPageController, {
      derivedState: scoreDerivedState(),
      apiInvocation: scoreApiInvocation()
    })

    expect(generic.path).toBe('/scoring/water-management')
    expect(generic).toEqual(existing)
    expect(generic.additionalAnswers).toEqual(scoreResponse())
    expect(generic.view).toHaveLength(1)
    expect(generic.view[0][1]).toMatchObject({ pageTitle: 'Score results', additionalAnswers: scoreResponse() })
  })
})
