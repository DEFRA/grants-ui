import { QuestionPageController } from '@defra/forms-engine-plugin/controllers/QuestionPageController.js'
import { proceed, redirectPath } from '@defra/forms-engine-plugin/engine/helpers.js'
import Joi from 'joi'
import { applyTaskPageViewModel, getTaskListPath } from '~/src/server/task-list/task-list.helper.js'
import {
  enableItemPageAnswers,
  findIncompleteItemPage,
  getListTableConfig,
  getRepeatItemPageDefs,
  getRepeatItemPages,
  getRepeatListHref,
  proceedToItemOrList
} from './multi-page-repeat.js'
import { getRepeatItemContext } from './repeat-item-rows.js'

/**
 * Asks further questions for an item in a RepeatPageController list and saves
 * the answers into that item. See docs/MULTI-PAGE-REPEATERS.md.
 */
export default class RepeatItemPageController extends QuestionPageController {
  /**
   * @param {any} model
   * @param {any} pageDef
   */
  constructor(model, pageDef) {
    super(model, pageDef)
    const { repeatPage: repeatPagePath } = model.def.metadata.pageConfig[pageDef.path]
    const repeatPageDef = model.def.pages.find(({ path }) => path === repeatPagePath)
    const { name, title } = repeatPageDef.repeat.options

    this.repeatPagePath = repeatPagePath
    this.repeat = repeatPageDef.repeat
    this.condition = repeatPageDef.condition ? model.conditions[repeatPageDef.condition] : undefined
    this.itemSchema = this.collection.stateSchema

    // Answers live in list items, so the journey's state checks must not expect
    // them at the top level. The journey reaches the last item page after every
    // other page of the repeater, so it holds the checks on the whole list.
    const isLastItemPage = getRepeatItemPageDefs(model.def, repeatPagePath).at(-1)?.path === pageDef.path
    this.collection.stateSchema = isLastItemPage
      ? Joi.object({
          [name]: Joi.array()
            .min(repeatPageDef.repeat.schema.min)
            .custom((list, helpers) => {
              const unfinishedIndex = helpers.original.findIndex((item) =>
                findIncompleteItemPage(this.repeatPage, item)
              )
              return unfinishedIndex === -1
                ? list
                : helpers.message({ custom: `Complete ${title.toLowerCase()} ${unfinishedIndex + 1}` })
            })
        })
      : Joi.object()

    // The engine works out the state to save before the request pipeline runs,
    // and the repeat page cannot be reached until the model has all its pages.
    const { getFormContext } = model
    model.getFormContext = function (...args) {
      enableItemPageAnswers(this.pageMap.get(repeatPagePath))
      return getFormContext.apply(this, args)
    }
  }

  /**
   * @returns {import('@defra/forms-engine-plugin/controllers/RepeatPageController.js').RepeatPageController}
   */
  get repeatPage() {
    return /** @type {any} */ (this.model.pageMap.get(this.repeatPagePath))
  }

  getItem(request, state) {
    const { repeatPage } = this
    return repeatPage.getItemFromList(repeatPage.getListFromState(state), this.getItemId(request))
  }

  /**
   * An item is complete for this page when its answers pass the page's own
   * checks, which need every question to have been saved.
   * @param {Record<string, unknown>} item
   */
  isItemComplete(item) {
    return !this.itemSchema.validate(item, { allowUnknown: true }).error
  }

  getFormDataFromState(request, state) {
    const item = this.getItem(request, state)
    return {
      ...this.getFormParams(request),
      ...(item ? this.collection.getFormDataFromState(item) : {})
    }
  }

  getStateFromValidForm(request, state, payload) {
    const item = this.getItem(request, state)
    if (!item) {
      // Handlers send requests for a missing item back to the list.
      return {}
    }

    const answers = this.collection.getStateFromValidForm(payload)
    const list = this.repeatPage.getListFromState(state)
    return /** @type {any} */ ({
      [this.repeat.options.name]: list.map((listItem) => (listItem === item ? { ...item, ...answers } : listItem))
    })
  }

  getViewModel(request, context, translator) {
    const viewModel = super.getViewModel(request, context, translator)
    const list = this.repeatPage.getListFromState(context.state)
    const itemId = this.getItemId(request)
    const itemIndex = list.findIndex((item) => item.itemId === itemId)
    const itemViewModel = {
      ...viewModel,
      // Titles and questions can name the item from its answers
      context: getRepeatItemContext(context, list[itemIndex] ?? {}),
      sectionTitle: viewModel.sectionTitle || `${this.repeat.options.title} ${itemIndex + 1}`
    }

    return this.pageDef.section && getTaskListPath(this.model)
      ? applyTaskPageViewModel(itemViewModel, this.pageDef, !!request.query.returnUrl)
      : itemViewModel
  }

  getBackLink(request) {
    const { repeatPage } = this
    const { returnUrl } = request.query
    // The list href is the returnUrl itself when the user came from the list.
    // A list table walks the item's pages in order, so Back stays within them.
    if (!getListTableConfig(repeatPage) && getRepeatListHref(repeatPage, request) === returnUrl) {
      return { text: 'Back', href: returnUrl }
    }

    const itemPages = [repeatPage, ...getRepeatItemPages(repeatPage)]
    // By path: handlers may call this on a request-local receiver.
    const previousPage = itemPages[itemPages.findIndex(({ path }) => path === this.path) - 1]
    const previousHref = previousPage.getHref(`${previousPage.path}/${this.getItemId(request)}`)
    return { text: 'Back', href: redirectPath(previousHref, { returnUrl }) }
  }

  makeGetRouteHandler() {
    const handler = super.makeGetRouteHandler()
    return async (request, context, h) =>
      this.getItem(request, context.state) ? handler(request, context, h) : this.proceedToList(request, h)
  }

  makePostRouteHandler() {
    return async (request, context, h) => {
      if (!this.getItem(request, context.state)) {
        return this.proceedToList(request, h)
      }

      const itemPage = Object.create(this)
      itemPage.proceed = (req, toolkit) => proceedToItemOrList(this.repeatPage, req, context, toolkit)
      return super.makePostRouteHandler.call(itemPage)(request, context, h)
    }
  }

  // The list adds a first item when empty, so it is where a missing item is sent.
  proceedToList(request, h) {
    return proceed({ method: request.method, query: {} }, h, getRepeatListHref(this.repeatPage, request))
  }
}
