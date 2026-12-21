import { RepeatPageController } from '@defra/forms-engine-plugin/controllers/RepeatPageController.js'
import { getPage, proceed, redirectPath } from '@defra/forms-engine-plugin/engine/helpers.js'
import { clearItemDraft, holdItemDraft } from './repeat-item-draft.js'

/**
 * Multi-page repeaters: a RepeatPageController page owns the list and asks the
 * first questions for an item. The item pages that follow it, each with
 * `config.repeatPage` set to its path, ask the rest. The item is saved when the
 * last of them is submitted.
 */

export const CONTINUE_ACTION = 'continue'
// The end of the engine's route for removing an item. The engine exports no name for it.
export const ITEM_DELETE_PATH = '/confirm-delete'
const decoratedPages = new WeakSet()
const pagesWithItemAnswers = new WeakSet()
export const getListItemId = (index) => `item-${index + 1}`

/**
 * @param {RepeatPageController} repeatPage
 * @returns {ListTableConfig | undefined} Set when the list of added items is shown as a table
 */
export function getListTableConfig(repeatPage) {
  return repeatPage.model.def.metadata?.pageConfig?.[repeatPage.path]?.list
}

/**
 * @param {{ metadata?: Record<string, any> }} definition
 * @param {string} path
 * @returns {string | undefined} The repeat page path an item page adds answers to
 */
export function getRepeatPagePath(definition, path) {
  return definition.metadata?.pageConfig?.[path]?.repeatPage
}

/**
 * @param {{ pages: { path: string }[], metadata?: Record<string, any> }} definition
 * @param {string} repeatPagePath
 */
export function getRepeatItemPageDefs(definition, repeatPagePath) {
  return definition.pages.filter((page) => getRepeatPagePath(definition, page.path) === repeatPagePath)
}

/**
 * Duck-typed so any controller that saves into a repeat item counts, and so the
 * modules those controllers depend on can recognise them.
 * @param {unknown} page
 * @returns {page is RepeatItemPage}
 */
export function isRepeatItemPage(page) {
  return typeof (/** @type {RepeatItemPage | undefined} */ (page)?.repeatPagePath) === 'string'
}

/**
 * @param {RepeatPageController} repeatPage
 * @returns {RepeatItemPage[]} Item pages in form order
 */
export function getRepeatItemPages(repeatPage) {
  return repeatPage.model.pages.filter(
    /** @returns {page is RepeatItemPage} */
    (page) => isRepeatItemPage(page) && page.repeatPagePath === repeatPage.path
  )
}

/**
 * Every field asked for an item, across the repeat page and its item pages.
 * @param {RepeatPageController} repeatPage
 * @returns {{ page: PageControllerClass, field: Field }[]}
 */
export function getRepeatItemFields(repeatPage) {
  return [repeatPage, ...getRepeatItemPages(repeatPage)].flatMap((page) =>
    page.collection.fields.map((field) => ({ page, field }))
  )
}

/**
 * A saved item stops fitting the form when the form changes after it was saved.
 * @param {RepeatPageController} repeatPage
 * @param {Record<string, unknown>} item
 * @returns {RepeatPageController | RepeatItemPage | undefined} The first page of the item that needs saving
 */
export function findIncompleteItemPage(repeatPage, item) {
  const itemPages = getRepeatItemPages(repeatPage)
  if (!itemPages.length) {
    return undefined
  }
  const askedKeys = new Set(['itemId', ...[repeatPage, ...itemPages].flatMap((page) => page.collection.keys)])
  // Saving the first page drops answers to questions that are no longer asked.
  if (Object.keys(item).some((key) => !askedKeys.has(key))) {
    return repeatPage
  }
  return itemPages.find((page) => !page.isItemComplete(item))
}

/**
 * Lets a repeat page's items hold their item page answers. The last item page
 * checks the list's minimum, so an item can be finished while the list is short.
 * @param {RepeatPageController} repeatPage
 */
export function enableItemPageAnswers(repeatPage) {
  if (pagesWithItemAnswers.has(repeatPage)) {
    return
  }
  pagesWithItemAnswers.add(repeatPage)

  const { name } = repeatPage.repeat.options
  const { stateSchema } = repeatPage.collection
  const list = /** @type {import('joi').ArraySchema} */ (stateSchema.extract(name))
  repeatPage.collection.stateSchema = stateSchema.keys({ [name]: list.min(0).prefs({ allowUnknown: true }) })

  const { getStateFromValidForm } = repeatPage
  repeatPage.getStateFromValidForm = function (request, state, payload) {
    const update = getStateFromValidForm.call(this, request, state, payload)
    const savedItem = this.getItemFromList(this.getListFromState(state), this.getItemId(request))
    if (!savedItem) {
      return update
    }

    // The engine replaces a saved item with this page's answers.
    const itemPageAnswers = Object.fromEntries(
      getRepeatItemPages(this)
        .flatMap((page) => page.collection.keys)
        .filter((key) => key in savedItem)
        .map((key) => [key, savedItem[key]])
    )
    return {
      [name]: update[name].map((item) => (item.itemId === savedItem.itemId ? { ...itemPageAnswers, ...item } : item))
    }
  }
}

/**
 * Keeps the list's onward destination inside its URL without nesting it again
 * when an item action already carries that list URL as its returnUrl.
 * @param {RepeatPageController} page
 * @param {FormContextRequest} request
 * @returns {string}
 */
export function getRepeatListHref(page, request) {
  const listHref = page.getHref(`${page.path}${page.getSummaryPath()}`)
  const { returnUrl } = request.query
  if (returnUrl === listHref || returnUrl?.startsWith(`${listHref}?`)) {
    return returnUrl
  }
  return redirectPath(listHref, { returnUrl })
}

/**
 * After a step of an item, continue with its next page, then return to the
 * list (which carries any onward returnUrl).
 * @param {RepeatPageController} repeatPage
 * @param {FormContextRequest} request
 * @param {FormResponseToolkit} h
 */
export function proceedToItemOrList(repeatPage, request, h) {
  const itemPages = [repeatPage, ...getRepeatItemPages(repeatPage)]
  const currentPath = getPage(repeatPage.model, request).path
  const nextPage = itemPages[itemPages.findIndex(({ path }) => path === currentPath) + 1]
  const nextUrl = nextPage
    ? redirectPath(nextPage.getHref(`${nextPage.path}/${request.params.itemId}`), {
        returnUrl: request.query.returnUrl
      })
    : getRepeatListHref(repeatPage, request)
  return proceed({ method: request.method, payload: request.payload, query: {} }, h, nextUrl)
}

/**
 * Print and other definition-only views: show item page questions with their
 * repeat page's questions, as each item stores all of them.
 * @template {{ pages?: any[], metadata?: Record<string, any> }} T
 * @param {T} definition
 * @returns {T}
 */
export function mergeRepeatItemPageDefs(definition) {
  const pages = definition.pages ?? []
  const isItemPage = (page) => Boolean(getRepeatPagePath(definition, page.path))
  if (!pages.some(isItemPage)) {
    return definition
  }
  return {
    ...definition,
    pages: pages
      .filter((page) => !isItemPage(page))
      .map((page) => {
        const itemPages = getRepeatItemPageDefs({ ...definition, pages }, page.path)
        return itemPages.length
          ? { ...page, components: [page, ...itemPages].flatMap(({ components }) => components ?? []) }
          : page
      })
  }
}

/**
 * Adds item page behaviour to the resolved repeat page without changing its
 * engine identity, wrapping any repeat decorations applied before it.
 * @param {AnyFormRequest} formRequest
 */
export function enableMultiPageRepeat(formRequest) {
  const { model } = formRequest.app
  if (!model) {
    return
  }

  const page = getPage(model, formRequest)
  if (!(page instanceof RepeatPageController) || decoratedPages.has(page) || !getRepeatItemPages(page).length) {
    return
  }

  const {
    getViewModel,
    makePostRouteHandler,
    makeGetListSummaryRouteHandler,
    makePostListSummaryRouteHandler,
    makePostItemDeleteRouteHandler
  } = page

  // Nothing is saved before the last step, whatever label the grant gives its other pages.
  // The caption is the section title alone, as on the item pages.
  page.getViewModel = function (request, context, translator) {
    const viewModel = getViewModel.call(this, request, context, translator)
    const { submitButtonText = 'Continue' } = this.model.def.metadata?.pageConfig?.[this.path] ?? {}
    const { section } = this
    const sectionTitle = section && section.hideTitle !== true ? section.title : viewModel.sectionTitle
    return { ...viewModel, submitButtonText, sectionTitle }
  }

  page.makePostRouteHandler = function () {
    return (request, context, h) => {
      // A handler-local receiver keeps item navigation away from delete confirmations.
      const firstStep = Object.create(this)
      firstStep.proceed = (req, toolkit) => proceedToItemOrList(this, req, toolkit)
      firstStep.setState = async (req, state) => holdItemDraft(this, req, state)
      return makePostRouteHandler.call(firstStep)(request, context, h)
    }
  }

  // An item left part-way is abandoned: Back within its steps never shows the list.
  page.makeGetListSummaryRouteHandler = function () {
    const handler = makeGetListSummaryRouteHandler.call(this)
    return (request, context, h) => {
      clearItemDraft(request)
      return handler(request, context, h)
    }
  }

  page.makePostItemDeleteRouteHandler = function () {
    const handler = makePostItemDeleteRouteHandler.call(this)
    return async (request, context, h) => {
      const response = await handler(request, context, h)
      clearItemDraft(request)
      return response
    }
  }

  page.makePostListSummaryRouteHandler = function () {
    return (request, context, h) => {
      const list = this.getListFromState(context.state)
      const { action } = this.getFormParams(request)
      const unfitIndex = action === CONTINUE_ACTION ? list.findIndex((item) => findIncompleteItemPage(this, item)) : -1

      if (unfitIndex !== -1) {
        const [{ component }] = /** @type {ListTableConfig} */ (getListTableConfig(this)).columns
        const itemName = list[unfitIndex][component] || `${this.repeat.options.title.toLowerCase()} ${unfitIndex + 1}`
        context.errors = [
          { path: [], href: `#${getListItemId(unfitIndex)}`, name: '', text: `Complete or remove ${itemName}` }
        ]
        const translator = this.getTranslator(request)
        return h.view(this.listSummaryViewName, {
          ...this.getListSummaryViewModel(request, context, list, translator),
          t: translator.t
        })
      }

      // The journey walk visits the item pages after this page; Continue skips them.
      const listPage = Object.create(this)
      const lastItemPage = getRepeatItemPages(this).at(-1)
      listPage.getNextPath = (ctx) => lastItemPage?.getNextPath(ctx)
      return makePostListSummaryRouteHandler.call(listPage)(request, context, h)
    }
  }

  decoratedPages.add(page)
}

/**
 * @typedef {PageControllerClass & {
 *   repeatPagePath: string,
 *   isItemComplete: (item: Record<string, unknown>) => boolean,
 *   getNextPath: (context: FormContext) => string | undefined
 * }} RepeatItemPage
 * @typedef {object} ListTableConfig
 * @property {string} [title]
 * @property {string} [intro]
 * @property {string} [addText]
 * @property {string} [continueText]
 * @property {string} [emptyText]
 * @property {string} [maxText]
 * @property {string} [minFromState]
 * @property {string} [maxFromState]
 * @property {{ name: string, ranges: Record<string, { min?: number, max?: number }> }} [rangeFromState]
 * @property {{ title: string, component: string }[]} columns
 * @import { AnyFormRequest, FormContext, FormContextRequest, FormResponseToolkit } from '@defra/forms-engine-plugin/types'
 * @import { PageControllerClass } from '@defra/forms-engine-plugin/engine/pageControllers/helpers/pages.js'
 * @import { Field } from '@defra/forms-engine-plugin/engine/components/helpers/components.js'
 */
