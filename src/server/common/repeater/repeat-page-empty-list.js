import { RepeatPageController } from '@defra/forms-engine-plugin/controllers/RepeatPageController.js'
import { getPage, proceed, redirectPath } from '@defra/forms-engine-plugin/engine/helpers.js'
import { CONTINUE_ACTION, ITEM_DELETE_PATH, getListTableConfig } from './multi-page-repeat.js'
import { getListLimits } from './repeat-list-limits.js'

const ADD_ACTION = 'add-another'
const decoratedPages = new WeakSet()

/**
 * Lets a list shown as a table be emptied, and holds it to the limits in force.
 * The engine never shows an empty list, never removes the only item and only
 * knows the static limits. See docs/FEATURES.md.
 * @param {AnyFormRequest} formRequest
 */
export function enableEmptyRepeatList(formRequest) {
  const { model } = formRequest.app
  if (!model) {
    return
  }

  const page = getPage(model, formRequest)
  if (!(page instanceof RepeatPageController) || decoratedPages.has(page) || !getListTableConfig(page)) {
    return
  }

  offerRemoveForOnlyItem(page)
  openOnList(page)
  holdListToLimits(page)
  removeOnlyItem(page)
  decoratedPages.add(page)
}

/**
 * The engine offers Remove only when there is more than one item.
 * @param {RepeatPageController} page
 */
function offerRemoveForOnlyItem(page) {
  const { getListSummaryViewModel } = page

  page.getListSummaryViewModel = function (request, context, list, translator) {
    const viewModel = getListSummaryViewModel.call(this, request, context, list, translator)
    const actions = viewModel.checkAnswers[0].summaryList.rows[0]?.actions?.items ?? []
    if (list.length === 1 && actions.length) {
      actions.push({
        ...actions[0],
        href: redirectPath(`${this.href}/${list[0].itemId}${ITEM_DELETE_PATH}`, { returnUrl: request.query.returnUrl }),
        text: 'Remove'
      })
    }
    return viewModel
  }
}

/**
 * The engine opens the add form when the list is empty, and at any length.
 * @param {RepeatPageController} page
 */
function openOnList(page) {
  const { makeGetRouteHandler, makeGetListSummaryRouteHandler } = page

  page.makeGetRouteHandler = function () {
    const handler = makeGetRouteHandler.call(this)
    return async (request, context, h) => {
      const list = this.getListFromState(context.state)
      const itemId = this.getItemId(request)
      const isListFull = list.length >= getListLimits(this, context.state).max
      const canOpenItem = itemId && (this.getItemFromList(list, itemId) || !isListFull)
      return canOpenItem
        ? handler(request, context, h)
        : proceed(request, h, this.getHref(this.getSummaryPath(request)))
    }
  }

  page.makeGetListSummaryRouteHandler = function () {
    const handler = makeGetListSummaryRouteHandler.call(this)
    return (request, context, h) =>
      this.getListFromState(context.state).length
        ? handler(request, context, h)
        : viewList(this, this.getTranslator(request), request, context, [], h)
  }
}

/**
 * The engine only knows the limits in `repeat.schema`.
 * @param {RepeatPageController} page
 */
function holdListToLimits(page) {
  const { makePostListSummaryRouteHandler } = page

  page.makePostListSummaryRouteHandler = function () {
    const handler = makePostListSummaryRouteHandler.call(this)
    return (request, context, h) => {
      const list = this.getListFromState(context.state)
      const { action } = this.getFormParams(request)
      const { min, max } = getListLimits(this, context.state)
      const isContinue = action === CONTINUE_ACTION
      const tooFew = isContinue && list.length < min
      const tooMany = isContinue ? list.length > max : action === ADD_ACTION && list.length >= max
      if (!tooFew && !tooMany) {
        return handler(request, context, h)
      }

      const translator = this.getTranslator(request)
      const text = tooFew
        ? translator.t('pages.repeater.tooFew', { count: min })
        : translator.t('pages.repeater.tooMany', { count: max })
      context.errors = [{ path: [], href: '', name: '', text }]
      return viewList(this, translator, request, context, list, h)
    }
  }
}

/**
 * The engine never removes the only item.
 * @param {RepeatPageController} page
 */
function removeOnlyItem(page) {
  const { makeGetItemDeleteRouteHandler, makePostItemDeleteRouteHandler } = page

  page.makeGetItemDeleteRouteHandler = function () {
    const handler = makeGetItemDeleteRouteHandler.call(this)
    return (request, context, h) => {
      if (!isOnlyItem(this, request, context)) {
        return handler(request, context, h)
      }

      const { t } = this.getTranslator(request)
      return h.view(this.listDeleteViewName, {
        ...this.viewModel,
        context,
        backLink: this.getBackLink(request, context, t),
        pageTitle: t('pages.repeater.removeAnswer'),
        itemTitle: `${this.repeat.options.title} 1`,
        buttonConfirm: { text: t('pages.repeater.remove') },
        buttonCancel: { text: t('pages.repeater.cancel') },
        t
      })
    }
  }

  page.makePostItemDeleteRouteHandler = function () {
    const handler = makePostItemDeleteRouteHandler.call(this)
    return async (request, context, h) => {
      if (!isOnlyItem(this, request, context)) {
        return handler(request, context, h)
      }

      if (this.getFormParams(request).confirm) {
        await this.mergeState(request, context.state, { [this.repeat.options.name]: [] })
      }
      return this.proceed(request, h)
    }
  }
}

/**
 * @param {RepeatPageController} page
 * @param {ReturnType<RepeatPageController['model']['createTranslator']>} translator
 * @param {FormContextRequest} request
 * @param {FormContext} context
 * @param {RepeatItemState[]} list
 * @param {FormResponseToolkit} h
 */
function viewList(page, translator, request, context, list, h) {
  return h.view(page.listSummaryViewName, {
    ...page.getListSummaryViewModel(request, context, list, translator),
    t: translator.t
  })
}

/**
 * @param {RepeatPageController} page
 * @param {FormContextRequest} request
 * @param {FormContext} context
 */
function isOnlyItem(page, request, context) {
  const list = page.getListFromState(context.state)
  return list.length === 1 && list[0].itemId === page.getItemId(request)
}

/**
 * @import { AnyFormRequest, FormContext, FormContextRequest, FormResponseToolkit, RepeatItemState } from '@defra/forms-engine-plugin/types'
 */
