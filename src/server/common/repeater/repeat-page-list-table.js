import { RepeatPageController } from '@defra/forms-engine-plugin/controllers/RepeatPageController.js'
import { evaluateTemplate, getPage } from '@defra/forms-engine-plugin/engine/helpers.js'
import pluralize from 'pluralize'
import { getListItemId, getListTableConfig, getRepeatItemFields, getRepeatListHref } from './multi-page-repeat.js'
import { NOT_PROVIDED, buildRepeatItemRow, getRepeatItemContext } from './repeat-item-rows.js'
import { getListLimits } from './repeat-list-limits.js'
import { getNumberFieldInputs } from '../helpers/state/persist-formatting.js'

const LIST_TABLE_VIEW = 'repeat-list-table'
const decoratedPages = new WeakSet()

/**
 * Shows a repeat page's list of added items as a table when the page has
 * `config.list`. See docs/FEATURES.md.
 * @param {AnyFormRequest} formRequest
 */
export function enableRepeatListTable(formRequest) {
  const { model } = formRequest.app
  if (!model) {
    return
  }

  const page = getPage(model, formRequest)
  if (!(page instanceof RepeatPageController) || decoratedPages.has(page) || !getListTableConfig(page)) {
    return
  }

  const { getViewModel, getListSummaryViewModel, makeGetItemDeleteRouteHandler } = page

  page.listSummaryViewName = LIST_TABLE_VIEW

  // The repeat page opens on its list, so that is where Back on an item's first page goes.
  page.getViewModel = function (request, context, translator) {
    return {
      ...getViewModel.call(this, request, context, translator),
      backLink: { text: 'Back', href: getRepeatListHref(this, request) }
    }
  }

  page.getListSummaryViewModel = function (request, context, list, translator) {
    const viewModel = getListSummaryViewModel.call(this, request, context, list, translator)
    const { title, intro, addText, continueText, emptyText, maxText, columns } = /** @type {ListTableConfig} */ (
      getListTableConfig(this)
    )
    const engineRows = viewModel.checkAnswers[0].summaryList.rows
    const fields = getRepeatItemFields(this)
    const itemNames = pluralize(this.repeat.options.title.toLowerCase())

    return {
      ...viewModel,
      pageTitle: title || viewModel.pageTitle,
      listTable: {
        intro: intro && evaluateTemplate(intro, context),
        addText,
        continueText,
        caption: title && viewModel.pageTitle,
        emptyText: emptyText || `You have not added any ${itemNames}`,
        isFull: list.length >= getListLimits(this, context.state).max,
        maxText: maxText || `You cannot add any more ${itemNames}`,
        headings: columns.map((column) => column.title),
        rows: list.map((itemState, index) => {
          const itemTitle = `${this.repeat.options.title} ${index + 1}`
          const item = {
            itemState,
            itemContext: getRepeatItemContext(context, itemState),
            inputs: getNumberFieldInputs(context.state, this.repeat.options.name, itemState.itemId)
          }
          return {
            id: getListItemId(index),
            cells: columns.map(({ component }) => buildCell(fields, component, item)),
            actions: (engineRows[index].actions?.items ?? []).map((action) => ({
              ...action,
              visuallyHiddenText: itemTitle
            }))
          }
        })
      }
    }
  }

  page.makeGetItemDeleteRouteHandler = function () {
    const handler = makeGetItemDeleteRouteHandler.call(this)
    return (request, context, h) => {
      // The engine renders this page itself, so its view model is changed on the way to the view.
      const toolkit = Object.create(h)
      toolkit.view = (viewName, viewModel, options) =>
        h.view(viewName, { ...viewModel, ...getRemoveViewModel(this, request, context, viewModel) }, options)
      return handler(request, context, toolkit)
    }
  }

  decoratedPages.add(page)
}

/**
 * A question's answer is formatted as on Check answers. One part of a compound
 * question, such as an address postcode, is shown as saved.
 * @param {ReturnType<typeof getRepeatItemFields>} fields
 * @param {string} component
 * @param {{ itemState: RepeatItemState, itemContext: FormContext, inputs?: Record<string, string> }} item
 * @returns {{ text?: string, html?: string }}
 */
function buildCell(fields, component, item) {
  const question = fields.find(({ field }) => field.name === component)
  if (!question) {
    return { text: String(item.itemState[component] ?? NOT_PROVIDED) }
  }

  return buildRepeatItemRow({ ...question, ...item }).value
}

/**
 * Names the item from the table's first column, as in "Remove East Farm Ltd?".
 * @param {RepeatPageController} repeatPage
 * @param {FormContextRequest} request
 * @param {FormContext} context
 * @param {{ sectionTitle?: string, itemTitle?: string }} viewModel - The engine's remove page view model
 */
function getRemoveViewModel(repeatPage, request, context, viewModel) {
  const item = repeatPage.getItemFromList(repeatPage.getListFromState(context.state), repeatPage.getItemId(request))
  const [{ component }] = /** @type {ListTableConfig} */ (getListTableConfig(repeatPage)).columns
  // Liquid placeholders, not the values themselves: Liquid escapes them when the page is rendered.
  const itemName = `{{ ${component} | default: itemTitle }}`
  const itemContext = getRepeatItemContext(context, { ...item, itemTitle: viewModel.itemTitle })
  return {
    context: itemContext,
    pageTitle: `Remove ${itemName}?`,
    confirmation: {
      html: evaluateTemplate(`${itemName} will be removed from your application and cannot be undone.`, itemContext)
    },
    buttonConfirm: { text: 'Remove and continue' },
    itemTitle: viewModel.sectionTitle ? undefined : viewModel.itemTitle,
    backLink: { text: 'Back', href: getRepeatListHref(repeatPage, request) }
  }
}

/**
 * @import { AnyFormRequest, FormContext, FormContextRequest, RepeatItemState } from '@defra/forms-engine-plugin/types'
 * @import { ListTableConfig } from './multi-page-repeat.js'
 */
