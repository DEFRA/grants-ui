import { QuestionPageController } from '@defra/forms-engine-plugin/controllers/QuestionPageController.js'
import { proceed } from '@defra/forms-engine-plugin/engine/helpers.js'
import Joi from 'joi'
import { SystemError } from '~/src/server/common/utils/errors/SystemError.js'
import { applyTaskPageViewModel, getTaskListPath } from '~/src/server/task-list/task-list.helper.js'
import {
  findIncompleteItemPage,
  getRepeatItemPageDefs,
  getRepeatItemPages,
  getRepeatListHref,
  getRepeatPagePath,
  proceedToItemOrList
} from '../helpers/multi-page-repeat.js'

/**
 * Asks further questions for an item in a RepeatPageController list, so one
 * item can span several pages. Answers are saved into the item, never top-level
 * state, so they are submitted, removed and summarised with it.
 *
 * YAML usage, following the repeat page:
 *   - path: /vehicle-details
 *     controller: RepeatItemPageController
 *     config:
 *       repeatPage: /vehicles
 *
 * See src/server/common/helpers/multi-page-repeat.js.
 */
export default class RepeatItemPageController extends QuestionPageController {
  /**
   * @param {any} model - The form model
   * @param {any} pageDef - The page definition
   */
  constructor(model, pageDef) {
    super(model, pageDef)
    const repeatPageDef = resolveRepeatPageDef(model.def, pageDef.path)

    this.repeatPagePath = repeatPageDef.path
    this.repeat = repeatPageDef.repeat
    // Item pages are only asked when their repeat page is.
    this.condition ??= repeatPageDef.condition ? model.conditions[repeatPageDef.condition] : undefined

    // Answers live in list items, so the journey's state checks must not expect
    // them at the top level. The last item page is behind every item page in the
    // walk, so it requires every item to be complete before later pages.
    const itemPageDefs = getRepeatItemPageDefs(model.def, repeatPageDef.path)
    const { name } = this.repeat.options
    this.collection.stateSchema =
      itemPageDefs.at(-1)?.path === pageDef.path
        ? Joi.object({
            [name]: Joi.array().custom((list, helpers) => {
              const incompleteIndex = helpers.original.findIndex((item) =>
                findIncompleteItemPage(this.repeatPage, item)
              )
              return incompleteIndex === -1
                ? list
                : helpers.message({
                    custom: `Complete ${this.repeat.options.title.toLowerCase()} ${incompleteIndex + 1}`
                  })
            })
          })
        : Joi.object()
  }

  /**
   * @returns {import('@defra/forms-engine-plugin/controllers/RepeatPageController.js').RepeatPageController}
   */
  get repeatPage() {
    return /** @type {any} */ (this.model.pageMap.get(this.repeatPagePath))
  }

  /**
   * @param {Record<string, any>} state
   * @returns {Record<string, any>[]}
   */
  getListFromState(state) {
    const list = state[this.repeat.options.name]
    return Array.isArray(list) ? list : []
  }

  /**
   * @param {Record<string, any>[]} list
   * @param {string} [itemId]
   */
  getItemFromList(list, itemId) {
    return list.find((item) => item.itemId === itemId)
  }

  /**
   * @param {any} request
   * @param {Record<string, any>} state
   */
  getItem(request, state) {
    return this.getItemFromList(this.getListFromState(state), this.getItemId(request))
  }

  /**
   * Whether an item has an answer for each required question on this page.
   * Answers were validated when saved.
   * @param {Record<string, unknown>} item
   */
  isItemComplete(item) {
    return getRequiredFields(this.collection.fields).every((field) => field.getFormValueFromState(item) !== undefined)
  }

  getFormDataFromState(request, state) {
    const item = this.getItem(request, state)
    return {
      ...this.getFormParams(request),
      ...(item ? this.collection.getFormDataFromState(item) : {})
    }
  }

  /**
   * @param {FormContextRequest} request
   * @param {FormSubmissionState} state
   * @param {FormPayload} payload
   * @returns {FormState}
   */
  getStateFromValidForm(request, state, payload) {
    const list = this.getListFromState(state)
    const item = this.getItem(request, state)
    if (!item) {
      // Handlers send requests for a missing item back to the list.
      return {}
    }

    const answers = this.collection.getStateFromValidForm(payload)
    const updatedList = list.map((listItem) => (listItem === item ? { ...item, ...answers } : listItem))
    // The engine's state types do not describe repeat lists.
    return /** @type {FormState} */ (/** @type {unknown} */ ({ [this.repeat.options.name]: updatedList }))
  }

  getViewModel(request, context, translator) {
    const viewModel = super.getViewModel(request, context, translator)
    const list = this.getListFromState(context.state)
    const itemId = this.getItemId(request)
    const itemCaption = `${this.repeat.options.title} ${list.findIndex((item) => item.itemId === itemId) + 1}`
    const itemViewModel = {
      ...viewModel,
      sectionTitle: viewModel.sectionTitle ? `${viewModel.sectionTitle}: ${itemCaption}` : itemCaption
    }

    return this.pageDef.section && getTaskListPath(this.model)
      ? applyTaskPageViewModel(itemViewModel, this.pageDef, !!request.query.returnUrl)
      : itemViewModel
  }

  /**
   * Back to the item's previous page, or wherever the user came from to change an answer.
   */
  getBackLink(request) {
    const { returnUrl } = request.query
    if (returnUrl) {
      return { text: 'Back', href: returnUrl }
    }

    const { repeatPage } = this
    const itemPages = [repeatPage, ...getRepeatItemPages(repeatPage)]
    // By path: handlers may call this on a request-local receiver.
    const previousPage = itemPages[itemPages.findIndex(({ path }) => path === this.path) - 1]
    return { text: 'Back', href: previousPage.getHref(`${previousPage.path}/${this.getItemId(request)}`) }
  }

  makeGetRouteHandler() {
    const handler = super.makeGetRouteHandler()
    /**
     * @param {FormRequest} request
     * @param {FormContext} context
     * @param {FormResponseToolkit} h
     */
    return async (request, context, h) =>
      this.getItem(request, context.state) ? handler(request, context, h) : this.proceedToList(request, h)
  }

  makePostRouteHandler() {
    /**
     * @param {FormRequestPayload} request
     * @param {FormContext} context
     * @param {FormResponseToolkit} h
     */
    return async (request, context, h) => {
      if (!this.getItem(request, context.state)) {
        return this.proceedToList(request, h)
      }

      const itemPage = Object.create(this)
      itemPage.proceed = (req, toolkit) => proceedToItemOrList(this.repeatPage, req, context, toolkit)
      return super.makePostRouteHandler.call(itemPage)(request, context, h)
    }
  }

  /**
   * The list adds a first item when empty, so it is the entry point for a missing item.
   */
  proceedToList(request, h) {
    return proceed({ method: request.method, query: {} }, h, getRepeatListHref(this.repeatPage, request))
  }
}

/**
 * Required fields, including the required parts of compound fields.
 * @param {any[]} fields
 * @returns {any[]}
 */
function getRequiredFields(fields) {
  return fields
    .filter((field) => field.options?.required !== false)
    .flatMap((field) => (field.collection ? getRequiredFields(field.collection.fields) : [field]))
}

/**
 * Item pages must directly follow their repeat page: the journey walk reaches
 * them from it and its list summary continues after the last of them.
 * @param {any} def - The form definition
 * @param {string} path - The item page path
 */
function resolveRepeatPageDef(def, path) {
  const repeatPagePath = getRepeatPagePath(def, path)
  const pageIndex = def.pages.findIndex((page) => page.path === path)
  const repeatPageIndex = def.pages.findIndex((page) => page.path === repeatPagePath)
  const repeatPageDef = def.pages[repeatPageIndex]

  if (repeatPageDef?.controller !== 'RepeatPageController') {
    throw configError(path, 'config.repeatPage must be the path of a RepeatPageController page')
  }

  const pagesBetween = def.pages.slice(repeatPageIndex + 1, pageIndex)
  if (
    repeatPageIndex > pageIndex ||
    pagesBetween.some((page) => getRepeatPagePath(def, page.path) !== repeatPagePath)
  ) {
    throw configError(path, `item pages must directly follow their repeat page ${repeatPagePath}`)
  }

  return repeatPageDef
}

/**
 * @param {string} path
 * @param {string} detail
 */
function configError(path, detail) {
  return new SystemError({
    message: `Invalid RepeatItemPageController config for ${path}: ${detail}`,
    source: 'RepeatItemPageController',
    reason: 'repeat_item_page_config_invalid',
    status: 500
  })
}

/**
 * @import { FormContext, FormContextRequest, FormPayload, FormRequest, FormRequestPayload, FormResponseToolkit, FormState, FormSubmissionState } from '@defra/forms-engine-plugin/types'
 */
