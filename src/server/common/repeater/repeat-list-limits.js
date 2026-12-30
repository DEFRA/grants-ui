import { RepeatPageController } from '@defra/forms-engine-plugin/controllers/RepeatPageController.js'
import { getPage } from '@defra/forms-engine-plugin/engine/helpers.js'
import { getListTableConfig } from './multi-page-repeat.js'

/**
 * The fewest and most items a list shown as a table may hold. The limits come
 * from the range listed for an earlier answer (`rangeFromState`), or else from
 * numbers in state (`minFromState`, `maxFromState`). They are used within the
 * limits in `repeat.schema`, which the engine always enforces.
 * @param {RepeatPageController} repeatPage
 * @param {FormState} state
 * @returns {{ min: number, max: number }}
 */
export function getListLimits(repeatPage, state) {
  const { min, max } = repeatPage.repeat.schema
  const { rangeFromState, minFromState = '', maxFromState = '' } = getListTableConfig(repeatPage) ?? {}
  const answer = /** @type {string} */ (state[rangeFromState?.name ?? ''])
  const range = rangeFromState?.ranges[answer] ?? { min: state[minFromState], max: state[maxFromState] }
  const maxInForce = within(range.max, min, max) ?? max
  return { min: within(range.min, min, maxInForce) ?? min, max: maxInForce }
}

/**
 * @param {unknown} value
 * @param {number} lowest
 * @param {number} highest
 * @returns {number | undefined} The value kept within the range, when it is a number
 */
function within(value, lowest, highest) {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(Math.max(value, lowest), highest) : undefined
}

/**
 * @param {RepeatPageController} repeatPage
 * @param {FormState} state
 * @returns {boolean} Always true for a list that is not shown as a table
 */
export function isWithinListLimits(repeatPage, state) {
  if (!getListTableConfig(repeatPage)) {
    return true
  }
  const { min, max } = getListLimits(repeatPage, state)
  const count = repeatPage.getListFromState(state).length
  return count >= min && count <= max
}

/**
 * The engine only knows the static limits, so pages after a list that is
 * outside the limits in force are sent back to it.
 * @param {AnyFormRequest} request
 * @param {FormContext} context
 * @returns {string | undefined} The list to return to
 */
export function findListOutsideLimits(request, context) {
  const { model } = request.app
  if (!model) {
    return undefined
  }

  const page = /** @type {{ repeatPagePath?: string }} */ (getPage(model, request))
  for (const relevantPage of context.relevantPages) {
    // The list itself and its item pages are where the user puts it right.
    if (relevantPage === page || relevantPage.path === page.repeatPagePath) {
      return undefined
    }
    if (relevantPage instanceof RepeatPageController && !isWithinListLimits(relevantPage, context.state)) {
      return relevantPage.getHref(`${relevantPage.path}${relevantPage.getSummaryPath()}`)
    }
  }
  return undefined
}

/**
 * @import { AnyFormRequest, FormContext, FormState } from '@defra/forms-engine-plugin/types'
 */
