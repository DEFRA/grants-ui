import nunjucks from 'nunjucks'
import Joi from 'joi'
import { SummaryPageController } from '@defra/forms-engine-plugin/controllers/SummaryPageController.js'
import { ComponentType } from '@defra/forms-model'
import { formatSummaryNumberAnswers } from '~/src/server/common/controllers/summary-page.controller.js'
import {
  getClaimConfirmationPath,
  getConfirmationPath,
  storeSlugInContext
} from '~/src/server/common/helpers/form-slug-helper.js'
import { getFormsCacheService } from '~/src/server/common/helpers/forms-cache/forms-cache.js'
import {
  submitClaim,
  submitGrantApplication
} from '~/src/server/common/services/grant-application/grant-application.service.js'
import {
  resolveGasConfigVersion,
  transformStateObjectToGasApplication
} from '~/src/server/common/helpers/grant-application-service/state-to-gas-payload-mapper.js'
import { statusCodes } from '~/src/server/common/constants/status-codes.js'
import { persistSubmissionToApi } from '~/src/server/common/helpers/state/persist-submission-helper.js'
import { ApplicationStatus } from '~/src/server/common/constants/application-status.js'
import { handleGasApiError } from '~/src/server/common/helpers/gas-error-messages.js'
import { log, LogCodes } from '../common/helpers/logging/log.js'
import { getTaskPageBackLink } from '~/src/server/task-list/task-list.helper.js'
import { getGrantCode } from '../common/helpers/grant-code.js'
import { transformWoodlandAnswers } from '~/src/server/woodland/mappers/state-to-gas-answers-mapper.js'
import { transformGrasslandsAnswers } from '~/src/server/schemes/grasslands/mappers/state-to-gas-answers-mapper.js'
import { transformPigsMightFlyAnswers } from '~/src/server/non-land-grants/pigs-might-fly/mappers/state-to-gas-pigs-mapper.js'
import { buildClaimPayload } from '~/src/server/claims/mappers/state-to-gas-claim-mapper.js'
import {
  applySfdDocumentReferences,
  getPagesWithUnconfirmedRemovals,
  getSfdSubmissionRetryMessage,
  releaseSfdDocuments
} from '~/src/server/common/services/sfd-documents/sfd-documents-submission.js'
import { logHandledError } from '~/src/server/common/helpers/logging/handled-error.js'
import { getClaims, getCurrentClaim, markClaimSubmitted } from '~/src/server/claims/services/claim-state.js'
import { SystemError } from '~/src/server/common/utils/errors/SystemError.js'
import { SfdDocumentsServiceError } from '~/src/server/common/utils/errors/SfdDocumentsServiceError.js'
import { getRequiredConsents } from '~/src/server/common/utils/consents.js'

const declarationContentEnv = new nunjucks.Environment(null, { autoescape: true })

/**
 * Selects which GAS payload the shared declaration controller builds. Set via
 * the page-level `config.declarationType`; defaults to `application`.
 */
export const DeclarationType = {
  APPLICATION: 'application',
  CLAIM: 'claim'
}

/** @type {Record<string, (submissionState: Record<string, unknown>, rawState: Record<string, unknown>) => object>} */
const answerTransformers = {
  grasslands: transformGrasslandsAnswers,
  woodland: transformWoodlandAnswers,
  'pigs-might-fly': transformPigsMightFlyAnswers
}

/**
 * Applied to every declaration page, configured or not. The heading comes from the page `title`.
 * @type {DeclarationContent}
 */
const BASE_DEFAULTS = {
  submitButtonText: 'Confirm and send'
}

/**
 * Applied only when a page declares no `config:` block, so a declaration page
 * without configured copy renders the default copy and consent options.
 * @type {DeclarationContent}
 */
export const UNCONFIGURED_DEFAULTS = {
  ...BASE_DEFAULTS,
  useDefaultCopy: true,
  showOptionalConsent: true,
  warningText: 'You can only submit your details once.',
  showDataProtection: true
}

/**
 * Per-declaration-type behaviour, keyed by {@link DeclarationType}. Centralises
 * the differences between an application submission and a claim submission so the
 * shared POST flow never has to branch on `declarationType`.
 *
 * Each strategy exposes:
 * - `buildSubmissionData(controller, request, context)` — builds the GAS payload
 * - `getClientReference(context)` — the GAS client reference for the submission
 * - `submit(grantCode, payload, request)` — the GAS submission call
 * - `getStatusPath(request, context)` — the post-submission redirect path
 * - `handleSuccessfulSubmission(controller, args)` — the success-side state update
 *
 * Mirrors the `paymentStrategies` registry idiom used by the payment controllers.
 * @type {Record<string, DeclarationStrategy>}
 */
const DECLARATION_STRATEGIES = {
  [DeclarationType.APPLICATION]: {
    buildSubmissionData: (controller, request, context) => controller.buildApplicationData(request, context),
    getClientReference: (context) => context.referenceNumber,
    submit: submitGrantApplication,
    getStatusPath: (request, context) => getConfirmationPath(request, context, 'DeclarationController'),
    handleSuccessfulSubmission: (controller, args) => controller.handleSuccessfulSubmission(args)
  },
  [DeclarationType.CLAIM]: {
    buildSubmissionData: (controller, request, context) => controller.buildClaimData(request, context),
    getClientReference: (context) => context.referenceNumber,
    submit: submitClaim,
    getStatusPath: (request, context) => getClaimConfirmationPath(request, context, 'DeclarationController'),
    handleSuccessfulSubmission: (controller, args) => controller.handleSuccessfulClaimSubmission(args)
  }
}

export default class DeclarationPageController extends SummaryPageController {
  /**
   * @param {FormModel} model
   * @param {PageSummary} pageDef
   */
  constructor(model, pageDef) {
    super(model, pageDef)
    this.model = model
    this.viewName = 'declaration-page.html'

    // Override view name
    if (pageDef.view) {
      this.viewName = pageDef.view
    }

    // Resolve section
    if (pageDef.section) {
      this.section = model.getSection(pageDef.section)
    }

    const hiddenSchema = Object.fromEntries(
      Object.entries(this.#hiddenFields ?? {}).map(([name, value]) => [name, Joi.valid(String(value)).required()])
    )

    // The summary collection replaces the question collection, including its
    // POST schema. Validate components without retaining transport fields.
    this.collection.formSchema = this.collection.formSchema
      .keys({ ...hiddenSchema, crumb: Joi.any().strip(), action: Joi.any().strip() })
      .prefs({ stripUnknown: true })
  }

  getFormParams() {
    // An engine action such as "send" skips component validation. A custom
    // Declaration POST always validates before submitting to GAS.
    return {}
  }

  /**
   * @param {FormContextRequest | undefined} request
   * @param {FormContext['state']} state
   */
  getFormDataFromState(request, state) {
    const payload = super.getFormDataFromState(request, state)
    if (request?.method === 'post') {
      for (const { name, type } of this.collection.fields) {
        if (type === ComponentType.DeclarationField) {
          // Match the form's unchecked input instead of reusing a saved confirmation.
          payload[name] = 'unchecked'
        }
      }
    }
    return payload
  }

  get #hiddenFields() {
    return /** @type {DeclarationContent['hiddenFields']} */ (this.getPageConfig()?.hiddenFields)
  }

  /**
   * Resolves this page's `config:` block, hoisted onto `metadata.pageConfig[path]`
   * by `hoistPageConfig`. Read lazily so it always reflects the definition
   * available when the request is handled.
   * @returns {Record<string, unknown> | undefined} The page config, if any
   */
  getPageConfig() {
    const metadata = /** @type {Record<string, unknown>} */ (this.model.def.metadata ?? {})
    return /** @type {Record<string, Record<string, unknown>> | undefined} */ (metadata.pageConfig)?.[this.pageDef.path]
  }

  /**
   * Whether this page submits an application (default) or a claim, resolved per
   * request from `config.declarationType`.
   * @returns {string} The declaration type for this page
   */
  get declarationType() {
    return /** @type {string} */ (this.getPageConfig()?.declarationType ?? DeclarationType.APPLICATION)
  }

  /**
   * The submission strategy for this page's declaration type, falling back to the
   * application strategy for any unrecognised type.
   * @returns {DeclarationStrategy} The resolved declaration strategy
   */
  get strategy() {
    return DECLARATION_STRATEGIES[this.declarationType] ?? DECLARATION_STRATEGIES[DeclarationType.APPLICATION]
  }

  /**
   * Resolves the page copy from the page's `config:` block, hoisted onto
   * `metadata.pageConfig[path]` by `hoistPageConfig`.
   * @returns {DeclarationContent} The resolved declaration content
   */
  buildDeclarationContent() {
    const config = this.getPageConfig()

    if (!config) {
      return { ...UNCONFIGURED_DEFAULTS }
    }

    return { ...BASE_DEFAULTS, ...config }
  }

  /**
   * Render configured HTML with the consent requirements for the selected actions.
   * @param {object[] | undefined} components
   * @param {string[]} pageConsents
   * @returns {object[]}
   */
  renderComponents(components, pageConsents) {
    return (components ?? []).map((component) => {
      if (component.type === 'Html' && typeof component.model?.content === 'string') {
        return {
          ...component,
          model: {
            ...component.model,
            content: declarationContentEnv.renderString(component.model.content, { pageConsents })
          }
        }
      }
      return component
    })
  }

  /**
   * Builds the view model for the declaration page
   * @param {FormContextRequest} request
   * @param {FormContext} context
   * @returns {SummaryViewModel} The view model
   */
  getSummaryViewModel(request, context) {
    const viewModel = super.getSummaryViewModel(request, context)
    if (this.viewName === 'submission.html') {
      formatSummaryNumberAnswers(viewModel, context)
    }

    const { pageDef } = this

    const backLink = getTaskPageBackLink(viewModel, pageDef)
    const sectionTitle = this.section?.hideTitle !== true ? this.section?.title : ''
    const pageConsents = getRequiredConsents(context.state ?? {})

    return /** @type {SummaryViewModel} */ (
      /** @type {unknown} */ ({
        ...viewModel,
        sectionTitle,
        pageConsents,
        components: this.renderComponents(viewModel.components, pageConsents),
        declarationContent: this.buildDeclarationContent(),
        supportEmail: this.model.def.metadata?.supportEmail,
        ...(backLink ? { backLink } : {})
      })
    )
  }

  /**
   * Gets the path to the status page (in this case /confirmation page) for the POST handler.
   * @param {AnyFormRequest} [request] - The request object containing the URL info
   * @param {FormContext} [context] - The context object which may contain form state
   * @returns {string} path to the status page
   */
  getStatusPath(request, context) {
    return this.strategy.getStatusPath(request, context)
  }

  /**
   * Override the GET handler to store the slug in context
   */
  makeGetRouteHandler() {
    // Get the parent's implementation
    const parentHandler = super.makeGetRouteHandler()

    // Return a wrapped version that stores the slug
    /**
     * @param {FormRequest} request
     * @param {FormContext} context
     * @param {FormResponseToolkit} h
     */
    return (request, context, h) => {
      // Store the slug in context if it's available in request.params
      storeSlugInContext(request, context, 'DeclarationController')

      return parentHandler(request, context, h)
    }
  }

  /**
   * Builds the GAS submission payload for this page by delegating to the resolved
   * declaration strategy (application or claim), based on `config.declarationType`.
   * @param {AnyFormRequest} request
   * @param {FormContext} context
   * @returns {Record<string, unknown>} The GAS submission payload
   */
  buildSubmissionData(request, context) {
    return this.strategy.buildSubmissionData(this, request, context)
  }

  /**
   * Builds the GAS application payload from the declaration form state.
   * @param {AnyFormRequest} request
   * @param {FormContext} context
   * @returns {Record<string, unknown>} The GAS application payload
   */
  buildApplicationData(request, context) {
    const { state, relevantState, referenceNumber, payload } = context

    // Include form fields from declaration page and convert to booleans as appropriate
    const { action, consentOptional, ...rest } = payload
    /** @param {unknown} value */
    const toBoolean = (value) => {
      if (value === 'true') {
        return true
      }
      if (value === 'false') {
        return false
      }
      return value
    }
    const declarationPayload = Object.fromEntries(Object.entries(rest).map(([key, value]) => [key, toBoolean(value)]))

    const identifiers = this.buildIdentifiers(request, context)

    const submissionState = applySfdDocumentReferences(
      {
        referenceNumber,
        ...relevantState,
        .../** @type {Record<string, unknown> | undefined} */ (state.additionalAnswers),
        ...declarationPayload
      },
      state
    )

    const grantCode = getGrantCode(request)
    const transformAnswers = answerTransformers[grantCode] ?? ((s) => s)
    const configVersion = resolveGasConfigVersion(request)

    return transformStateObjectToGasApplication(
      identifiers,
      submissionState,
      (/** @type {Record<string, unknown>} */ s) => transformAnswers(s, state),
      configVersion
    )
  }

  /**
   * Builds the shared GAS metadata identifiers (client reference and business
   * identifiers) used for both application and claim submissions.
   * @param {AnyFormRequest} request
   * @param {FormContext} context
   * @returns {{ clientRef: string, sbi: string, crn: string, frn: string, previousClientRef?: string }}
   */
  buildIdentifiers(request, context) {
    const { state } = context

    const frn =
      /** @type {Record<string, any> | undefined} */ (state.additionalAnswers)?.applicant?.['business']?.reference ??
      'undefined'

    // A claim submission is identified to GAS by its application reference number;
    // an application submission by the application reference number.
    // The resolved strategy owns that choice.
    const clientReference = this.strategy.getClientReference(context)

    /** @type {{ clientRef: string, sbi: string, crn: string, frn: string, previousClientRef?: string }} */
    const identifiers = {
      clientRef: clientReference.toLowerCase(),
      sbi: /** @type {string} */ (request.auth?.credentials?.sbi),
      crn: /** @type {string} */ (request.auth?.credentials?.crn),
      frn
    }

    if (state.previousReferenceNumber) {
      identifiers.previousClientRef = /** @type {string} */ (state.previousReferenceNumber).toLowerCase()
    }

    return identifiers
  }

  /**
   * Builds the GAS claim payload for the current (unsubmitted) claim. The claim
   * answers are limited to the claim-specific fields; the standard metadata
   * comes from the shared identifiers.
   * @param {AnyFormRequest} request
   * @param {FormContext} context
   * @returns {Record<string, unknown>} The GAS claim payload
   */
  buildClaimData(request, context) {
    const { state } = context

    const currentClaim = getCurrentClaim(state)

    if (
      currentClaim?.entitlementId == null ||
      currentClaim.totalClaimAmountPence == null ||
      currentClaim.totalEligibleArea == null
    ) {
      throw new SystemError({
        message: 'Cannot submit a claim with missing entitlement ID, claim amount or quantity',
        source: 'DeclarationController.buildClaimData',
        reason: 'incomplete_claim'
      })
    }

    // Claims carry the current identifiers only, never the previous client reference.
    const identifiers = { ...this.buildIdentifiers(request, context) }
    delete identifiers.previousClientRef
    const configVersion = resolveGasConfigVersion(request)

    return buildClaimPayload(
      {
        grantCode: getGrantCode(request),
        ...identifiers,
        clientClaimRef: currentClaim.claimNumber.toLowerCase(),
        configVersion
      },
      {
        entitlementId: currentClaim.entitlementId,
        totalClaimAmountPence: currentClaim.totalClaimAmountPence,
        quantity: currentClaim.totalEligibleArea
      }
    )
  }

  /**
   * @param {SubmissionArgs} options
   */
  async handleSuccessfulSubmission({ request, context, cacheService, applicationData, sbi, crn, grantCode }) {
    log(
      LogCodes.SUBMISSION.SUBMISSION_COMPLETED,
      {
        grantType: grantCode,
        referenceNumber: context.referenceNumber,
        numberOfFields: context.relevantState ? Object.keys(context.relevantState).length : 0,
        status: 'success'
      },
      request
    )

    const currentState = await cacheService.getState(request)

    await cacheService.setState(request, {
      ...currentState,
      applicationStatus: ApplicationStatus.SUBMITTED,
      submittedAt: applicationData.metadata?.submittedAt,
      submittedBy: /** @type {string | undefined} */ (crn)
    })

    log(
      LogCodes.SUBMISSION.APPLICATION_STATUS_UPDATED,
      { controller: 'DeclarationController', status: 'SUBMITTED' },
      request
    )

    await persistSubmissionToApi(
      {
        crn,
        sbi,
        grantCode,
        grantVersion: context.grantVersion,
        referenceNumber: context.referenceNumber,
        previousReferenceNumber: context.state.previousReferenceNumber,
        submittedAt: applicationData.metadata?.submittedAt
      },
      request
    )
  }

  /**
   * Handles a successful claim submission: flips the current (unsubmitted) claim
   * to SUBMITTED in state and advances the application-level status to
   * CLAIM_SUBMITTED. Unlike an application submission the application-level
   * `submittedAt`/`submittedBy` are left untouched.
   * @param {SubmissionArgs} options
   */
  async handleSuccessfulClaimSubmission({ request, context, cacheService, applicationData, grantCode }) {
    const submittedAt = applicationData.metadata?.submittedAt

    const currentState = await cacheService.getState(request)
    const currentClaim = getCurrentClaim(currentState)

    log(
      LogCodes.SUBMISSION.SUBMISSION_COMPLETED,
      {
        grantType: grantCode,
        referenceNumber: context.referenceNumber,
        numberOfFields: currentClaim ? Object.keys(currentClaim).length : 0,
        status: 'success'
      },
      request
    )

    const claims = currentClaim
      ? markClaimSubmitted(currentState, currentClaim.claimNumber, submittedAt)
      : getClaims(currentState)

    await cacheService.setState(request, {
      ...currentState,
      claims,
      applicationStatus: ApplicationStatus.CLAIM_SUBMITTED
    })

    log(
      LogCodes.SUBMISSION.APPLICATION_STATUS_UPDATED,
      { controller: 'DeclarationController', status: ApplicationStatus.CLAIM_SUBMITTED },
      request
    )
  }

  /**
   * @param {{ h: FormResponseToolkit, error: Error, request: AnyFormRequest, context: FormContext, sbi: unknown, crn: unknown }} options
   */
  handlePostError({ h, error, request, context, sbi, crn }) {
    if (error instanceof SfdDocumentsServiceError) {
      const text = getSfdSubmissionRetryMessage(error)
      if (!text) {
        // Logged once by the global catchAll handler
        throw error
      }
      logHandledError(error, request, { fallbackCode: LogCodes.SYSTEM.EXTERNAL_API_ERROR })
      return this.renderSubmissionErrors(request, context, h, [{ text }])
    }

    log(
      LogCodes.SUBMISSION.SUBMISSION_FAILURE,
      {
        errorMessage: error.message,
        referenceNumber: context.referenceNumber,
        sbi,
        crn,
        grantType: getGrantCode(request)
      },
      request
    )

    if (error.name === 'GrantApplicationServiceApiError') {
      return handleGasApiError(/** @type {ResponseToolkit} */ (h), context, error)
    }

    throw error
  }

  /**
   * Shows the declaration page again with errors the farmer can act on before resubmitting.
   * @param {AnyFormRequest} request
   * @param {FormContext} context
   * @param {FormResponseToolkit} h
   * @param {Array<{ text: string, href?: string }>} errors
   */
  renderSubmissionErrors(request, context, h, errors) {
    return h.view(this.viewName, { ...this.getSummaryViewModel(request, context), errors })
  }

  /**
   * @param {AnyFormRequest} request
   * @param {FormContext} context
   * @param {FormResponseToolkit} h
   */
  refuseUnconfirmedRemovals(request, context, h) {
    const pages = getPagesWithUnconfirmedRemovals(context.state)
    if (!pages.length) {
      return undefined
    }

    log(LogCodes.SYSTEM.SFD_DOCUMENTS_REMOVAL_UNCONFIRMED, { pages: pages.map(({ path }) => path).join(',') }, request)
    return this.renderSubmissionErrors(
      request,
      context,
      h,
      pages.map(({ path, description }) => ({
        href: this.getHref(path),
        text: `A file you removed from ${description} has not been deleted yet - remove it again before you submit`
      }))
    )
  }

  makePostRouteHandler() {
    /**
     * @param {FormRequestPayload} request
     * @param {FormContext} context
     * @param {FormResponseToolkit} h
     */
    return async (request, context, h) => {
      const { sbi, crn } = request.auth.credentials
      storeSlugInContext(request, context, 'DeclarationController')

      const errors = this.collection.getViewErrors(context.errors)

      if (errors?.length) {
        return h.view(this.viewName, { ...this.getSummaryViewModel(request, context), errors })
      }

      const hiddenFields = this.#hiddenFields
      if (hiddenFields && context.errors?.some(({ name }) => Object.hasOwn(hiddenFields, name))) {
        return this.proceed(request, h, this.path)
      }

      const unconfirmedRemovals = this.refuseUnconfirmedRemovals(request, context, h)
      if (unconfirmedRemovals) {
        return unconfirmedRemovals
      }

      const cacheService = getFormsCacheService(request.server)
      log(
        LogCodes.SUBMISSION.SUBMISSION_PROCESSING,
        { controller: 'DeclarationController', path: request.path },
        request
      )

      try {
        const grantCode = getGrantCode(request)

        const applicationData = this.buildSubmissionData(request, context)
        await releaseSfdDocuments(request, context.state)
        const result = await this.strategy.submit(grantCode, applicationData, request)

        if ([statusCodes.created, statusCodes.noContent].includes(result.status)) {
          const submissionArgs = { request, context, cacheService, applicationData, sbi, crn, grantCode }
          await this.strategy.handleSuccessfulSubmission(this, submissionArgs)
        }

        const redirectPath = this.getStatusPath(request, context)
        log(LogCodes.SUBMISSION.SUBMISSION_REDIRECT, { controller: 'DeclarationController', redirectPath }, request)
        return h.redirect(redirectPath)
      } catch (error) {
        return this.handlePostError({ h, error: /** @type {Error} */ (error), request, context, sbi, crn })
      }
    }
  }
}

/**
 * Configurable declaration page copy, supplied by the page's `config:` block.
 * @typedef {object} DeclarationContent
 * @property {boolean} [useDefaultCopy] - Render the built-in body copy (unconfigured pages only)
 * @property {string} [submitButtonText] - Submit button label for this page, independent of the
 * form-wide `metadata.options.submitButtonText`
 * @property {string} [warningText] - Warning banner text; omit to hide the banner
 * @property {boolean} [showOptionalConsent] - Show the optional contact-consent checkbox
 * @property {boolean} [showDataProtection] - Show the Defra data controller footer
 * @property {boolean} [showSupportDetails] - Show the RPA support details panel
 * @property {Record<string, string | boolean>} [hiddenFields] - Hidden inputs posted with the form
 */

/**
 * Per-declaration-type submission behaviour resolved from `config.declarationType`.
 * @typedef {object} DeclarationStrategy
 * @property {(controller: DeclarationPageController, request: AnyFormRequest, context: FormContext) => Record<string, unknown>} buildSubmissionData - Builds the GAS payload
 * @property {(context: FormContext) => string} getClientReference - The GAS client reference for the submission
 * @property {(grantCode: string, payload: Record<string, any>, request: AnyFormRequest) => Promise<{ status: number }>} submit - The GAS submission call
 * @property {(request?: AnyFormRequest, context?: FormContext) => string} getStatusPath - The post-submission redirect path
 * @property {(controller: DeclarationPageController, args: SubmissionArgs) => Promise<void>} handleSuccessfulSubmission - The success-side state update
 */

/**
 * The arguments passed to the success-side state handlers after a submission returns
 * a no-content response.
 * @typedef {object} SubmissionArgs
 * @property {AnyFormRequest} request
 * @property {FormContext & { grantVersion?: string | number }} context
 * @property {StatePersistenceService} cacheService
 * @property {Record<string, any>} applicationData
 * @property {unknown} sbi
 * @property {unknown} crn
 * @property {string} grantCode
 */

/**
 * @import { FormModel, SummaryViewModel } from '@defra/forms-engine-plugin/engine/models/index.js'
 * @import { AnyFormRequest, FormContext, FormContextRequest, FormRequest, FormRequestPayload, FormResponseToolkit } from '@defra/forms-engine-plugin/types'
 * @import { PageSummary } from '@defra/forms-model'
 * @import { ResponseToolkit } from '@hapi/hapi'
 * @import { StatePersistenceService } from '~/src/server/common/services/state-persistence/state-persistence.service.js'
 */
