import { YarKeys } from '../constants/session-keys.js'
import { getNumberFieldInputs } from '../helpers/state/persist-formatting.js'

/**
 * An item of a multi-page repeater is saved to the application by its last
 * step. Until then its answers are held in the session, and laid over the saved
 * list for requests to that item's steps only. Showing the list or removing an
 * item discards it, so an item that is opened again starts from its saved answers.
 */

/**
 * @param {RepeatPageController} repeatPage
 * @param {AnyFormRequest} request
 * @param {FormState} state - The saved application state
 * @returns {FormState} The state with the item being added or changed in its list
 */
export function withItemDraft(repeatPage, request, state) {
  const draft = /** @type {ItemDraft | undefined} */ (request.yar.get(YarKeys.REPEAT_ITEM_DRAFT))
  const { itemId } = request.params
  if (!itemId || draft?.item?.itemId !== itemId) {
    return state
  }

  const { name } = repeatPage.repeat.options
  const list = repeatPage.getListFromState(state)
  const isSaved = list.some((item) => item.itemId === itemId)
  const itemState = {
    ...state,
    [name]: isSaved ? list.map((item) => (item.itemId === itemId ? draft.item : item)) : [...list, draft.item]
  }
  if (!draft.numberInputs) {
    return itemState
  }

  const numberInputs = /** @type {Record<string, object> | undefined} */ (state.$$__repeatNumberFieldInputs)
  return {
    ...itemState,
    // Not an answer, so not one of the engine's state value types.
    $$__repeatNumberFieldInputs: /** @type {any} */ ({
      ...numberInputs,
      [name]: { ...numberInputs?.[name], [itemId]: draft.numberInputs }
    })
  }
}

/**
 * Holds the item instead of saving it, with the precision entered for its numbers.
 * @param {RepeatPageController} repeatPage
 * @param {AnyFormRequest} request
 * @param {FormState} state - The state with the item's answers so far
 * @returns {FormState}
 */
export function holdItemDraft(repeatPage, request, state) {
  const { name } = repeatPage.repeat.options
  const { itemId } = request.params
  request.yar.set(YarKeys.REPEAT_ITEM_DRAFT, {
    item: repeatPage.getItemFromList(repeatPage.getListFromState(state), itemId),
    numberInputs: getNumberFieldInputs(state, name, itemId)
  })
  return state
}

/**
 * @param {AnyFormRequest} request
 */
export function clearItemDraft(request) {
  request.yar.clear(YarKeys.REPEAT_ITEM_DRAFT)
}

/**
 * @typedef {{ item: RepeatItemState, numberInputs?: Record<string, string> }} ItemDraft
 * @import { AnyFormRequest, FormState, RepeatItemState } from '@defra/forms-engine-plugin/types'
 * @import { RepeatPageController } from '@defra/forms-engine-plugin/controllers/RepeatPageController.js'
 */
