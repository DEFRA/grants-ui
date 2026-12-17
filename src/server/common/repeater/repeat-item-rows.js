import {
  CheckboxesField,
  EastingNorthingField,
  FileUploadField,
  LatLongField,
  MultilineTextField,
  UkAddressField
} from '@defra/forms-engine-plugin/components'
import { ItemField } from '@defra/forms-engine-plugin/engine/models/SummaryViewModel.js'
import { evaluateTemplate } from '@defra/forms-engine-plugin/engine/helpers.js'
import { getAnswerMarkdown, markdown } from '@defra/forms-engine-plugin/engine/components/helpers/components.js'
import { escapeText } from 'entities'
import { formatNumberAnswer, getNumberFormatter } from '../helpers/number-formatter.js'
import { getNumberDisplayValue } from '../helpers/number-display-value.js'

export const NOT_PROVIDED = 'Not provided'

function renderAnswerValue(field, itemState) {
  if (field instanceof CheckboxesField || field instanceof FileUploadField) {
    const html = markdown.parse(escapeText(getAnswerMarkdown(field, itemState)), { async: false }).trim()
    return html ? { html } : { text: NOT_PROVIDED }
  }

  if (field instanceof UkAddressField) {
    return renderMultilineAnswer(field.getContextValueFromState(itemState)?.join('\n'))
  }

  if (field instanceof EastingNorthingField || field instanceof LatLongField) {
    return renderMultilineAnswer(field.getDisplayStringFromState(itemState))
  }

  const text = field.getDisplayStringFromState(itemState)
  return field instanceof MultilineTextField ? renderMultilineAnswer(text) : { text: text || NOT_PROVIDED }
}

function renderMultilineAnswer(text) {
  return text?.trim() ? { html: escapeText(text).replace(/\r?\n/g, '<br>') } : { text: NOT_PROVIDED }
}

/**
 * Resolves templates in repeat titles and labels against one item's answers.
 * @param {FormContext} context
 * @param {Record<string, unknown>} itemState
 * @returns {FormContext}
 */
export function getRepeatItemContext(context, itemState) {
  return { ...context, relevantState: { ...context.relevantState, .../** @type {FormState} */ (itemState) } }
}

/**
 * Builds a summary row for one field of a saved repeat item.
 * @param {object} options
 * @param {PageControllerClass} options.page - Page that owns the field
 * @param {Field} options.field
 * @param {Record<string, any>} options.itemState
 * @param {FormContext} options.itemContext - From {@link getRepeatItemContext}
 * @param {Record<string, string>} [options.inputs] - Entered number precision for the item
 * @returns {SummaryListRow}
 */
export function buildRepeatItemRow({ page, field, itemState, itemContext, inputs }) {
  const answer = ItemField(page, itemState, field, { path: page.path })
  const component = /** @type {{ type: string, options?: { format?: string } } | undefined} */ (
    itemContext.componentDefMap.get(field.name)
  )
  const rawValue = itemState[field.name]
  const displayValue =
    component?.type === 'NumberField' && getNumberFormatter(component.options?.format)
      ? getNumberDisplayValue(rawValue, inputs?.[field.name])
      : rawValue
  const formatted = formatNumberAnswer(component, displayValue)
  const value = formatted === undefined ? renderAnswerValue(field, itemState) : { text: formatted || NOT_PROVIDED }
  return {
    key: { text: evaluateTemplate(answer.title, itemContext) },
    value: { ...value, classes: 'app-prose-scope' }
  }
}

/**
 * @import { FormContext, FormState, SummaryListRow } from '@defra/forms-engine-plugin/types'
 * @import { PageControllerClass } from '@defra/forms-engine-plugin/engine/pageControllers/helpers/pages.js'
 * @import { Field } from '@defra/forms-engine-plugin/engine/components/helpers/components.js'
 */
