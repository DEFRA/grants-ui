import { RepeatPageController } from '@defra/forms-engine-plugin/controllers/RepeatPageController.js'
import { evaluateTemplate, getPage } from '@defra/forms-engine-plugin/engine/helpers.js'
import pluralize from 'pluralize'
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
    const { title, intro, addText, emptyText, columns } = /** @type {ListTableConfig} */ (getListTableConfig(this))
    const engineRows = viewModel.checkAnswers[0].summaryList.rows
    const fields = getRepeatItemFields(this)

    return {
      ...viewModel,
      pageTitle: title ?? viewModel.pageTitle,
      listTable: {
        intro: intro && evaluateTemplate(intro, context),
        addText,
        emptyText: emptyText ?? `You have not added any ${pluralize(this.repeat.options.title.toLowerCase())}`,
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
 * @import { AnyFormRequest, FormContext, RepeatItemState } from '@defra/forms-engine-plugin/types'
 * @import { ListTableConfig } from './multi-page-repeat.js'
 */
