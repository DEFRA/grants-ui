import { RepeatPageController } from '@defra/forms-engine-plugin/controllers/RepeatPageController.js'
import { getPage, proceed, redirectPath } from '@defra/forms-engine-plugin/engine/helpers.js'
import { CONTINUE_ACTION, getListTableConfig } from './multi-page-repeat.js'

const decoratedPages = new WeakSet()

/**
 * Lets a list shown as a table be emptied. The engine never shows an empty
 * list and never removes the only item. See docs/FEATURES.md.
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

  const {
    getListSummaryViewModel,
    makeGetRouteHandler,
    makeGetListSummaryRouteHandler,
    makePostListSummaryRouteHandler,
    makeGetItemDeleteRouteHandler,
    makePostItemDeleteRouteHandler
  } = page

  page.getListSummaryViewModel = function (request, context, list, translator) {
    const viewModel = getListSummaryViewModel.call(this, request, context, list, translator)
    const actions = viewModel.checkAnswers[0].summaryList.rows[0]?.actions?.items ?? []
    // The engine offers Remove only when there is more than one item.
    if (list.length === 1 && actions.length) {
      actions.push({
        ...actions[0],
        href: redirectPath(`${this.href}/${list[0].itemId}/confirm-delete`, { returnUrl: request.query.returnUrl }),
        text: 'Remove'
      })
    }
    return viewModel
  }

  page.makeGetRouteHandler = function () {
    const handler = makeGetRouteHandler.call(this)
    // The engine opens the add form when the list is empty.
    return async (request, context, h) =>
      this.getItemId(request)
        ? handler(request, context, h)
        : proceed(request, h, this.getHref(this.getSummaryPath(request)))
  }

  page.makeGetListSummaryRouteHandler = function () {
    const handler = makeGetListSummaryRouteHandler.call(this)
    return (request, context, h) =>
      this.getListFromState(context.state).length
        ? handler(request, context, h)
        : viewEmptyList(this, this.getTranslator(request), request, context, h)
  }

  page.makePostListSummaryRouteHandler = function () {
    const handler = makePostListSummaryRouteHandler.call(this)
    return (request, context, h) => {
      const isEmpty = !this.getListFromState(context.state).length
      if (!isEmpty || this.getFormParams(request).action !== CONTINUE_ACTION) {
        return handler(request, context, h)
      }

      const translator = this.getTranslator(request)
      const text = translator.t('pages.repeater.tooFew', { count: this.repeat.schema.min })
      context.errors = [{ path: [], href: '', name: '', text }]
      return viewEmptyList(this, translator, request, context, h)
    }
  }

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

  decoratedPages.add(page)
}

/**
 * @param {RepeatPageController} page
 * @param {ReturnType<RepeatPageController['model']['createTranslator']>} translator
 * @param {FormContextRequest} request
 * @param {FormContext} context
 * @param {FormResponseToolkit} h
 */
function viewEmptyList(page, translator, request, context, h) {
  return h.view(page.listSummaryViewName, {
    ...page.getListSummaryViewModel(request, context, [], translator),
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
 * @import { AnyFormRequest, FormContext, FormContextRequest, FormResponseToolkit } from '@defra/forms-engine-plugin/types'
 */
