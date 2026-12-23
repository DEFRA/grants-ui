import { readFileSync } from 'node:fs'
import { parse } from 'yaml'
import { FormModel } from '@defra/forms-engine-plugin/engine/models/FormModel.js'
import { redirectOrMakeHandler } from '@defra/forms-engine-plugin/engine/routes/index.js'
import { RepeatPageController } from '@defra/forms-engine-plugin/controllers/RepeatPageController.js'
import CheckResponsesPageController from '~/src/server/check-responses/check-responses.controller.js'
import RepeatItemPageController from '~/src/server/common/repeater/repeat-item-page.controller.js'
import { hoistPageConfig } from '~/src/server/common/forms/services/form.js'
import { validateMultiPageRepeaters } from '~/src/server/common/repeater/validate-multi-page-repeaters.js'
import { validateRepeatListTables } from '~/src/server/common/repeater/validate-repeat-list-tables.js'
import TaskListPageController from '~/src/server/task-list/task-list-page.controller.js'
import TaskPageController from '~/src/server/task-list/task-page.controller.js'
import { enableRepeatPage } from './enable-repeat-page.js'
import { findListOutsideLimits } from './repeat-list-limits.js'
import { persistFormatting } from '../helpers/state/persist-formatting.js'

const EXAMPLE = 'example-grant-with-multi-page-repeater'
export const TASK_LIST_JOURNEY = 'a task list'
export const LINEAR_JOURNEY = 'a linear journey'

export const BUSINESS_1 = '11111111-1111-4111-8111-111111111111'
export const BUSINESS_2 = '22222222-2222-4222-8222-222222222222'

export const detailsAnswers = { action: 'validate', businessName: 'East Farm Ltd', businessPostcode: 'LS8 1AA' }
export const cropsAnswers = { action: 'validate', cropsIrrigated: ['ARABLE'] }
export const landAnswers = { action: 'validate', irrigatedArea: '100.50' }

export const detailsOnlyBusiness = (itemId) => ({ itemId, businessName: 'East Farm Ltd', businessPostcode: 'LS8 1AA' })
export const completeBusiness = (itemId) => ({
  ...detailsOnlyBusiness(itemId),
  cropsIrrigated: ['ARABLE'],
  irrigatedArea: 100.5
})

/** The example asks only required questions; adds an optional one to the last item page. */
export const addOptionalNotes = (definition) => {
  definition.pages
    .find(({ path }) => path === '/business-irrigated-land')
    .components.push({
      type: 'MultilineTextField',
      name: 'irrigationNotes',
      title: 'Irrigation notes',
      id: '0d29ce55-3932-4745-828c-47115fead1bd',
      options: { required: false }
    })
}

/** The example as a single-page repeater that keeps the engine's list of cards. */
export const singlePageCardList = (definition) => {
  definition.pages = definition.pages.filter(({ controller }) => controller !== 'RepeatItemPageController')
  delete definition.pages.find(({ path }) => path === '/other-businesses').config
}

/**
 * Submits every step of an item, which saves it.
 * @param {ReturnType<typeof createRepeaterJourney>} journey
 * @param {string} firstStep - The repeat page path for the item
 * @param {{ details?: object, crops?: object, land?: object }} [changed] - Answers that differ from the standard ones
 * @returns The response to the last step
 */
export async function submitEveryStep(journey, firstStep, changed = {}) {
  const post = (payload) => ({ method: 'post', payload })
  const details = await journey.dispatch(firstStep, post({ ...detailsAnswers, ...changed.details }))
  const crops = await journey.dispatch(details.location, post({ ...cropsAnswers, ...changed.crops }))
  return journey.dispatch(crops.location, post({ ...landAnswers, ...changed.land }))
}

const CONTROLLERS = {
  CheckResponsesPageController,
  RepeatItemPageController,
  TaskListPageController,
  TaskPageController
}
const ENGINE_CONTROLLERS = new Set(['StartPageController', 'RepeatPageController'])
const ROUTE_HANDLERS = {
  get: { page: 'makeGetRouteHandler', list: 'makeGetListSummaryRouteHandler', remove: 'makeGetItemDeleteRouteHandler' },
  post: {
    page: 'makePostRouteHandler',
    list: 'makePostListSummaryRouteHandler',
    remove: 'makePostItemDeleteRouteHandler'
  }
}

/** The handler the engine's routes would use for the request. */
function getRouteHandler(page, request) {
  const handlers = ROUTE_HANDLERS[request.method]
  const isRepeat = page instanceof RepeatPageController
  if (isRepeat && request.path.endsWith('/summary')) {
    return page[handlers.list]()
  }
  if (isRepeat && request.path.endsWith('/confirm-delete')) {
    return page[handlers.remove]()
  }
  return page[handlers.page]()
}

/** A response toolkit that records what the handler returned. */
function createToolkit() {
  const response = (values) => ({
    statusCode: 200,
    ...values,
    code(statusCode) {
      this.statusCode = statusCode
      return this
    }
  })
  return {
    continue: Symbol('continue'),
    redirect: (location) => response({ location }),
    view: (viewName, viewModel) => response({ viewName, viewModel })
  }
}

/**
 * Loads the example grant's definition the way the forms service does. The
 * example is a task list; a linear journey is the same pages without it.
 * The example takes its limits from the range for an earlier answer. That is
 * left out unless asked for, so journeys run on the repeat page's own limits.
 * @param {string} journey - TASK_LIST_JOURNEY or LINEAR_JOURNEY
 * @param {(definition: any) => void} [change] - Applied before page config is hoisted
 * @param {{ limitsFromRange?: boolean }} [options]
 */
export function loadExampleDefinition(journey, change = () => {}, { limitsFromRange = false } = {}) {
  const path = `compose/config-broker/example-grants/${EXAMPLE}/grants-ui/${EXAMPLE}.yaml`
  const definition = parse(readFileSync(path, 'utf8'))
  if (journey === LINEAR_JOURNEY) {
    delete definition.metadata.tasklist
    definition.sections = []
    definition.pages = definition.pages.filter(({ controller }) => controller !== 'TaskListPageController')
    for (const page of definition.pages) {
      delete page.section
      if (page.controller === 'TaskPageController') {
        delete page.controller
      }
    }
  }
  if (!limitsFromRange) {
    delete definition.pages.find((page) => page.path === '/other-businesses').config.list.rangeFromState
  }
  change(definition)
  hoistPageConfig(definition)
  validateMultiPageRepeaters(definition)
  validateRepeatListTables(definition)
  return definition
}

/**
 * Runs the example grant through the installed forms engine with the repeat
 * page additions the request pipeline applies.
 * @param {string} journey - TASK_LIST_JOURNEY or LINEAR_JOURNEY
 * @param {(definition: any) => void} [change]
 * @param {{ limitsFromRange?: boolean }} [options]
 */
export function createRepeaterJourney(journey, change, options) {
  const definition = loadExampleDefinition(journey, change, options)
  // Pages after Check answers need services these journeys do not use.
  for (const page of definition.pages) {
    if (!(page.controller in CONTROLLERS) && !ENGINE_CONTROLLERS.has(page.controller)) {
      delete page.controller
    }
  }

  const model = new FormModel(
    definition,
    { basePath: 'grant' },
    { formsService: { getFormMetadata: async () => ({}) } },
    CONTROLLERS
  )
  let state = { $$__referenceNumber: 'test-reference', projectName: 'Test project', numberOfBusinesses: 'TWO_TO_THREE' }
  const session = new Map()
  const yar = {
    flash: () => [],
    get: (key) => session.get(key),
    set: (key, value) => session.set(key, structuredClone(value)),
    clear: (key) => session.delete(key)
  }
  const cacheService = {
    getState: async () => structuredClone(state),
    setState: async (_request, updated) => {
      state = structuredClone(updated)
      return updated
    },
    getFlash: () => undefined
  }
  const h = createToolkit()

  return {
    model,
    taskViewModel: { serviceUrl: '/grant', page: { def: model.def } },
    state: () => state,
    setBusinesses(otherBusinesses) {
      state = { ...state, otherBusinesses }
    },
    setState(values) {
      state = { ...state, ...values }
    },
    async dispatch(path, { method = 'get', payload } = {}) {
      const url = new URL(path, 'http://localhost')
      const [pagePath, itemId] = url.pathname.replace('/grant/', '').split('/')
      const request = {
        method,
        payload,
        url,
        path: url.pathname,
        query: Object.fromEntries(url.searchParams),
        params: { slug: 'grant', path: pagePath, itemId: itemId === 'summary' ? undefined : itemId },
        app: { model },
        yar,
        server: { plugins: { 'forms-engine-plugin': { cacheService } } }
      }
      const onRequest = (_request, _h, context) => {
        const listOutsideLimits = findListOutsideLimits(request, context)
        if (listOutsideLimits) {
          return h.redirect(listOutsideLimits)
        }
        persistFormatting(request, context)
        enableRepeatPage(request)
        return h.continue
      }
      return redirectOrMakeHandler(request, h, onRequest, (page, context) =>
        getRouteHandler(page, request)(request, context, h)
      )
    }
  }
}
