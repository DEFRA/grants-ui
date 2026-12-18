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
import { enableRepeatTaskContext } from '~/src/server/task-list/repeat-task-context.js'
import { enableMultiPageRepeat } from './multi-page-repeat.js'
import { enableRepeatPageItemNames } from './repeat-page-item-names.js'
import { enableRepeatNumberFormatting } from './repeat-page-number-formatting.js'
import { enableRepeatListTable } from './repeat-page-list-table.js'
import { enableEmptyRepeatList } from './repeat-page-empty-list.js'
import { persistFormatting } from '../helpers/state/persist-formatting.js'

export const LINEAR_EXAMPLE = 'example-grant-with-multi-page-repeater'
export const TASK_LIST_EXAMPLE = 'example-grant-with-multi-page-repeater-task-list'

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

/** The examples ask only required questions; adds an optional one to the last item page. */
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

const CONTROLLERS = {
  CheckResponsesPageController,
  RepeatItemPageController,
  TaskListPageController,
  TaskPageController
}
const ENGINE_CONTROLLERS = new Set(['StartPageController', 'RepeatPageController'])

/**
 * Loads an example grant definition the way the forms service does.
 * @param {string} name
 * @param {(definition: any) => void} [change] - Applied before page config is hoisted
 */
export function loadExampleDefinition(name, change = () => {}) {
  const path = `compose/config-broker/example-grants/${name}/grants-ui/${name}.yaml`
  const definition = parse(readFileSync(path, 'utf8'))
  change(definition)
  hoistPageConfig(definition)
  validateMultiPageRepeaters(definition)
  validateRepeatListTables(definition)
  return definition
}

/**
 * Runs an example grant through the installed forms engine with the repeat page
 * additions the request pipeline applies, in the same order.
 * @param {string} name
 * @param {(definition: any) => void} [change]
 */
export function createRepeaterJourney(name, change) {
  const definition = loadExampleDefinition(name, change)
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
  let state = { $$__referenceNumber: 'test-reference', projectName: 'Test project' }
  const cacheService = {
    getState: async () => structuredClone(state),
    setState: async (_request, updated) => {
      state = structuredClone(updated)
      return updated
    },
    getFlash: () => undefined
  }
  const response = (values) => ({
    statusCode: 200,
    ...values,
    code(statusCode) {
      this.statusCode = statusCode
      return this
    }
  })
  const h = {
    continue: Symbol('continue'),
    redirect: (location) => response({ location }),
    view: (viewName, viewModel) => response({ viewName, viewModel })
  }

  return {
    model,
    taskViewModel: { serviceUrl: '/grant', page: { def: model.def } },
    state: () => state,
    setBusinesses(otherBusinesses) {
      state = { ...state, otherBusinesses }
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
        yar: { flash: () => [] },
        server: { plugins: { 'forms-engine-plugin': { cacheService } } }
      }
      const onRequest = (_request, _h, context) => {
        persistFormatting(request, context)
        enableEmptyRepeatList(request)
        enableRepeatPageItemNames(request)
        enableRepeatNumberFormatting(request)
        enableRepeatTaskContext(request)
        enableMultiPageRepeat(request)
        enableRepeatListTable(request)
        return h.continue
      }
      return redirectOrMakeHandler(request, h, onRequest, (page, context) => {
        const isRepeat = page instanceof RepeatPageController
        let factory = method === 'get' ? 'makeGetRouteHandler' : 'makePostRouteHandler'
        if (isRepeat && request.path.endsWith('/summary')) {
          factory = method === 'get' ? 'makeGetListSummaryRouteHandler' : 'makePostListSummaryRouteHandler'
        } else if (isRepeat && request.path.endsWith('/confirm-delete')) {
          factory = method === 'get' ? 'makeGetItemDeleteRouteHandler' : 'makePostItemDeleteRouteHandler'
        }
        return page[factory]()(request, context, h)
      })
    }
  }
}

/**
 * The examples show their list of added items as a table. This runs the linear
 * example without it, which leaves the standard list of cards.
 * @param {(definition: any) => void} [change]
 */
export function createCardListJourney(change = () => {}) {
  return createRepeaterJourney(LINEAR_EXAMPLE, (definition) => {
    delete definition.pages.find(({ path }) => path === '/other-businesses').config
    change(definition)
  })
}
