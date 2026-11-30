import { QuestionPageController } from '@defra/forms-engine-plugin/controllers/QuestionPageController.js'
import { TerminalPageController } from '@defra/forms-engine-plugin/controllers/TerminalPageController.js'
import { buildGraphQLQuery, mapResponse, processSections } from '../common/services/details-page/index.js'
import {
  executeConfigDrivenQuery,
  getAccountBarNames
} from '../common/services/consolidated-view/consolidated-view.service.js'
import { cacheAccountBarNames, clearAccountBarNames } from '../common/services/consolidated-view/account-bar-names.js'
import { log, LogCodes } from '../common/helpers/logging/log.js'
import { logHandledError } from '../common/helpers/logging/handled-error.js'
import { mergeAdditionalAnswers } from '../common/helpers/state/additional-answers-helper.js'
import { ComponentType, ControllerType } from '@defra/forms-model'
import { config } from '~/src/config/config.js'
import { sfdUrlForOrganisation } from '../common/helpers/sfd-url.js'
import { withTaskContext } from '../task-list/task-list.helper.js'

const ERROR_TITLE = 'There is a problem'
const UPDATE_DETAILS_PATH = '/update-details'
const SFD_UPDATE_ACTION = 'updateDetailsOnSfd'
const sfdUpdateUrlCache = new WeakMap()

/**
 * @param {object} controller
 * @returns {string | undefined}
 */
const getConfiguredSfdUpdateUrl = (controller) => {
  if (!sfdUpdateUrlCache.has(controller)) {
    sfdUpdateUrlCache.set(controller, config.get('externalLinks.sfd.updateUrl')?.trim())
  }

  return sfdUpdateUrlCache.get(controller)
}

/**
 * Terminal page controller for the update-details page.
 * Builds the SFD redirect document when enabled and configured, or renders
 * the existing incorrect-details terminal content when SFD is unavailable.
 * Extends TerminalPageController so the forms-engine-plugin enforces
 * that users cannot navigate past this point in the journey.
 */
export class UpdateDetailsPageController extends TerminalPageController {
  getRelevantPath(request, context) {
    if (context.state.checkDetailsChangesPending === true) {
      return this.path
    }

    return super.getRelevantPath(request, context)
  }

  getSfdUpdateUrl(request) {
    if (!config.get('externalLinks.sfd.enabled')) {
      return null
    }

    const updateUrl = getConfiguredSfdUpdateUrl(this)
    const sfdUpdateUrl = sfdUrlForOrganisation(updateUrl, request)

    if (!sfdUpdateUrl) {
      log(LogCodes.SYSTEM.SFD_UPDATE_URL_MISSING_ON_REDIRECT, { updateUrl: updateUrl ?? '' }, request)
    }
    return sfdUpdateUrl
  }

  makeGetRouteHandler() {
    return async (request, _context, h) => {
      const { slug } = request.params
      const sfdUpdateUrl = this.getSfdUpdateUrl(request)

      if (sfdUpdateUrl) {
        await clearAccountBarNames(request)
        return h.redirect(sfdUpdateUrl)
      }

      const metadata = /** @type {Record<string, unknown>} */ (this.model.def.metadata ?? {})
      const sectionTitle = this.section?.hideTitle !== true ? this.section?.title : ''

      return h.view('incorrect-details', {
        pageTitle: 'Update your details',
        sectionTitle,
        serviceName: this.model.def.name,
        serviceUrl: `/${slug}`,
        backLink: { href: `/${slug}/check-details` },
        incorrectDetailsContent: metadata.incorrectDetailsContent ?? null,
        supportEmail: metadata.supportEmail ?? null
      })
    }
  }
}

/**
 * Controller for config-driven details pages.
 * Uses metadata.detailsPage configuration to dynamically build
 * GraphQL queries, map responses, and display sections.
 */
export default class CheckDetailsController extends withTaskContext(QuestionPageController) {
  viewName = 'check-details'
  confirmationFieldName
  isSfdEnabled

  /**
   * @param {FormModel} model
   * @param {PageQuestion} pageDef
   */
  constructor(model, pageDef) {
    const detailsPageMeta = /** @type {{ confirmationFieldName?: string } | undefined} */ (
      model.def.metadata?.detailsPage
    )
    const confirmationFieldName = detailsPageMeta?.confirmationFieldName ?? 'detailsConfirmed'
    const isSfdEnabled = config.get('externalLinks.sfd.enabled')
    const noButtonLabel = isSfdEnabled ? 'No, update my details on the Farm and Land Service' : 'No'

    // Inject `yesNo` list into the model before patching the page with RadiosField
    const yesNoList = {
      id: 'yesNo',
      name: 'yesNo',
      title: 'Yes or No',
      type: 'boolean',
      items: [
        { text: 'Yes', value: true },
        { text: noButtonLabel, value: false }
      ]
    }

    if (!model.lists.some((l) => l.name === 'yesNo')) {
      model.lists.push(/** @type {import('@defra/forms-model').List} */ (/** @type {unknown} */ (yesNoList)))
    }
    // Inject Html (placeholder) and RadiosField components into the page def BEFORE super() so they are
    // included in the collection's formSchema/stateSchema from the start.
    // Using RadiosField because YesNoField does not support custom error messages.
    // Placeholder ensures RadiosField is not treated as sole component by DXT, avoiding H1 legend.
    /** @type {import('@defra/forms-model').PageQuestion} */
    const patchedPageDef = {
      ...pageDef,
      components: [
        ...(pageDef.components ?? []),
        {
          type: ComponentType.Html,
          name: 'placeholder',
          title: 'Placeholder for business details',
          content: '',
          options: {}
        },
        {
          type: ComponentType.RadiosField,
          name: confirmationFieldName,
          title: 'Are these details correct?',
          shortDescription: 'Check your details',
          list: 'yesNo',
          options: {
            required: true,
            customValidationMessages: {
              'any.required': 'Select if these details are correct'
            }
          }
        }
      ]
    }
    super(model, patchedPageDef)
    this.model = model
    this.pageDef = patchedPageDef
    this.confirmationFieldName = confirmationFieldName
    this.isSfdEnabled = isSfdEnabled

    // Schedule ensureUpdateDetailsPage() to run after the FormModel constructor
    // finishes assigning model.pages and model.pageMap (both are set synchronously
    // after all createPage() calls return, so a microtask fires at the right time).
    // This ensures the update-details page is registered on every instance at startup,
    // avoiding the multi-instance issue where lazy registration on first request meant
    // other instances would 404 on /update-details.
    queueMicrotask(() => this.ensureUpdateDetailsPage())
  }

  /**
   * Inject the update-details terminal page into the model if not already present.
   * Called via queueMicrotask() from the constructor so it runs on every instance at
   * startup, once model.pages and model.pageMap have been assigned by FormModel.
   * Also called defensively from makeGetRouteHandler/makePostRouteHandler in case the
   * microtask has not yet fired (e.g. in tests or unusual execution environments).
   */
  ensureUpdateDetailsPage() {
    const { model, pageDef, confirmationFieldName } = this

    if (!model.pages?.length) {
      log(LogCodes.SYSTEM.PAGES_NOT_INITIALISED, { grantCode: model.def.metadata?.grantCode })
      return
    }

    if (!model.pages.some((p) => p.path === UPDATE_DETAILS_PATH)) {
      const conditionName = 'detailsNotConfirmed'

      // Register the condition in the model so the engine can evaluate it
      // when determining the next page path (V2 engine checks page.condition.fn)
      if (!model.conditions[conditionName]) {
        model.conditions[conditionName] =
          /** @type {import('@defra/forms-engine-plugin/types').ExecutableCondition} */ (
            /** @type {unknown} */ ({
              name: conditionName,
              fn: (/** @type {Partial<Record<string, unknown>>} */ evaluationState) =>
                evaluationState[confirmationFieldName] === false
            })
          )
      }

      const updateDetailsPageDef = {
        title: 'Update your details',
        path: UPDATE_DETAILS_PATH,
        section: pageDef.section,
        controller: ControllerType.Terminal,
        condition: conditionName,
        components: []
      }
      // @ts-ignore - TerminalPageController.d.ts omits the constructor declaration, but the
      // constructor is inherited from QuestionPageController(model, pageDef) at runtime.
      const updateDetailsController = new UpdateDetailsPageController(model, updateDetailsPageDef)

      // Manually set the condition on the controller instance, since PageController resolves
      // pageDef.condition from model.conditions in its constructor — but our condition is
      // registered after the constructor runs for other pages.
      // @ts-ignore - condition is declared on PageController but TerminalPageController.d.ts
      // references a different base class path, so TypeScript cannot see the inherited property.
      updateDetailsController.condition = model.conditions[conditionName]

      // Insert update-details immediately after check-details in model.pages so that
      // getNextPath finds it before any unconditional pages (e.g. status page).
      const checkDetailsIndex = model.pages.indexOf(this)
      const insertAt = checkDetailsIndex >= 0 ? checkDetailsIndex + 1 : model.pages.length
      model.def.pages.push(
        /** @type {import('@defra/forms-model').Page} */ (/** @type {unknown} */ (updateDetailsPageDef))
      )
      model.pages.splice(insertAt, 0, updateDetailsController)
      model.pageMap?.set(UPDATE_DETAILS_PATH, updateDetailsController)

      const grantCode = model.def.metadata?.grantCode

      log(LogCodes.SYSTEM.CHECK_DETAILS_TERMINAL_PAGE_INJECTED, { grantCode })
    }
  }

  makeGetRouteHandler() {
    return async (request, context, h) => {
      this.ensureUpdateDetailsPage()

      if (request.query?.[SFD_UPDATE_ACTION] === 'true' && this.isSfdEnabled) {
        const redirect = await this.redirectToSfdForDetailsUpdate(request, context.state, h)
        if (redirect) {
          return redirect
        }
      }

      const baseViewModel = super.getViewModel(request, context)
      const detailsPageConfig = this.model.def.metadata?.detailsPage

      if (!detailsPageConfig) {
        return this.handleConfigError(baseViewModel, h, request)
      }

      try {
        const { sections, mappedData } = await this.fetchAndProcessData(request, detailsPageConfig)
        if (context.state.checkDetailsChangesPending === true) {
          await getAccountBarNames(request, { refresh: true })
        }
        request.app.detailsPageData = mappedData
        return h.view(this.viewName, {
          ...baseViewModel,
          sections,
          sfdUpdateDetailsUrl: this.getSfdUpdateDetailsActionUrl(request)
        })
      } catch (error) {
        return this.handleError(/** @type {Error} */ (error), baseViewModel, h, request)
      }
    }
  }

  makePostRouteHandler() {
    return async (request, context, h) => {
      this.ensureUpdateDetailsPage()
      const confirmationValue = context.payload[this.confirmationFieldName]

      const { collection, viewName, model } = this
      const { state, evaluationState } = context
      const baseViewModel = super.getViewModel(request, context)
      const detailsPageConfig = this.model.def.metadata?.detailsPage

      if (!detailsPageConfig) {
        return this.handleConfigError(baseViewModel, h, request)
      }

      if (context.errors) {
        const viewModel =
          /** @type {import('@defra/forms-engine-plugin/types').FormPageViewModel & { sections?: unknown }} */ (
            this.getViewModel(request, context)
          )
        viewModel.errors = collection.getViewErrors(viewModel.errors)
        const { sections } = await this.fetchAndProcessData(request, detailsPageConfig)
        viewModel.sections = sections

        // Filter components based on their conditions using evaluated state
        viewModel.components = this.filterConditionalComponents(viewModel, model, evaluationState)

        return h.view(viewName, viewModel)
      }

      if (confirmationValue === false && this.isSfdEnabled) {
        // When SFD external redirect is enabled, do NOT persist the confirmation answer.
        // Saving detailsConfirmed: false would cause the engine to treat check-details as
        // "answered" when walking from start/summary, routing past it instead of back to it.
        // We DO set checkDetailsChangesPending: true so the forms-engine-plugin and the
        // status-helper both behave correctly and we show the check-details page.
        const redirect = await this.redirectToSfdForDetailsUpdate(request, state, h)
        if (redirect) {
          return redirect
        } else {
          // missing or malformed URL — log and fall through to the update-details page
          const updateUrl = getConfiguredSfdUpdateUrl(this)
          log(LogCodes.SYSTEM.SFD_UPDATE_URL_MISSING_ON_REDIRECT, { updateUrl: updateUrl ?? '' }, request)
          const stateWithoutConfirmation = { ...state }
          delete stateWithoutConfirmation[this.confirmationFieldName]
          await this.setState(request, { ...stateWithoutConfirmation, checkDetailsChangesPending: true })
          return this.proceed(request, h, this.getNextPath(context))
        }
      }

      // Clear checkDetailsChangesPending once user has selected Yes
      const stateWithoutPending = { ...state }
      delete stateWithoutPending.checkDetailsChangesPending
      context.state = stateWithoutPending
      const payloadWithoutPending = { ...context.payload }
      delete payloadWithoutPending.checkDetailsChangesPending
      context.payload = payloadWithoutPending

      // Save state
      await this.setState(request, stateWithoutPending)

      if (confirmationValue === false) {
        return this.proceed(request, h, this.getNextPath(context))
      }

      return this.handleDetailsConfirmed(request, context, detailsPageConfig, h)
    }
  }

  /**
   * Builds the internal, controller-scoped link used when CSS reveals the SFD action.
   * @param {AnyFormRequest} request
   * @returns {string | undefined}
   */
  getSfdUpdateDetailsActionUrl(request) {
    const updateUrl = getConfiguredSfdUpdateUrl(this)
    if (!this.isSfdEnabled || !updateUrl || !URL.canParse(updateUrl)) {
      return undefined
    }

    const url = new URL(request.url)
    url.searchParams.set(SFD_UPDATE_ACTION, 'true')
    return `${url.pathname}${url.search}`
  }

  /**
   * Persists the state required to return to check-details after SFD updates, then redirects to SFD.
   * @param {AnyFormRequest} request
   * @param {Partial<Record<string, unknown>>} state
   * @param {ResponseToolkit} h
   * @returns {Promise<ResponseObject | undefined>}
   */
  async redirectToSfdForDetailsUpdate(request, state, h) {
    const sfdUpdateUrl = sfdUrlForOrganisation(getConfiguredSfdUpdateUrl(this), request)
    if (!sfdUpdateUrl) {
      return undefined
    }

    const stateWithoutConfirmation = { ...state }
    delete stateWithoutConfirmation[this.confirmationFieldName]
    await this.setState(request, { ...stateWithoutConfirmation, checkDetailsChangesPending: true })
    await clearAccountBarNames(request)
    return h.redirect(sfdUpdateUrl)
  }

  /**
   * Handle POST when user confirms details are correct
   * @param {AnyFormRequest} request
   * @param {object} context
   * @param {object} detailsConfig
   * @param {ResponseToolkit} h
   * @returns {Promise<ResponseObject>}
   */
  async handleDetailsConfirmed(request, context, detailsConfig, h) {
    const baseViewModel = super.getViewModel(request, context)

    try {
      const { mappedData } = await this.fetchAndProcessData(request, detailsConfig)
      await this.setState(
        request,
        mergeAdditionalAnswers(context.state, {
          applicant: mappedData,
          detailsConfirmedAt: new Date().toISOString()
        })
      )
      return this.proceed(request, h, this.getNextPath(context))
    } catch (error) {
      logHandledError(error, request, {
        fallbackCode: LogCodes.SYSTEM.EXTERNAL_API_ERROR,
        fallbackDetails: { endpoint: 'ConsolidatedView' }
      })
      return h.view(this.viewName, {
        ...baseViewModel,
        error: {
          titleText: ERROR_TITLE,
          errorList: [{ text: 'Unable to save your details. Please try again later.', href: '' }]
        }
      })
    }
  }

  /**
   * Fetch data from consolidated view and process it according to config
   * @param {AnyFormRequest} request
   * @param {object} detailsConfig - detailsPage configuration from form metadata
   * @returns {Promise<{sections: Array, mappedData: object}>}
   */
  async fetchAndProcessData(request, detailsConfig) {
    const toleratedPaths = detailsConfig.toleratedFailurePaths ?? this.model.def.metadata?.toleratedFailurePaths
    const query = buildGraphQLQuery(detailsConfig.query, request)
    const response = await executeConfigDrivenQuery(request, query, { toleratedPaths })

    const entities = detailsConfig.query.entities ?? []
    // Only cache data requested for the signed-in customer and acting business.
    const usesCredential = (entity, identifier) =>
      entities.some(
        (entityConfig) =>
          entityConfig.name === entity &&
          entityConfig.variableName === identifier &&
          entityConfig.variableSource.replace(/^credentials\./, '') === identifier
      )
    await cacheAccountBarNames(
      request,
      {
        business: usesCredential('business', 'sbi') ? response.data?.business : undefined,
        customer: usesCredential('customer', 'crn') ? response.data?.customer : undefined
      },
      { errors: response.errors }
    )

    const mappedData = mapResponse(detailsConfig.responseMapping, response)
    const sections = processSections(detailsConfig.displaySections, mappedData, request)
    return { sections, mappedData }
  }

  /**
   * Handle errors during data fetching
   * @param {Error} error
   * @param {object} baseViewModel
   * @param {ResponseToolkit} h
   * @param {AnyFormRequest} request
   * @returns {ResponseObject}
   */
  handleError(error, baseViewModel, h, request) {
    logHandledError(error, request, {
      fallbackCode: LogCodes.SYSTEM.EXTERNAL_API_ERROR,
      fallbackDetails: { endpoint: 'ConsolidatedView' }
    })
    return h.view(this.viewName, {
      ...baseViewModel,
      error: {
        titleText: ERROR_TITLE,
        errorList: [{ text: 'Unable to retrieve your details. Please try again later.', href: '' }]
      }
    })
  }

  /**
   * Handle missing configuration error
   * @param {object} baseViewModel
   * @param {ResponseToolkit} h
   * @param {AnyFormRequest} request
   * @returns {ResponseObject}
   */
  handleConfigError(baseViewModel, h, request) {
    log(LogCodes.SYSTEM.CONFIG_MISSING, { missing: ['metadata.detailsPage'] }, request)
    return h.view(this.viewName, {
      ...baseViewModel,
      error: {
        titleText: ERROR_TITLE,
        errorList: [{ text: 'This page is not configured correctly. Please contact support.', href: '' }]
      }
    })
  }
}

/**
 * @import { FormModel } from '@defra/forms-engine-plugin/engine/models/index.js'
 * @import { PageQuestion } from '@defra/forms-model'
 * @import { AnyFormRequest } from '@defra/forms-engine-plugin/engine/types.js'
 * @import { ResponseObject, ResponseToolkit } from '@hapi/hapi'
 */
