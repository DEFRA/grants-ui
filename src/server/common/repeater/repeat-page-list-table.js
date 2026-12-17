import { RepeatPageController } from '@defra/forms-engine-plugin/controllers/RepeatPageController.js'
import { evaluateTemplate, getPage } from '@defra/forms-engine-plugin/engine/helpers.js'
import { findIncompleteItemPage, getListItemId, getListTableConfig, getRepeatItemFields } from './multi-page-repeat.js'
import { NOT_PROVIDED, buildRepeatItemRow, getRepeatItemContext } from './repeat-item-rows.js'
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

  const { getListSummaryViewModel } = page

  page.listSummaryViewName = LIST_TABLE_VIEW

  page.getListSummaryViewModel = function (request, context, list, translator) {
    const viewModel = getListSummaryViewModel.call(this, request, context, list, translator)
    const { title, intro, addText, columns } = /** @type {ListTableConfig} */ (getListTableConfig(this))
    const engineRows = viewModel.checkAnswers[0].summaryList.rows

    return {
      ...viewModel,
      pageTitle: title ?? viewModel.pageTitle,
      listTable: {
        intro: intro && evaluateTemplate(intro, context),
        addText,
        headings: columns.map((column) => column.title),
        rows: list.map((itemState, index) => {
          const itemTitle = `${this.repeat.options.title} ${index + 1}`
          return {
            id: getListItemId(index),
            cells: columns.map(({ component }) => buildCell(this, context, itemState, component)),
            incomplete: Boolean(findIncompleteItemPage(this, itemState)),
            actions: (engineRows[index].actions?.items ?? []).map((action) => ({
              ...action,
              visuallyHiddenText: itemTitle
            }))
          }
        })
      }
    }
  }

  decoratedPages.add(page)
}

/**
 * A question's answer is formatted as on Check answers. One part of a compound
 * question, such as an address postcode, is shown as saved.
 * @param {RepeatPageController} repeatPage
 * @param {FormContext} context
 * @param {RepeatItemState} itemState
 * @param {string} component
 * @returns {{ text?: string, html?: string }}
 */
function buildCell(repeatPage, context, itemState, component) {
  const question = getRepeatItemFields(repeatPage).find(({ field }) => field.name === component)
  if (!question) {
    return { text: String(itemState[component] ?? NOT_PROVIDED) }
  }

  return buildRepeatItemRow({
    ...question,
    itemState,
    itemContext: getRepeatItemContext(context, itemState),
    inputs: getNumberFieldInputs(context.state, repeatPage.repeat.options.name, itemState.itemId)
  }).value
}

/**
 * @import { AnyFormRequest, FormContext, RepeatItemState } from '@defra/forms-engine-plugin/types'
 * @import { ListTableConfig } from './multi-page-repeat.js'
 */
