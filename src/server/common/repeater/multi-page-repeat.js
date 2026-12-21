import { RepeatPageController } from '@defra/forms-engine-plugin/controllers/RepeatPageController.js'
import { getPage, proceed, redirectPath } from '@defra/forms-engine-plugin/engine/helpers.js'
import { escapeText } from 'entities'
import { TagClasses } from '../constants/tag-classes.js'
import { shouldDisplayAnswer } from '../helpers/answer-components.js'
import { buildRepeatItemRow, getRepeatItemContext } from './repeat-item-rows.js'
import { getNumberFieldInputs } from '../helpers/state/persist-formatting.js'

/**
 * Multi-page repeaters: a RepeatPageController page owns the list and asks the
 * first questions for an item. The item pages that follow it, each with
 * `config.repeatPage` set to its path, save their answers into the same item.
 */

export const CONTINUE_ACTION = 'continue'
const LINK_CLASSES = 'govuk-link--no-visited-state'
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
 * @param {RepeatPageController} repeatPage
 * @param {Record<string, unknown>} item
 * @returns {RepeatPageController | RepeatItemPage | undefined} The first page of the item that needs saving
 */
export function findIncompleteItemPage(repeatPage, item) {
  const itemPages = getRepeatItemPages(repeatPage)
  if (!itemPages.length) {
    return undefined
  }
  const askedKeys = ['itemId', ...[repeatPage, ...itemPages].flatMap((page) => page.collection.keys)]
  // Saving the first page drops answers to questions that are no longer asked.
  if (Object.keys(item).some((key) => !askedKeys.includes(key))) {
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
 * After saving an item's answers, continue with its next item page, then
 * return to the list (which carries any onward returnUrl).
 * @param {RepeatPageController} repeatPage
 * @param {FormContextRequest} request
 * @param {FormContext} context - Context holding the saved item
 * @param {FormResponseToolkit} h
 */
export function proceedToItemOrList(repeatPage, request, context, h) {
  const itemId = repeatPage.getItemId(request)
  const item = repeatPage.getItemFromList(repeatPage.getListFromState(context.state), itemId)
  const nextPage = item && getNextItemPage(repeatPage, request, item)
  const nextUrl = nextPage
    ? redirectPath(nextPage.getHref(`${nextPage.path}/${itemId}`), { returnUrl: request.query.returnUrl })
    : getRepeatListHref(repeatPage, request)
  return proceed({ method: request.method, payload: request.payload, query: {} }, h, nextUrl)
}

/**
 * A list table has one Change link per item, so its pages are walked in order.
 * Otherwise each answer has its own Change link and only unfinished pages follow.
 * @param {RepeatPageController} repeatPage
 * @param {FormContextRequest} request
 * @param {Record<string, unknown>} item
 */
function getNextItemPage(repeatPage, request, item) {
  if (!getListTableConfig(repeatPage)) {
    return findIncompleteItemPage(repeatPage, item)
  }
  const itemPages = [repeatPage, ...getRepeatItemPages(repeatPage)]
  const currentPath = getPage(repeatPage.model, request).path
  return itemPages[itemPages.findIndex(({ path }) => path === currentPath) + 1]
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

  const { makePostRouteHandler, getListSummaryViewModel, makePostListSummaryRouteHandler } = page

  page.makePostRouteHandler = function () {
    return (request, context, h) => {
      // A handler-local receiver keeps item navigation away from delete confirmations.
      const itemPage = Object.create(this)
      itemPage.proceed = (req, toolkit) => proceedToItemOrList(this, req, context, toolkit)
      return makePostRouteHandler.call(itemPage)(request, context, h)
    }
  }

  page.getListSummaryViewModel = function (request, context, list, translator) {
    const viewModel = getListSummaryViewModel.call(this, request, context, list, translator)
    // A list table builds its rows from the engine's.
    if (getListTableConfig(this)) {
      return viewModel
    }
    const engineRows = viewModel.checkAnswers[0]?.summaryList.rows ?? []
    viewModel.checkAnswers = list.map((item, index) => ({
      summaryList: buildItemCard(this, request, context, item, index, engineRows[index])
    }))
    return viewModel
  }

  page.makePostListSummaryRouteHandler = function () {
    return (request, context, h) => {
      const list = this.getListFromState(context.state)
      const { action } = this.getFormParams(request)
      const incompleteIndex =
        action === CONTINUE_ACTION ? list.findIndex((item) => findIncompleteItemPage(this, item)) : -1

      if (incompleteIndex !== -1) {
        const itemName = `${this.repeat.options.title.toLowerCase()} ${incompleteIndex + 1}`
        // Only a list table offers Remove for the only item.
        const canRemove = list.length > 1 || getListTableConfig(this)
        const instruction = canRemove ? 'Complete or remove' : 'Complete'
        context.errors = [
          { path: [], href: `#${getListItemId(incompleteIndex)}`, name: '', text: `${instruction} ${itemName}` }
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
 * One summary card per item, with every answer and a link to the page that asks it.
 * @param {RepeatPageController} repeatPage
 * @param {FormContextRequest} request
 * @param {FormContext} context
 * @param {RepeatItemState} itemState
 * @param {number} index
 * @param {SummaryListRow} [engineRow] - The engine's row for the item, holding its Remove link
 * @returns {SummaryCard}
 */
function buildItemCard(repeatPage, request, context, itemState, index, engineRow) {
  const itemTitle = `${repeatPage.repeat.options.title} ${index + 1}`
  const listHref = getRepeatListHref(repeatPage, request)
  /** @param {PageControllerClass} page */
  const getItemHref = (page) => redirectPath(page.getHref(`${page.path}/${itemState.itemId}`), { returnUrl: listHref })
  const incompletePage = findIncompleteItemPage(repeatPage, itemState)
  const itemContext = getRepeatItemContext(context, itemState)
  const inputs = getNumberFieldInputs(context.state, repeatPage.repeat.options.name, itemState.itemId)
  const answers = getRepeatItemFields(repeatPage)
    .filter(({ field }) => shouldDisplayAnswer(field))
    .map(({ page, field }) => ({ page, row: buildRepeatItemRow({ page, field, itemState, itemContext, inputs }) }))

  if (context.isForceAccess) {
    return { card: { title: { text: itemTitle } }, rows: answers.map(({ row }) => row) }
  }

  // GOV.UK summary cards add the card title to the hidden text of every link in the card.
  const changeRows = answers.map(({ page, row }) => ({
    ...row,
    actions: {
      items: [
        { href: getItemHref(page), text: 'Change', visuallyHiddenText: row.key.text ?? '', classes: LINK_CLASSES }
      ]
    }
  }))
  const removeActions = (engineRow?.actions?.items ?? [])
    .filter(({ href }) => href.includes('/confirm-delete'))
    .map(({ visuallyHiddenText, ...action }) => action)

  return {
    card: {
      attributes: { id: getListItemId(index) },
      title: incompletePage
        ? { html: `${escapeText(itemTitle)} <strong class="govuk-tag ${TagClasses.YELLOW}">Incomplete</strong>` }
        : { text: itemTitle },
      actions: {
        items: [
          ...(incompletePage ? [{ href: getItemHref(incompletePage), text: 'Continue', classes: LINK_CLASSES }] : []),
          ...removeActions
        ]
      }
    },
    rows: changeRows
  }
}

/**
 * @typedef {PageControllerClass & {
 *   repeatPagePath: string,
 *   isItemComplete: (item: Record<string, unknown>) => boolean,
 *   getNextPath: (context: FormContext) => string | undefined
 * }} RepeatItemPage
 * @typedef {SummaryList & { card: { attributes?: { id: string }, title: { text?: string, html?: string }, actions?: { items: object[] } } }} SummaryCard
 * @typedef {{ title?: string, intro?: string, addText?: string, continueText?: string, emptyText?: string, columns: { title: string, component: string }[] }} ListTableConfig
 * @import { AnyFormRequest, FormContext, FormContextRequest, FormResponseToolkit, RepeatItemState, SummaryList, SummaryListRow } from '@defra/forms-engine-plugin/types'
 * @import { PageControllerClass } from '@defra/forms-engine-plugin/engine/pageControllers/helpers/pages.js'
 * @import { Field } from '@defra/forms-engine-plugin/engine/components/helpers/components.js'
 */
