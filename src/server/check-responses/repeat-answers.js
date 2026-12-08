import { RepeatPageController } from '@defra/forms-engine-plugin/controllers/RepeatPageController.js'
import {
  CheckboxesField,
  EastingNorthingField,
  FileUploadField,
  LatLongField,
  MultilineTextField,
  UkAddressField
} from '@defra/forms-engine-plugin/components'
import { ItemField } from '@defra/forms-engine-plugin/engine/models/SummaryViewModel.js'
import { evaluateTemplate, redirectPath } from '@defra/forms-engine-plugin/engine/helpers.js'
import { getAnswerMarkdown, markdown } from '@defra/forms-engine-plugin/engine/components/helpers/components.js'
import { escapeText } from 'entities'
import { shouldDisplayAnswer } from '../common/helpers/answer-components.js'
import { formatNumberAnswer, getNumberFormatter } from '../common/helpers/number-formatter.js'
import { getNumberDisplayValue } from '../common/helpers/number-display-value.js'
import { getNumberFieldInputs } from '../common/helpers/state/persist-formatting.js'

const NOT_PROVIDED = 'Not provided'

function renderAnswerValue(field, itemState, translator) {
  if (field instanceof CheckboxesField || field instanceof FileUploadField) {
    const answer = getAnswerMarkdown(field, itemState, { format: 'summary' }, translator)
    const html = markdown.parse(escapeText(answer), { async: false }).trim()
    return html ? { html } : { text: NOT_PROVIDED }
  }

  if (field instanceof UkAddressField) {
    return renderMultilineAnswer(field.getContextValueFromState(itemState)?.join('\n'))
  }

  if (field instanceof EastingNorthingField || field instanceof LatLongField) {
    return renderMultilineAnswer(field.getDisplayStringFromState(itemState, translator))
  }

  const text = field.getDisplayStringFromState(itemState, translator)
  return field instanceof MultilineTextField ? renderMultilineAnswer(text) : { text: text || NOT_PROVIDED }
}

function renderMultilineAnswer(text) {
  return text?.trim() ? { html: escapeText(text).replace(/\r?\n/g, '<br>') } : { text: NOT_PROVIDED }
}

/**
 * Associates each repeat answer row with cards built from relevant item state.
 * Run while the engine's detail items and summary rows still share their indexes.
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
      if (!(page instanceof RepeatPageController) || !context.relevantPages.includes(page) || !row) {
        return
      }

      const fields = page.collection.fields.filter(shouldDisplayAnswer)
      if (page.collection.fields.length && !fields.length) {
        cardsByRow.set(row, [])
        return
      }

      const list = page.getListFromState(context.relevantState)
      if (!list.length) {
        row.value = { text: NOT_PROVIDED }
        return
      }

      const translator = context.translator ?? page.model.createTranslator()
      cardsByRow.set(
        row,
        list.map((itemState, index) => {
          const itemContext = { ...context, relevantState: { ...context.relevantState, ...itemState } }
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
            rows: fields.map((field) => {
              const answer = ItemField(page, itemState, field, { path: page.path }, translator)
              const component = /** @type {{ type: string, options?: { format?: string } } | undefined} */ (
                context.componentDefMap.get(field.name)
              )
              const rawValue = itemState[field.name]
              const displayValue =
                component?.type === 'NumberField' && getNumberFormatter(component.options?.format)
                  ? getNumberDisplayValue(rawValue, inputs?.[field.name])
                  : rawValue
              const formatted = formatNumberAnswer(component, displayValue)
              const value =
                formatted === undefined
                  ? renderAnswerValue(field, itemState, translator)
                  : { text: formatted || NOT_PROVIDED }
              return {
                key: { text: evaluateTemplate(answer.title, itemContext) },
                value: { ...value, classes: 'app-prose-scope' }
              }
            })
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
