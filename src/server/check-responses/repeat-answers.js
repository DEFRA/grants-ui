import { RepeatPageController } from '@defra/forms-engine-plugin/controllers/RepeatPageController.js'
import { evaluateTemplate, redirectPath } from '@defra/forms-engine-plugin/engine/helpers.js'
import { shouldDisplayAnswer } from '../common/helpers/answer-components.js'
import { getRepeatItemFields, isRepeatItemPage } from '../common/repeater/multi-page-repeat.js'
import { NOT_PROVIDED, buildRepeatItemRow, getRepeatItemContext } from '../common/repeater/repeat-item-rows.js'
import { getNumberFieldInputs } from '../common/helpers/state/persist-formatting.js'

/**
 * Associates each repeat answer row with cards built from relevant item state.
 * Run while the engine's detail items and summary rows still share their indexes.
 * Fields on a repeater's item pages are shown in its cards, not as rows of their own.
 * @param {{ details?: Detail[], checkAnswers?: AnswerSection[] }} viewModel
 * @param {FormContext} context
 * @param {string} returnUrl
 * @returns {Map<SummaryListRow, SummaryList[]>}
 */
export function buildRepeatAnswerCards(viewModel, context, returnUrl) {
  const cardsByRow = new Map()
  viewModel.details?.forEach((detail, sectionIndex) => {
    detail.items?.forEach((item, itemIndex) => {
      const { page } = item
      const row = viewModel.checkAnswers?.[sectionIndex]?.summaryList?.rows[itemIndex]
      if (row && isRepeatItemPage(page)) {
        cardsByRow.set(row, [])
        return
      }
      if (!(page instanceof RepeatPageController) || !context.relevantPages.includes(page) || !row) {
        return
      }

      const allFields = getRepeatItemFields(page)
      const fields = allFields.filter(({ field }) => shouldDisplayAnswer(field))
      if (allFields.length && !fields.length) {
        cardsByRow.set(row, [])
        return
      }

      const list = page.getListFromState(context.relevantState)
      if (!list.length) {
        row.value = { text: NOT_PROVIDED }
        return
      }

      cardsByRow.set(
        row,
        list.map((itemState, index) => {
          const itemContext = getRepeatItemContext(context, itemState)
          const title = `${evaluateTemplate(page.repeat.options.title, itemContext)} ${index + 1}`
          const inputs = getNumberFieldInputs(context.state, page.repeat.options.name, itemState.itemId)
          return {
            card: {
              title: { text: title },
              actions: {
                items: context.isForceAccess
                  ? []
                  : [
                      {
                        href: redirectPath(page.getHref(`${page.path}${page.getSummaryPath()}`), { returnUrl }),
                        text: 'Change',
                        classes: 'govuk-link--no-visited-state'
                      }
                    ]
              }
            },
            rows: fields.map(({ page: fieldPage, field }) =>
              buildRepeatItemRow({ page: fieldPage, field, itemState, itemContext, inputs })
            )
          }
        })
      )
    })
  })
  return cardsByRow
}

/**
 * Splits ordinary answer lists around repeat cards, preserving form order.
 * Run after other summary customisations so additional answers are included.
 * @param {{ checkAnswers?: AnswerSection[] }} viewModel
 * @param {Map<SummaryListRow, SummaryList[]>} cardsByRow
 */
export function applyRepeatAnswerCards(viewModel, cardsByRow) {
  viewModel.checkAnswers?.forEach((section) => {
    const rows = section.summaryList?.rows ?? []
    if (!rows.some((row) => cardsByRow.has(row))) {
      return
    }

    const answerGroups = []
    let ordinaryRows = []
    for (const row of rows) {
      const cards = cardsByRow.get(row)
      if (cards) {
        if (ordinaryRows.length) {
          answerGroups.push({ ...section.summaryList, rows: ordinaryRows })
          ordinaryRows = []
        }
        answerGroups.push(...cards)
      } else {
        ordinaryRows.push(row)
      }
    }
    if (ordinaryRows.length) {
      answerGroups.push({ ...section.summaryList, rows: ordinaryRows })
    }
    section.answerGroups = answerGroups
  })
}

/**
 * @typedef {CheckAnswers & { answerGroups?: SummaryList[] }} AnswerSection
 * @import { FormContext, CheckAnswers, SummaryList, SummaryListRow } from '@defra/forms-engine-plugin/types'
 * @import { Detail } from '@defra/forms-engine-plugin/engine/models/types.js'
 */
