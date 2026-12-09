import SelectActionsBasePageController from '~/src/server/land-grants/controllers/select-actions-base-page.controller.js'
import {
  getChosenAreaFieldsHtml,
  getParcelSummaryList,
  mapActionsToViewModel
} from '~/src/server/land-grants/view-models/select-actions.view-model.js'
import { getRequiredActionConsents } from '~/src/server/land-grants/utils/consent-types.js'
import {
  addSelectedActionsToState,
  mergeRecomputedAvailability
} from '~/src/server/land-grants/view-state/land-parcel.view-state.js'
import {
  validateSelectedActionQuantities,
  validateSelectedActions
} from '~/src/server/land-grants/validators/land-actions.validator.js'
import {
  getSelectedActionCodes,
  SELECTED_ACTIONS_FIELD_NAME
} from '~/src/server/land-grants/utils/selected-actions-field.js'
import { getActionQuantityFieldName } from '~/src/shared/action-quantity-field.js'
import {
  fetchActionsForParcel,
  fetchActionsWithPlannedActions
} from '~/src/server/land-grants/services/land-grants.service.js'
import { error, LogCodes } from '~/src/server/common/helpers/logging/log.js'
import { getLandGrantsUserContext } from '~/src/server/land-grants/services/land-grants-user-context.js'
import { requiresQuantityInput } from '~/src/shared/action-quantity-type.js'
import {
  CONFIRM_LAND_AND_ACTIONS_PATH,
  isChangingActionsFromConfirmLandAndActions,
  isFromConfirmLandAndActions,
  withConfirmLandAndActionsOrigin
} from '~/src/server/land-grants/utils/confirm-land-and-actions-navigation.js'

/**
 * Builds plannedActions for every checked action from its own landActionQuantity_<code>
 * field - a real, user-typed value for a quantity action, or a hidden field
 * the client keeps in sync with its live chosen area otherwise.
 * @param {object} payload
 * @param {Array} actions
 * @returns {PlannedAction[]}
 */
function buildPlannedActionsFromFields(payload, actions) {
  const selectedCodes = new Set(getSelectedActionCodes(payload))
  return actions.flatMap((action) => {
    if (!selectedCodes.has(action.code)) {
      return []
    }
    const quantity = Number(payload[getActionQuantityFieldName(action.code)])
    return Number.isFinite(quantity) && quantity > 0
      ? [{ actionCode: action.code, quantity, unit: action.availability?.unit }]
      : []
  })
}

export default class SelectActionsPageController extends SelectActionsBasePageController {
  viewName = 'select-actions'
  actionFieldName = SELECTED_ACTIONS_FIELD_NAME
  fetchActionsService = fetchActionsForParcel

  /**
   * Get view model for the page with actions
   * @param {AnyFormRequest} request
   * @param {FormContext} context
   * @param {Array} actions
   * @param {Array} addedActions
   * @param {Record<string, string>} [quantityErrorsByCode] - Quantity validation error text, keyed by action code
   * @param {{ sheetId: string, parcelId: string, size?: Size }} [parcel] - Identifiers and area for the
   * @param {boolean} [hasErrors] - Whether this page load is redisplaying a rejected submission
   *   "Selected land parcel" summary
   * @returns {object}
   */
  getViewModelWithActions(request, context, actions, addedActions, quantityErrorsByCode, parcel, hasErrors = false) {
    quantityErrorsByCode ??= {}
    parcel ??= { sheetId: '', parcelId: '' }
    const fromConfirmLandAndActions = isFromConfirmLandAndActions(request)
    const previousPage = this.getHref(this.getPreviousPagePath())
    const { selectedLandParcel } = this.resolveParcelContext(request)
    const baseSelectLandParcelPath = selectedLandParcel
      ? `${previousPage}?parcelId=${encodeURIComponent(selectedLandParcel)}`
      : previousPage
    const selectLandParcelPath = fromConfirmLandAndActions
      ? withConfirmLandAndActionsOrigin(baseSelectLandParcelPath)
      : baseSelectLandParcelPath
    const viewModel = super.getViewModel(request, context)
    const hideParcelChange = isChangingActionsFromConfirmLandAndActions(request)
    const backLink = viewModel.backLink
    return {
      ...viewModel,
      ...(!hideParcelChange &&
        backLink?.href === previousPage && { backLink: { ...backLink, href: selectLandParcelPath } }),
      actionFieldName: this.actionFieldName,
      addedActions,
      actionItems: mapActionsToViewModel(actions, addedActions, quantityErrorsByCode, hasErrors),
      chosenAreaFieldsHtml: getChosenAreaFieldsHtml(actions, addedActions),
      pageConsents: getRequiredActionConsents(actions),
      selectLandParcelPath,
      cancelHref: fromConfirmLandAndActions ? this.getHref(CONFIRM_LAND_AND_ACTIONS_PATH) : undefined,
      hideParcelChange,
      parcelSummaryList: getParcelSummaryList(parcel.sheetId, parcel.parcelId, parcel.size)
    }
  }

  /**
   * Validate the user input submitted from the page
   * @param {object} payload
   * @returns {object}
   */
  validateUserInput(payload) {
    return validateSelectedActions(payload)
  }

  /**
   * @param {object} payload
   * @param {Array} actions
   * @returns {Array<{ text: string, href?: string }>}
   */
  validateActionQuantities(payload, actions) {
    return validateSelectedActionQuantities(payload, actions)
  }

  /**
   * Same shape as the quantity validator's own errors, so both feed one
   * presenter.
   * @param {object} _payload
   * @param {Array<{ code?: string, description: string }>} failedMessages
   * @returns {Array<{ text: string, href?: string, code?: string }>}
   */
  buildValidationErrors(_payload, failedMessages) {
    return failedMessages.map((e) => ({
      text: e.description,
      href: e.code ? `#${getActionQuantityFieldName(e.code)}` : undefined,
      ...(e.code && { code: e.code })
    }))
  }

  /**
   * @param {object} payload
   * @returns {Array<string>}
   */
  extractSelectedActionCodes(payload) {
    return getSelectedActionCodes(payload)
  }

  /**
   * @param {object} payload
   * @param {Array} actions
   * @returns {Array<{ code: string, description: string, value?: string|number }>}
   */
  getAddedActionsForValidationError(payload, actions) {
    const selectedCodes = getSelectedActionCodes(payload)
    return selectedCodes.flatMap((code) => {
      const actionInfo = actions.find((a) => a.code === code)
      if (!actionInfo) {
        return []
      }
      return [{ code, description: actionInfo.description, value: payload[getActionQuantityFieldName(code)] ?? '' }]
    })
  }

  /**
   * @param {object} prevState
   * @param {object} payload
   * @param {Array} actions
   * @param {object} fetchedParcel
   * @returns {object}
   */
  writeActionsToState(prevState, payload, actions, fetchedParcel) {
    return addSelectedActionsToState(prevState, payload, actions, fetchedParcel)
  }

  /**
   * Recomputes availability for every action against the quantity claims
   * in this same submission.
   * @param {AnyFormRequest} request
   * @param {{ selectedLandParcel: string, sheetId: string, parcelId: string }} parcel
   * @param {object} payload
   * @param {Array} actions
   * @returns {Promise<Array>}
   */
  async recomputeActionsForState(request, parcel, payload, actions) {
    const plannedActions = buildPlannedActionsFromFields(payload, actions)
    if (!plannedActions.length) {
      return actions
    }

    const { sheetId, parcelId } = parcel
    let recomputed
    try {
      const userContext = getLandGrantsUserContext(request)
      ;({ actions: recomputed } = await fetchActionsWithPlannedActions(
        { parcelId, sheetId, plannedActions },
        userContext
      ))
    } catch (err) {
      const { sbi } = request.auth.credentials
      const { message: errorMessage, status: statusCode } = /** @type {Error & {status?: number}} */ (err)
      error(LogCodes.LAND_GRANTS.FETCH_ACTIONS_ERROR, { sbi, sheetId, parcelId, errorMessage, statusCode }, request)
      return actions
    }

    // Self-competing contract: a non-quantity action's own claim is what was
    // just sent, not the response's own-claim-excluded headroom. Skipped for
    // quantity actions - their conditional's max/hint needs the true headroom.
    const sentByCode = new Map(plannedActions.map((p) => [p.actionCode, p.quantity]))
    const actionsByCode = new Map(actions.map((a) => [a.code, a]))
    const withSentClaim = recomputed.map((action) => {
      const needsQuantity = requiresQuantityInput(actionsByCode.get(action.code))
      return sentByCode.has(action.code) && !needsQuantity
        ? { ...action, availability: { ...action.availability, value: sentByCode.get(action.code) } }
        : action
    })

    return mergeRecomputedAvailability(actions, withSentClaim)
  }
}

/**
 * @import { FormContext, AnyFormRequest } from '@defra/forms-engine-plugin/engine/types.js'
 * @import { PlannedAction, Size } from '~/src/server/land-grants/types/land-grants.client.d.js'
 */
