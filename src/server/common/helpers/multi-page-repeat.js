import { RepeatPageController } from '@defra/forms-engine-plugin/controllers/RepeatPageController.js'
import { getPage, proceed, redirectPath } from '@defra/forms-engine-plugin/engine/helpers.js'
import { escapeText } from 'entities'
import { TagClasses } from '../constants/tag-classes.js'
import { shouldDisplayAnswer } from './answer-components.js'
import { buildRepeatItemRow, getRepeatItemContext } from './repeat-item-rows.js'
import { getNumberFieldInputs } from './state/persist-formatting.js'

/**
 * Multi-page repeaters: a RepeatPageController page owns the list (name, title,
 * limits, list summary and removal) and asks the first questions for an item.
 * Pages using RepeatItemPageController with `config.repeatPage` set to that
 * page's path ask the rest, saving their answers into the same list item.
 * Item pages follow their repeat page in the form definition.
 */
export const REPEAT_ITEM_PAGE_CONTROLLER = 'RepeatItemPageController'

const CONTINUE_ACTION = 'continue'
const LINK_CLASSES = 'govuk-link--no-visited-state'
const decoratedPages = new WeakSet()

/**
 * @param {{ metadata?: Record<string, any> }} definition
 * @param {string} path
 * @returns {string | undefined} The repeat page path an item page adds answers to
 */
export function getRepeatPagePath(definition, path) {
  return definition.metadata?.pageConfig?.[path]?.repeatPage
}

/**
 * @param {{ pages: { path: string, controller?: string }[], metadata?: Record<string, any> }} definition
 * @param {string} repeatPagePath
 */
export function getRepeatItemPageDefs(definition, repeatPagePath) {
  return definition.pages.filter(
    (page) =>
      page.controller === REPEAT_ITEM_PAGE_CONTROLLER && getRepeatPagePath(definition, page.path) === repeatPagePath
  )
}

/**
 * Duck-typed so modules that RepeatItemPageController depends on can recognise it.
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
 * @returns {RepeatItemPage | undefined} The first item page whose answers are missing or invalid
 */
export function findIncompleteItemPage(repeatPage, item) {
  return getRepeatItemPages(repeatPage).find((page) => !page.isItemComplete(item))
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
 * After saving an item's answers, continue with its first unanswered item page,
 * then return to the list (which carries any onward returnUrl).
 * @param {RepeatPageController} repeatPage
 * @param {FormContextRequest} request
 * @param {FormContext} context - Context holding the saved item
 * @param {FormResponseToolkit} h
 */
export function proceedToItemOrList(repeatPage, request, context, h) {
  const itemId = repeatPage.getItemId(request)
  const item = repeatPage.getItemFromList(repeatPage.getListFromState(context.state), itemId)
  const nextPage = item && findIncompleteItemPage(repeatPage, item)
  const nextUrl = nextPage
    ? redirectPath(nextPage.getHref(`${nextPage.path}/${itemId}`), { returnUrl: request.query.returnUrl })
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
  if (!pages.some((page) => page.controller === REPEAT_ITEM_PAGE_CONTROLLER)) {
    return definition
  }
  return {
    ...definition,
    pages: pages
      .filter((page) => page.controller !== REPEAT_ITEM_PAGE_CONTROLLER)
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

  // Items also hold item page answers. Allow them when the repeat page checks its
  // list, while still checking its own answers.
  const { name } = page.repeat.options
  const { stateSchema } = page.collection
  page.collection.stateSchema = stateSchema.keys({ [name]: stateSchema.extract(name).prefs({ allowUnknown: true }) })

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
        context.errors = [{ path: [], href: '', name: '', text: `Complete or remove ${itemName}` }]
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
 * @param {SummaryListRow} [engineRow] - The engine's row for the item, holding its Remove action
 * @returns {SummaryCard}
 */
function buildItemCard(repeatPage, request, context, itemState, index, engineRow) {
  const itemTitle = `${repeatPage.repeat.options.title} ${index + 1}`
  const listHref = getRepeatListHref(repeatPage, request)
  /** @param {PageControllerClass} page */
  const getItemHref = (page) => redirectPath(page.getHref(`${page.path}/${itemState.itemId}`), { returnUrl: listHref })
  const incompletePage = findIncompleteItemPage(repeatPage, itemState)
  const answers = buildItemAnswers(repeatPage, context, itemState)

  if (context.isForceAccess) {
    return { card: { title: { text: itemTitle } }, rows: answers.map(({ row }) => row) }
  }

  const changeRows = answers.map(({ page, row }) => ({
    ...row,
    actions: {
      items: [
        {
          href: getItemHref(page),
          text: 'Change',
          visuallyHiddenText: `${row.key?.text} for ${itemTitle}`,
          classes: LINK_CLASSES
        }
      ]
    }
  }))
  const removeActions = engineRow?.actions?.items.filter(({ text }) => text === 'Remove') ?? []

  return {
    card: {
      title: incompletePage
        ? { html: `${escapeText(itemTitle)} <strong class="govuk-tag ${TagClasses.YELLOW}">Incomplete</strong>` }
        : { text: itemTitle },
      actions: {
        items: [
          ...(incompletePage
            ? [
                {
                  href: getItemHref(incompletePage),
                  text: 'Continue',
                  visuallyHiddenText: itemTitle,
                  classes: LINK_CLASSES
                }
              ]
            : []),
          ...removeActions
        ]
      }
    },
    rows: changeRows
  }
}

/**
 * @param {RepeatPageController} repeatPage
 * @param {FormContext} context
 * @param {RepeatItemState} itemState
 * @returns {{ page: PageControllerClass, row: SummaryListRow }[]}
 */
function buildItemAnswers(repeatPage, context, itemState) {
  const itemContext = getRepeatItemContext(context, itemState)
  const inputs = getNumberFieldInputs(context.state, repeatPage.repeat.options.name, itemState.itemId)
  return getRepeatItemFields(repeatPage)
    .filter(({ field }) => shouldDisplayAnswer(field))
    .map(({ page, field }) => ({ page, row: buildRepeatItemRow({ page, field, itemState, itemContext, inputs }) }))
}

/**
 * @typedef {PageControllerClass & {
 *   repeatPagePath: string,
 *   isItemComplete: (item: Record<string, unknown>) => boolean,
 *   getNextPath: (context: FormContext) => string | undefined
 * }} RepeatItemPage
 * @typedef {SummaryList & { card: { title: { text?: string, html?: string }, actions?: { items: object[] } } }} SummaryCard
 * @import { AnyFormRequest, FormContext, FormContextRequest, FormResponseToolkit, RepeatItemState, SummaryList, SummaryListRow } from '@defra/forms-engine-plugin/types'
 * @import { PageControllerClass } from '@defra/forms-engine-plugin/engine/pageControllers/helpers/pages.js'
 * @import { Field } from '@defra/forms-engine-plugin/engine/components/helpers/components.js'
 */
