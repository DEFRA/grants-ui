import { randomUUID } from 'node:crypto'
import { QuestionPageController } from '@defra/forms-engine-plugin/controllers/QuestionPageController.js'
import { getPage, proceed, redirectPath } from '@defra/forms-engine-plugin/engine/helpers.js'
import Joi from 'joi'
import { applyTaskPageViewModel, getTaskListPath } from '~/src/server/task-list/task-list.helper.js'
import {
  ITEM_DELETE_PATH,
  enableItemPageAnswers,
  findIncompleteItemPage,
  getRepeatItemPageDefs,
  getRepeatItemPages,
  getRepeatListHref,
  isRepeatItemPage,
  proceedToItemOrList
} from './multi-page-repeat.js'
import { clearItemDraft, holdItemDraft, withItemDraft } from './repeat-item-draft.js'
import { getRepeatItemContext } from './repeat-item-rows.js'
import { getListLimits } from './repeat-list-limits.js'

const ADD_ANOTHER = 'saveAndAddAnother'

/**
 * Asks further questions for an item in a RepeatPageController list. The item
 * is saved when the last item page is submitted. See docs/MULTI-PAGE-REPEATERS.md.
 */
export default class RepeatItemPageController extends QuestionPageController {
  /**
   * @param {any} model
   * @param {any} pageDef
   */
  constructor(model, pageDef) {
    super(model, pageDef)
    const { repeatPage: repeatPagePath, submitButtonText } = model.def.metadata.pageConfig[pageDef.path]
    const repeatPageDef = model.def.pages.find(({ path }) => path === repeatPagePath)
    const { name, title } = repeatPageDef.repeat.options

    this.repeatPagePath = repeatPagePath
    this.repeat = repeatPageDef.repeat
    this.condition = repeatPageDef.condition ? model.conditions[repeatPageDef.condition] : undefined
    this.itemSchema = this.collection.stateSchema
    this.isLastItemPage = getRepeatItemPageDefs(model.def, repeatPagePath).at(-1)?.path === pageDef.path
    // Nothing is saved before the last step, whatever label the grant gives its other pages.
    this.submitButtonText = submitButtonText ?? (this.isLastItemPage ? 'Save and continue' : 'Continue')

    // Answers live in list items, so the journey's state checks must not expect
    // them at the top level. The journey reaches the last item page after every
    // other page of the repeater, so it holds the checks on the whole list.
    this.collection.stateSchema = this.isLastItemPage
      ? Joi.object({
          [name]: Joi.array()
            .min(repeatPageDef.repeat.schema.min)
            .custom((list, helpers) => {
              const unfitIndex = helpers.original.findIndex((item) => findIncompleteItemPage(this.repeatPage, item))
              return unfitIndex === -1
                ? list
                : helpers.message({ custom: `Complete ${title.toLowerCase()} ${unfitIndex + 1}` })
            })
        })
      : Joi.object()

    if (this.isLastItemPage) {
      this.viewName = 'repeat-item-last-page'
      // The engine rejects a form field it does not know, and this is the second button.
      this.collection.formSchema = this.collection.formSchema.keys({ [ADD_ANOTHER]: Joi.string() })

      // The engine works out the state to save before the request pipeline runs,
      // and the repeat page cannot be reached until the model has all its pages.
      const { getFormContext } = model
      model.getFormContext = function (request, state, ...rest) {
        const repeatPage = this.pageMap.get(repeatPagePath)
        enableItemPageAnswers(repeatPage)
        const page = getPage(this, request)
        const isItemStep = page === repeatPage || (isRepeatItemPage(page) && page.repeatPagePath === repeatPagePath)
        // The remove page names the item as it is saved.
        const isRemoving = request.path.endsWith(ITEM_DELETE_PATH)
        const itemState = isItemStep && !isRemoving ? withItemDraft(repeatPage, request, state) : state
        const context = getFormContext.call(this, request, itemState, ...rest)
        // Each repeater wraps the ones before it, so only set the flag for this repeater's steps.
        if (isItemStep) {
          const savedList = repeatPage.getListFromState(state)
          context.isNewRepeatItem = !repeatPage.getItemFromList(savedList, request.params.itemId)
        }
        return context
      }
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

  /**
   * Only the last item page saves the item. Earlier ones hold it in the session.
   */
  async setState(request, state) {
    if (!this.isLastItemPage) {
      return holdItemDraft(this.repeatPage, request, state)
    }
    const saved = await super.setState(request, state)
    clearItemDraft(request)
    return saved
  }

  /**
   * An item being added can be followed by another while the list has room after it.
   */
  canAddAnother(context) {
    const { repeatPage } = this
    const count = repeatPage.getListFromState(context.state).length
    return this.isLastItemPage && context.isNewRepeatItem && count < getListLimits(repeatPage, context.state).max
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
      pageTitle: viewModel.pageTitle || this.repeat.options.title,
      sectionTitle: viewModel.sectionTitle || `${this.repeat.options.title} ${itemIndex + 1}`,
      submitButtonText: this.submitButtonText,
      ...(this.canAddAnother(context) && {
        addAnother: { name: ADD_ANOTHER, text: `Save and add another ${this.repeat.options.title.toLowerCase()}` }
      })
    }

    return this.pageDef.section && getTaskListPath(this.model)
      ? applyTaskPageViewModel(itemViewModel, this.pageDef, !!request.query.returnUrl)
      : itemViewModel
  }

  getBackLink(request) {
    const { repeatPage } = this
    const itemPages = [repeatPage, ...getRepeatItemPages(repeatPage)]
    // By path: handlers may call this on a request-local receiver.
    const previousPage = itemPages[itemPages.findIndex(({ path }) => path === this.path) - 1]
    const previousHref = previousPage.getHref(`${previousPage.path}/${this.getItemId(request)}`)
    return { text: 'Back', href: redirectPath(previousHref, { returnUrl: request.query.returnUrl }) }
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
      itemPage.proceed = (req, toolkit) =>
        req.payload[ADD_ANOTHER] && this.canAddAnother(context)
          ? this.proceedToNewItem(req, toolkit)
          : proceedToItemOrList(this.repeatPage, req, toolkit)
      return super.makePostRouteHandler.call(itemPage)(request, context, h)
    }
  }

  proceedToNewItem(request, h) {
    const { repeatPage } = this
    const newItemHref = repeatPage.getHref(`${repeatPage.path}/${randomUUID()}`)
    return proceed(
      { method: request.method, payload: request.payload, query: {} },
      h,
      redirectPath(newItemHref, { returnUrl: request.query.returnUrl })
    )
  }

  // An item is started on the repeat page, so a request without one goes to the list.
  proceedToList(request, h) {
    return proceed({ method: request.method, query: {} }, h, getRepeatListHref(this.repeatPage, request))
  }
}
