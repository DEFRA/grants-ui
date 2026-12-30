import { QuestionPageController } from '@defra/forms-engine-plugin/controllers/QuestionPageController.js'
import Joi from 'joi'
import { withTaskContext } from '~/src/server/task-list/task-list.helper.js'
import { getParcelIdsFromPayload } from '~/src/server/land-grants/utils/parcel-request.utils.js'
import { fetchActionsForParcel, fetchParcels } from '~/src/server/land-grants/services/land-grants.service.js'
import { fetchAuthorisedParcelIds } from '~/src/server/land-grants/services/parcel-cache.js'
import { applyParcelSearch, buildParcelList } from './parcel-list.view-model.js'
import { attempt } from '~/src/server/common/helpers/attempt.js'
import { logUpstreamError } from '~/src/server/common/helpers/logging/upstream-error.js'
import { readUpstreamStatus } from '~/src/server/common/helpers/errors.js'
import { getLandGrantsUserContext } from '~/src/server/land-grants/services/land-grants-user-context.js'
import { formatParcelReference, parseLandParcel } from '~/src/shared/format-parcel.js'
import { isActionAvailable } from '~/src/shared/availability.js'
import { escapeHtml } from '@hapi/hoek'
import { error, log, LogCodes } from '~/src/server/common/helpers/logging/log.js'
import { isNoActionsMockEnabled } from '~/src/server/common/helpers/mock-overrides.js'
import {
  CONFIRM_LAND_AND_ACTIONS_PATH,
  isFromConfirmLandAndActions,
  withConfirmLandAndActionsOrigin
} from '~/src/server/land-grants/utils/confirm-land-and-actions-navigation.js'

// fetchParcels combines the DAL parcel lookup with the land-grants parcel sizes.
const PARCELS_UPSTREAM_ENDPOINT = 'Land parcels lookup'
const SERVICE_LAND_GRANTS = 'land-grants-api'
const DEFAULT_PARCEL_PAGE_SIZE = 20
// Far longer than any parcel reference; anything beyond it cannot match.
const PARCEL_SEARCH_MAX_LENGTH = 100
const PARCEL_ERROR_HREF = '#land-parcels'
const PARCEL_SEARCH_INPUT_HREF = '#parcel-search-input'

/**
 * The land parcel search carried in the page URL, so it survives the view
 * toggle, a reload and a rejected Continue.
 * @param {FormRequest | FormRequestPayload} request
 * @returns {string}
 */
const readParcelSearch = (request) => {
  const value = request.query?.parcelSearch
  return typeof value === 'string' ? value.trim().slice(0, PARCEL_SEARCH_MAX_LENGTH) : ''
}

/**
 * This page's URL with the given search and any return-to-confirm origin.
 * @param {FormRequest | FormRequestPayload} request
 * @param {string} parcelSearch
 */
const parcelPageHref = (request, parcelSearch) => {
  const href = parcelSearch ? `${request.path}?${new URLSearchParams({ parcelSearch })}` : request.path
  return isFromConfirmLandAndActions(request) ? withConfirmLandAndActionsOrigin(href) : href
}

/**
 * A rejected Continue from the list, or a link to a page of the list.
 * @param {FormRequest | FormRequestPayload} request
 */
const isListViewRequested = (request) => {
  const payload = /** @type {Record<string, unknown> | undefined} */ (request.payload)
  return payload?.parcelView === 'list' || (request.method === 'get' && request.query?.parcelPage !== undefined)
}

/**
 * The search form's view model.
 * @param {FormRequest | FormRequestPayload} request
 * @param {string} query
 * @param {boolean} noMatches
 */
const parcelSearchViewModel = (request, query, noMatches) => ({
  query,
  action: request.path,
  origin: isFromConfirmLandAndActions(request) ? request.query.origin : undefined,
  clearHref: parcelPageHref(request, ''),
  noMatches
})

/**
 * No matches hides the list and map, so parcel errors lead to the search instead.
 * @param {Array<Record<string, unknown>>} errors
 */
const errorsLeadingToSearch = (errors) =>
  errors.map((parcelError) =>
    parcelError.href === PARCEL_ERROR_HREF ? { ...parcelError, href: PARCEL_SEARCH_INPUT_HREF } : parcelError
  )

/** @param {string} selectedParcelId */
const noEligibleActionsError = (selectedParcelId) =>
  `There are no actions available for parcel ${escapeHtml(formatParcelReference(selectedParcelId))}. Select another land parcel to continue.`

export default class MapSelectPageController extends withTaskContext(QuestionPageController) {
  viewName = 'map-select-parcel'

  /** @type {boolean} */
  multiSelect = false

  /** @type {boolean} */
  singleParcelSubmission = false

  /** @type {string[]} */
  enabledLandActions = []

  /**
   * @param {FormModel} model
   * @param {PageDef} pageDef
   */
  constructor(model, pageDef) {
    super(model, pageDef)

    const metadata = /** @type {Record<string, unknown>} */ (model.def.metadata ?? {})
    const config = /** @type {Record<string, unknown>} */ (
      /** @type {Record<string, Record<string, unknown>>} */ (metadata.pageConfig)?.[pageDef.path] ?? {}
    )

    // Grant-level config: when only a single land parcel is allowed in state, multiple selection is always disabled.
    this.singleParcelSubmission = metadata.singleParcelSubmission === true
    this.multiSelect = !this.singleParcelSubmission && Boolean(config.multiSelect)
    this.showParcelDetails = config.showParcelDetails !== false
    this.requireAvailableActions = config.requireAvailableActions !== false
    if (this.multiSelect) {
      // The controller reads the submitted IDs from the raw payload. Keep them
      // out of component state, where landParcels stores saved land and actions.
      this.collection.formSchema = this.collection.formSchema.keys({ landParcels: Joi.any().strip() })
    }

    const { parcelPageSize } = config
    this.parcelPageSize =
      typeof parcelPageSize === 'number' && Number.isSafeInteger(parcelPageSize) && parcelPageSize > 0
        ? parcelPageSize
        : DEFAULT_PARCEL_PAGE_SIZE

    this.enabledLandActions = Array.isArray(metadata.enabledLandActions) ? metadata.enabledLandActions : []
  }

  get keys() {
    // The parcel picker represents the accumulated land and actions in the submission context.
    return [...new Set([...super.keys, 'landParcels'])]
  }

  /**
   * @param {FormContext['state']} state
   * @param {{ id: string }[]} [parcels] Omitted when the parcel lookup failed.
   * @returns {Record<string, unknown>}
   */
  getSavedSelection(state, parcels) {
    if (!this.multiSelect) {
      return {}
    }
    const byPage = /** @type {Record<string, unknown> | undefined} */ (state.multiSelectParcelIdsByPage)
    const savedIds = byPage?.[this.pageDef.path]
    const availableIds = parcels && new Set(parcels.map(({ id }) => id))
    return {
      selectedParcelIds: Array.isArray(savedIds)
        ? savedIds.filter((id) => typeof id === 'string' && (!availableIds || availableIds.has(id)))
        : []
    }
  }

  makeGetRouteHandler() {
    /** @param {FormRequest} request @param {FormContext} context @param {FormResponseToolkit} h */
    return async (request, context, h) => this.handleGet(request, context, h)
  }

  makePostRouteHandler() {
    /** @param {FormRequestPayload} request @param {FormContext} context @param {FormResponseToolkit} h */
    return async (request, context, h) => this.handlePost(request, context, h)
  }

  /**
   * The view model shared by the GET render and the POST validation re-render.
   * @param {FormRequest | FormRequestPayload} request
   * @param {FormContext} context
   * @param {Record<string, unknown>} [extra]
   */
  buildViewModel(request, context, extra = {}) {
    const fromConfirmLandAndActions = isFromConfirmLandAndActions(request)
    return {
      ...super.getViewModel(request, context),
      multiSelect: this.multiSelect,
      showParcelDetails: this.showParcelDetails,
      enabledLandActions: this.enabledLandActions,
      formAction: parcelPageHref(request, readParcelSearch(request)),
      cancelHref: fromConfirmLandAndActions ? this.getHref(CONFIRM_LAND_AND_ACTIONS_PATH) : undefined,
      ...extra
    }
  }

  /**
   * @param {FormRequest} request
   * @param {FormContext} context
   * @param {FormResponseToolkit} h
   */
  handleGet(request, context, h) {
    return this.renderSelection(request, context, h, { requestedParcelId: request.query?.parcelId })
  }

  /**
   * Render the text-list fallback using only the bulk parcel/area lookup.
   * Actions and consent calculations happen only after a parcel is selected.
   * @param {FormRequest | FormRequestPayload} request
   * @param {FormContext} context
   * @param {FormResponseToolkit} h
   * @param {Record<string, unknown>} [extra]
   */
  async renderSelection(request, context, h, extra) {
    const result = await attempt(() => fetchParcels(request, getLandGrantsUserContext(request)))
    const { parcels, totalArea } = buildParcelList(result.ok ? result.value : [], context.state)
    const selection =
      request.method === 'post' && extra
        ? extra
        : { ...this.getSavedSelection(context.state, result.ok ? parcels : undefined), ...extra }
    // Keep any POST validation errors alongside a failure to load the list.
    const errors = [.../** @type {Array<Record<string, unknown>>} */ (selection.errors ?? [])]
    if (!result.ok) {
      const err = /** @type {Error & { code?: unknown, status?: unknown }} */ (result.error)
      logUpstreamError(
        {
          endpoint: PARCELS_UPSTREAM_ENDPOINT,
          service: SERVICE_LAND_GRANTS,
          upstreamStatus: readUpstreamStatus(err),
          errorMessage: err.message
        },
        request
      )
      errors.push({ text: 'Unable to load your land parcels. Try again later.' })
    } else if (!parcels.length) {
      errors.push({ text: 'No land parcels were found for your account.' })
    } else {
      // A successful lookup with parcels adds no errors to the form.
    }
    return h.view(this.viewName, this.buildParcelPage(request, context, parcels, totalArea, { ...selection, errors }))
  }

  /**
   * @param {FormRequest | FormRequestPayload} request
   * @param {FormContext} context
   * @param {ReturnType<typeof buildParcelList>['parcels']} parcels
   * @param {string} totalArea
   * @param {Record<string, unknown> & {errors: Array<Record<string, unknown>>}} extra
   */
  buildParcelPage(request, context, parcels, totalArea, { errors, requestedParcelId, ...extra }) {
    // Pagination depends on the whole list, so its controls exist once a search is cleared.
    const paginated = parcels.length > this.parcelPageSize
    const requestedParcel = parcels.find(({ id }) => id === requestedParcelId)
    const query = readParcelSearch(request)
    const searched = applyParcelSearch(parcels, query)
    const matches = searched.matchCount
    const noMatches = parcels.length > 0 && matches === 0
    const shownErrors = noMatches ? errorsLeadingToSearch(errors) : errors
    return this.buildViewModel(request, context, {
      ...extra,
      ...(!this.multiSelect && requestedParcel && { selectedParcelIds: [requestedParcel.id] }),
      parcels: searched.parcels,
      totalArea,
      ...(this.multiSelect && { parcelAreas: JSON.stringify(parcels.map(({ id, areaHa }) => [id, areaHa])) }),
      parcelRange: { first: matches ? 1 : 0, last: matches, total: matches },
      parcelSearch: parcelSearchViewModel(request, query, noMatches),
      ...(paginated && {
        parcelPagination: { pageSize: this.parcelPageSize },
        showParcelList: isListViewRequested(request)
      }),
      ...(shownErrors.length ? { errors: shownErrors } : {})
    })
  }

  /**
   * One parcel's eligible actions, or null when the fetch failed.
   *
   * Mirrors SelectActionsBasePageController.fetchActions: the catch is per
   * parcel, so one failing fetch cannot decide the outcome for the rest of the
   * selection.
   * @param {FormRequestPayload} request
   * @param {LandGrantsUserContext} userContext
   * @param {{ sheetId: string, parcelId: string }} parcel
   * @returns {Promise<ActionOption[] | null>}
   */
  async fetchActionsOrNull(request, userContext, { sheetId, parcelId }) {
    try {
      const { actions } = await fetchActionsForParcel(
        { sheetId, parcelId, enabledLandActions: this.enabledLandActions },
        userContext
      )
      return actions
    } catch (err) {
      const { message: errorMessage, status: statusCode } = /** @type {Error & {status?: number}} */ (err)
      error(
        LogCodes.LAND_GRANTS.FETCH_ACTIONS_ERROR,
        { sbi: userContext.sbi, sheetId, parcelId, errorMessage, statusCode },
        request
      )
      return null
    }
  }

  /**
   * The selected parcels that have no action the user could go on to choose, so
   * that Continue can be rejected here rather than sending the user to the
   * select-actions page only to be told to come back.
   *
   * Uses the flat fetchActionsForParcel, matching SelectActionsPageController. A
   * journey pairing this map page with SelectGroupedActionsPageController would
   * need fetchGroupedActionsForParcel, which filters further by group definition
   * and caches under a different key prefix ('' vs 'flat:').
   *
   * Fails open per parcel: a parcel whose fetch failed is treated as eligible,
   * so an outage lets the user through to the select-actions page (which has its
   * own fetch-failure message) instead of being reported as "no actions".
   * @param {FormRequestPayload} request
   * @param {string[]} selectedParcelIds
   * @returns {Promise<string[]>}
   */
  async findParcelsWithNoActions(request, selectedParcelIds) {
    if (!this.requireAvailableActions || this.enabledLandActions.length === 0) {
      return []
    }

    // Dev-tools escape hatch: the local seed gives every parcel at least one
    // action, so this is the only way to see the error page locally.
    if (isNoActionsMockEnabled(request)) {
      return selectedParcelIds
    }

    let userContext
    try {
      userContext = getLandGrantsUserContext(request)
    } catch (err) {
      const { message: errorMessage, status: statusCode } = /** @type {Error & {status?: number}} */ (err)
      error(
        LogCodes.LAND_GRANTS.FETCH_ACTIONS_ERROR,
        { sbi: request.auth?.credentials?.sbi, sheetId: '', parcelId: '', errorMessage, statusCode },
        request
      )
      return []
    }

    const results = await Promise.all(
      [...new Set(selectedParcelIds)].map(async (selectedParcelId) => {
        const [sheetId = '', parcelId = ''] = parseLandParcel(selectedParcelId)
        const actions = await this.fetchActionsOrNull(request, userContext, { sheetId, parcelId })
        return { selectedParcelId, sheetId, parcelId, actions }
      })
    )

    // A null means the fetch failed — only a resolved list with nothing claimable is "no actions".
    const ineligible = results.filter((result) => result.actions != null && !result.actions.some(isActionAvailable))
    ineligible.forEach(({ sheetId, parcelId }) => {
      log(LogCodes.LAND_GRANTS.NO_ACTIONS_FOUND, { sheetId, parcelId }, request)
    })

    return ineligible.map((result) => result.selectedParcelId)
  }

  /**
   * @param {FormRequestPayload} request
   * @param {FormContext} context
   * @param {FormResponseToolkit} h
   */
  async handlePost(request, context, h) {
    const { state } = context
    const submittedIds = [...new Set(getParcelIdsFromPayload(request).filter(Boolean))]
    const selectedParcelIds = this.multiSelect ? submittedIds : submittedIds.slice(0, 1)

    if (selectedParcelIds.length === 0) {
      const errorText = this.multiSelect
        ? 'Select at least one land parcel before you continue.'
        : 'Select a land parcel before you continue.'
      return this.renderSelection(request, context, h, {
        errors: [{ text: errorText, href: PARCEL_ERROR_HREF }]
      })
    }

    const authorisationError = await this.checkMultiSelectAuthorisation(request, selectedParcelIds)
    if (authorisationError) {
      return this.renderSelection(request, context, h, authorisationError)
    }

    const parcelsWithNoActions = await this.findParcelsWithNoActions(request, selectedParcelIds)
    if (parcelsWithNoActions.length > 0) {
      // State is deliberately left untouched: a rejected change must not destroy a
      // previously completed selection and its actions.
      return this.renderSelection(request, context, h, {
        errors: parcelsWithNoActions.map((selectedParcelId) => ({
          html: noEligibleActionsError(selectedParcelId),
          href: PARCEL_ERROR_HREF
        })),
        selectedParcelIds
      })
    }

    const selectedParcelsDisplay = selectedParcelIds.join(', ')

    // In single-parcel-submission mode, selecting a parcel clears any previously selected parcel and its actions.
    const clearedParcels = this.singleParcelSubmission ? { landParcels: {} } : {}
    const selectionsByPage = /** @type {Record<string, unknown> | undefined} */ (state.multiSelectParcelIdsByPage)

    const newState = this.multiSelect
      ? {
          ...state,
          selectedParcelIds,
          selectedParcelsDisplay,
          multiSelectParcelIdsByPage: { ...selectionsByPage, [this.pageDef.path]: selectedParcelIds }
        }
      : {
          ...state,
          selectedParcelId: selectedParcelIds[0],
          selectedParcelIds,
          selectedParcelsDisplay,
          ...clearedParcels
        }

    await this.setState(request, /** @type {FormSubmissionState} */ (/** @type {unknown} */ (newState)))

    return this.proceed(request, h, this.getPostRedirect(request, context, selectedParcelIds))
  }

  /**
   * @param {FormRequestPayload} request
   * @param {string[]} selectedParcelIds
   */
  async checkMultiSelectAuthorisation(request, selectedParcelIds) {
    if (!this.multiSelect) {
      return null
    }
    const authorisedIds = await fetchAuthorisedParcelIds(request)
    const sbi = request.auth?.credentials?.sbi
    if (!authorisedIds) {
      log(
        LogCodes.LAND_GRANTS.PARCEL_AUTH_CHECK_FAILED,
        { sbi, method: request.method, path: request.path, requestedParcelIds: selectedParcelIds },
        request
      )
      return {
        errors: [{ text: 'Unable to check your selected land parcels. Try again later.', href: PARCEL_ERROR_HREF }],
        selectedParcelIds
      }
    }

    const authorisedIdSet = new Set(authorisedIds)
    const unauthorisedId = selectedParcelIds.find((id) => !authorisedIdSet.has(id))
    if (unauthorisedId === undefined) {
      return null
    }

    log(
      LogCodes.LAND_GRANTS.UNAUTHORISED_PARCEL,
      { sbi, selectedLandParcel: unauthorisedId, landParcelsForSbi: authorisedIds },
      request
    )
    return {
      errors: [{ text: 'Select land parcels available to your business.', href: PARCEL_ERROR_HREF }],
      selectedParcelIds: selectedParcelIds.filter((id) => authorisedIdSet.has(id))
    }
  }

  /**
   * Builds the next-page URL with the selected parcel and return-to-confirm origin.
   * @param {FormRequestPayload} request
   * @param {FormContext} context
   * @param {string[]} selectedParcelIds
   */
  getPostRedirect(request, context, selectedParcelIds) {
    const nextPath = this.getNextPath(context)
    let redirect =
      !this.multiSelect && selectedParcelIds[0] && nextPath
        ? `${nextPath}?parcelId=${encodeURIComponent(selectedParcelIds[0])}`
        : nextPath

    if (redirect && isFromConfirmLandAndActions(request)) {
      redirect = withConfirmLandAndActionsOrigin(redirect)
    }

    return redirect
  }
}

/**
 * @import { FormRequest, FormRequestPayload, FormContext, FormResponseToolkit, FormSubmissionState } from '@defra/forms-engine-plugin/types'
 * @import { FormModel } from '@defra/forms-engine-plugin/engine/models/index.js'
 * @import { PageQuestion as PageDef } from '@defra/forms-model'
 * @import { ActionOption } from '~/src/server/land-grants/types/land-grants.client.d.js'
 * @import { LandGrantsUserContext } from '~/src/server/land-grants/services/land-grants-user-context.js'
 */
