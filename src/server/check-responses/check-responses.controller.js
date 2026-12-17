import { GrantsSummaryPageController } from '~/src/server/common/controllers/summary-page.controller.js'
import { compareParcelReferences } from '~/src/shared/format-parcel.js'
import { findPageByPath, resolveAdditionalAnswerSections } from '~/src/server/common/helpers/additional-answers.js'
import { getTaskPageBackLink } from '~/src/server/task-list/task-list.helper.js'
import { buildConfirmLandAndActionsViewModel } from '~/src/server/land-grants/view-models/confirm-land-and-actions.view-model.js'
import { CONFIRM_LAND_AND_ACTIONS_PATH } from '~/src/server/land-grants/utils/confirm-land-and-actions-navigation.js'
import { refreshDerivedPages } from '~/src/server/common/helpers/state/refresh-derived-pages.js'
import CheckPreviousAnswersPageController from '~/src/server/check-previous-answers/check-previous-answers.controller.js'
import { applyRepeatAnswerCards, buildRepeatAnswerCards } from './repeat-answers.js'
import { shouldDisplayAnswer } from '../common/helpers/answer-components.js'

export default class CheckResponsesPageController extends GrantsSummaryPageController {
  /**
   * @param {FormModel} model
   * @param {PageSummary} pageDef
   */
  constructor(model, pageDef) {
    super(model, pageDef)
    this.model = model
    this.viewName = 'check-responses-page'

    // Resolve section
    if (pageDef.section) {
      this.section = model.getSection(pageDef.section)
    }

    const pageConfig =
      /** @type {{ additionalSections?: AdditionalSection[], showDetailsConfirmation?: boolean, derivedStatePages?: string[] } | undefined} */ (
        model?.def?.metadata?.pageConfig?.[pageDef.path]
      )
    this.additionalSections = pageConfig?.additionalSections
    this.showDetailsConfirmation = pageConfig?.showDetailsConfirmation === true
    this.derivedStatePages = pageConfig?.derivedStatePages ?? []
  }

  /**
   * Refreshes applicable derived pages in configured dependency order, visiting
   * pages that require review and refreshing other results before rendering.
   * Pages excluded from the journey are not in `relevantPages` and are skipped.
   * @param {AnyFormRequest} request
   * @param {FormContext} context
   * @param {FormResponseToolkit} h
   * @returns {Promise<ResponseObject | undefined>}
   */
  async #refreshDerivedPages(request, context, h) {
    if (context.isForceAccess) {
      return undefined
    }

    const pages = this.derivedStatePages.map(
      (path) =>
        /** @type {DerivedStatePage | undefined} */ (
          /** @type {unknown} */ (context.relevantPages.find((candidate) => candidate.path === path))
        )
    )
    return refreshDerivedPages(this, pages, request, context, h)
  }

  makeGetRouteHandler() {
    const handler = super.makeGetRouteHandler()
    return async (request, context, h) =>
      (await this.#refreshDerivedPages(request, context, h)) ?? handler(request, context, h)
  }

  /**
   * Replaces the engine's single land-parcels answer with the detailed parcel
   * and payment cards used by the confirm land and actions page. Older journeys
   * that store parcel references as an array retain their compact answer.
   * @param {{ details?: any[], checkAnswers?: any[] }} viewModel
   * @param {Record<string, any>} state
   * @returns {boolean} Whether the detailed land and actions summary was applied
   */
  #applyLandParcels(viewModel, state) {
    const { landParcels, payment } = state

    if (Array.isArray(landParcels) && landParcels.length) {
      this.#applyParcelReferences(viewModel, landParcels)
      return false
    }

    if (
      !landParcels ||
      Array.isArray(landParcels) ||
      typeof landParcels !== 'object' ||
      Object.keys(landParcels).length === 0
    ) {
      return false
    }

    if (!payment || !Array.isArray(viewModel.details) || !Array.isArray(viewModel.checkAnswers)) {
      return false
    }

    const landAndActionsSummary = this.#buildLandAndActionsSummary(state)

    return this.#applyLandAndActionsSummary(viewModel.details, viewModel.checkAnswers, landAndActionsSummary)
  }

  /**
   * Builds the detailed summary using saved agreement values when available.
   * @param {Record<string, any>} state
   * @returns {ReturnType<typeof buildConfirmLandAndActionsViewModel> & { changeHref: string }}
   */
  #buildLandAndActionsSummary(state) {
    const { landParcels, payment, agreementStartDate, agreementEndDate, agreementTotalPence } = state

    return {
      ...buildConfirmLandAndActionsViewModel(
        {
          ...payment,
          agreementStartDate: agreementStartDate ?? payment.agreementStartDate,
          agreementEndDate: agreementEndDate ?? payment.agreementEndDate,
          agreementTotalPence: agreementTotalPence ?? payment.agreementTotalPence
        },
        landParcels
      ),
      changeHref: this.getHref(CONFIRM_LAND_AND_ACTIONS_PATH)
    }
  }

  /**
   * Updates the compact answer used by journeys that store parcel references as an array.
   * @param {{ details?: any[], checkAnswers?: any[] }} viewModel
   * @param {any[]} landParcels
   */
  #applyParcelReferences(viewModel, landParcels) {
    const displayValue = [...landParcels].sort(compareParcelReferences).join(', ')
    viewModel.details?.forEach((detail, di) => {
      const ii = detail.items?.findIndex((/** @type {any} */ item) => item.name === 'landParcels') ?? -1
      if (ii !== -1 && viewModel.checkAnswers) {
        viewModel.checkAnswers[di].summaryList.rows[ii].value = { html: displayValue }
      }
    })
  }

  /**
   * Replaces matching parcel answers with the detailed summary, keeping detail items and rows aligned.
   * @param {any[]} details
   * @param {any[]} checkAnswers
   * @param {ReturnType<typeof buildConfirmLandAndActionsViewModel> & { changeHref: string }} landAndActionsSummary
   * @returns {boolean} Whether any parcel answer was replaced
   */
  #applyLandAndActionsSummary(details, checkAnswers, landAndActionsSummary) {
    const mapSelectPaths = new Set(
      (this.model?.def?.pages ?? [])
        .filter((/** @type {any} */ page) => page.controller === 'MapSelectPageController')
        .map((/** @type {any} */ page) => page.path)
    )
    let applied = false

    details.forEach((detail, di) => {
      const parcelIndex =
        detail.items?.findIndex(
          (/** @type {any} */ item) => item.name === 'landParcels' || mapSelectPaths.has(item.page?.path)
        ) ?? -1
      const checkAnswer = checkAnswers[di]

      if (parcelIndex === -1 || !checkAnswer) {
        return
      }

      detail.items = detail.items.filter((/** @type {any} */ _item, /** @type {number} */ i) => i !== parcelIndex)
      const rows = checkAnswer.summaryList?.rows ?? []
      checkAnswers[di] = {
        ...checkAnswer,
        summaryList: {
          ...checkAnswer.summaryList,
          rows: rows.filter((/** @type {any} */ _row, /** @type {number} */ i) => i !== parcelIndex)
        },
        landAndActionsSummary
      }
      applied = true
    })

    return applied
  }

  /**
   * Appends read-only summary sections configured on the page (via `config.additionalSections`),
   * populated with values already present on state that were not directly submitted by the user
   * on this journey (e.g. a payment total calculated on a previous page).
   * Entries without a title use `page` to append rows to the owning page's section.
   * @param {{ details?: any[], checkAnswers?: any[] }} viewModel
   * @param {AdditionalSection[] | undefined} additionalSections
   * @param {Record<string, any>} state
   * @param {FormContext['relevantPages']} relevantPages
   * @param {Set<string>} [excludedStateValues]
   */
  #appendAdditionalSections(viewModel, additionalSections, state, relevantPages, excludedStateValues = new Set()) {
    if (!viewModel.checkAnswers) {
      return
    }

    const { checkAnswers } = viewModel
    const sections = this.model.sections ?? []
    const summariesBySection = new Map(
      (viewModel.details ?? []).map((detail, index) => [
        detail.items?.[0]?.page?.section ?? sections.find((candidate) => detail.name && candidate.name === detail.name),
        checkAnswers[index]
      ])
    )

    const resolvedSections = resolveAdditionalAnswerSections(additionalSections, state, {
      relevantPages,
      excludedStateValues
    })
    resolvedSections.forEach((section) => {
      const rows = section.items.map((item) => ({
        key: { text: item.title },
        value: { text: item.value }
      }))

      if (!section.title && section.page) {
        this.#getOwningSectionSummary(checkAnswers, section.page, summariesBySection)?.summaryList.rows.push(...rows)
        return
      }

      checkAnswers.push({
        title: { text: section.title },
        summaryList: { rows }
      })
    })
  }

  /**
   * Finds the owning section, creating an empty summary in form-section order when needed.
   * Unknown pages or section references are ignored rather than placed in an unrelated section.
   * @param {any[]} checkAnswers
   * @param {string} pagePath - Page path with or without a leading slash
   * @param {Map<import('@defra/forms-model').Section | undefined, any>} summariesBySection
   * @returns {any}
   */
  #getOwningSectionSummary(checkAnswers, pagePath, summariesBySection) {
    const ownerPage = findPageByPath(this.model.def.pages, pagePath)
    if (!ownerPage) {
      return undefined
    }

    const ownerSection = ownerPage.section ? this.model.getSection(ownerPage.section) : undefined
    if (ownerPage.section && !ownerSection) {
      return undefined
    }

    const existing = summariesBySection.get(ownerSection)
    if (existing) {
      return existing
    }

    const sectionOrder = [...(this.model.sections ?? []), undefined]
    const followingSummary = sectionOrder
      .slice(sectionOrder.indexOf(ownerSection) + 1)
      .map((section) => summariesBySection.get(section))
      .find(Boolean)
    const insertionIndex = followingSummary
      ? checkAnswers.indexOf(followingSummary)
      : Math.max(
          -1,
          ...[...summariesBySection.values()].map((sectionSummary) => checkAnswers.indexOf(sectionSummary))
        ) + 1
    const summary = {
      title: ownerSection?.title ? { text: ownerSection.title } : undefined,
      summaryList: { rows: [] }
    }
    checkAnswers.splice(insertionIndex, 0, summary)
    summariesBySection.set(ownerSection, summary)
    return summary
  }

  /**
   * Hides check-details answers unless this summary page explicitly includes them.
   * @param {{ details?: any[], checkAnswers?: any[] }} viewModel
   */
  #excludeCheckDetailsEntries(viewModel) {
    if (this.showDetailsConfirmation) {
      return
    }

    this.#excludePages(
      viewModel,
      new Set(
        (this.model?.def?.pages ?? [])
          .filter((/** @type {any} */ page) => page.controller === 'CheckDetailsController')
          .map((/** @type {any} */ page) => page.path)
      )
    )
  }

  /**
   * Hides the answers reviewed on check previous answers pages that configure a
   * `checkAnswersSummary`, and builds those summaries to show in their place.
   * @param {{ details?: any[], checkAnswers?: any[] }} viewModel
   * @param {FormContext} context
   * @returns {{ summaries: any[], before: object | undefined }} `before` is the section the summaries go before
   */
  #excludePreviousAnswers(viewModel, context) {
    const pages = context.relevantPages.filter(
      (page) => page instanceof CheckPreviousAnswersPageController && page.checkAnswersSummary
    )
    const summarisedPaths = new Set(
      pages.flatMap((page) => [.../** @type {CheckPreviousAnswersPageController} */ (page).summarisedPaths])
    )
    return {
      summaries: pages.map((page) =>
        /** @type {CheckPreviousAnswersPageController} */ (page).getCheckAnswersSummary(
          context,
          this.getHref(this.path)
        )
      ),
      before: this.#excludePages(viewModel, summarisedPaths)
    }
  }

  /**
   * Inserts the previous answer summaries where the hidden answers were. Runs last, because
   * the other customisations rely on `details` and `checkAnswers` staying aligned.
   * @param {{ checkAnswers?: any[] }} viewModel
   * @param {{ summaries: any[], before: object | undefined }} previousAnswers
   */
  #insertPreviousAnswerSummaries(viewModel, { summaries, before }) {
    if (!summaries.length || !viewModel.checkAnswers) {
      return
    }
    const index = viewModel.checkAnswers.indexOf(before)
    viewModel.checkAnswers.splice(index === -1 ? viewModel.checkAnswers.length : index, 0, ...summaries)
  }

  /**
   * Removes the answers from the given pages, keeping the engine's detail items and rendered
   * rows aligned.
   * @param {{ details?: any[], checkAnswers?: any[] }} viewModel
   * @param {Set<string>} excludedPaths
   * @returns {object | undefined} The first remaining section at or after the first removed answer
   */
  #excludePages(viewModel, excludedPaths) {
    if (excludedPaths.size === 0 || !Array.isArray(viewModel.details)) {
      return undefined
    }

    /** @type {any[]} */
    const keptDetails = []
    /** @type {any[]} */
    const keptCheckAnswers = []
    let removedAny = false
    /** @type {object | undefined} */
    let firstSectionAfterRemoval

    viewModel.details.forEach((detail, di) => {
      const items = detail.items ?? []
      const keep = items.map((/** @type {any} */ item) => !excludedPaths.has(item.page?.path))
      const filteredItems = items.filter((/** @type {any} */ _item, /** @type {number} */ i) => keep[i])
      removedAny ||= filteredItems.length < items.length
      if (filteredItems.length === 0) {
        return
      }

      keptDetails.push({ ...detail, items: filteredItems })
      const checkAnswer = viewModel.checkAnswers?.[di]
      if (checkAnswer) {
        const keptCheckAnswer = {
          ...checkAnswer,
          summaryList: {
            ...checkAnswer.summaryList,
            rows: (checkAnswer.summaryList?.rows ?? []).filter(
              (/** @type {any} */ _row, /** @type {number} */ i) => keep[i]
            )
          }
        }
        keptCheckAnswers.push(keptCheckAnswer)
        if (removedAny) {
          firstSectionAfterRemoval ??= keptCheckAnswer
        }
      }
    })

    viewModel.details = keptDetails
    viewModel.checkAnswers = keptCheckAnswers
    return firstSectionAfterRemoval
  }

  /**
   * Capture row identities while engine details and rows are aligned. Preserve the
   * underlying details and fields used by other summary transformations and submission.
   * @param {{ details?: any[], checkAnswers?: any[] }} viewModel
   * @returns {Set<object>}
   */
  #getExcludedAnswerRows(viewModel) {
    const excludedRows = new Set()
    viewModel.details?.forEach((detail, sectionIndex) => {
      detail.items?.forEach((item, itemIndex) => {
        const fields = item.field ? [item.field] : item.page?.collection?.fields
        const row = viewModel.checkAnswers?.[sectionIndex]?.summaryList?.rows[itemIndex]
        if (row && fields?.length && fields.every((field) => !shouldDisplayAnswer(field))) {
          excludedRows.add(row)
        }
      })
    })
    return excludedRows
  }

  /**
   * Filter presentation after parcel replacement and additional answers have been
   * resolved, so hidden display fields can still drive those existing behaviours.
   * @param {{ checkAnswers?: any[] }} viewModel
   * @param {Set<object>} excludedRows
   */
  #excludeAnswerRows(viewModel, excludedRows) {
    if (!excludedRows.size || !viewModel.checkAnswers) {
      return
    }

    viewModel.checkAnswers = viewModel.checkAnswers.filter((section) => {
      const rows = section.summaryList?.rows ?? []
      if (!rows.some((row) => excludedRows.has(row))) {
        return true
      }

      const keepRow = (row) => !excludedRows.has(row)
      section.summaryList = { ...section.summaryList, rows: rows.filter(keepRow) }
      if (section.answerGroups) {
        section.answerGroups = section.answerGroups
          .map((group) => ({ ...group, rows: group.rows.filter(keepRow) }))
          .filter((group) => group.rows.length)
      }

      return (
        (section.answerGroups ?? [section.summaryList]).some((group) => group.rows.length) ||
        Boolean(section.landAndActionsSummary)
      )
    })
  }

  /**
   * Builds the view model for the page
   * @param {FormContextRequest} request
   * @param {FormContext} context
   * @returns {SummaryViewModel} The view model
   */
  getSummaryViewModel(request, context) {
    const viewModel = super.getSummaryViewModel(request, context)

    const { pageDef } = this

    const backLink = /** @type {BackLink | null} */ (getTaskPageBackLink(viewModel, pageDef))
    const sectionTitle = this.section?.hideTitle !== true ? this.section?.title : ''

    this.#excludeCheckDetailsEntries(viewModel)
    const previousAnswers = this.#excludePreviousAnswers(viewModel, context)
    const excludedAnswerRows = this.#getExcludedAnswerRows(viewModel)
    const repeatCards = buildRepeatAnswerCards(viewModel, context, this.getHref(this.path))
    const state = /** @type {Record<string, any>} */ (/** @type {unknown} */ (context?.state ?? {}))
    const hasLandAndActionsSummary = this.#applyLandParcels(viewModel, state)
    this.#appendAdditionalSections(
      viewModel,
      this.additionalSections,
      state,
      context.relevantPages,
      hasLandAndActionsSummary ? new Set(['totalPayment']) : undefined
    )
    applyRepeatAnswerCards(viewModel, repeatCards)
    this.#excludeAnswerRows(viewModel, excludedAnswerRows)
    this.#insertPreviousAnswerSummaries(viewModel, previousAnswers)

    // SummaryViewModel is a class with a private `summaryDetails` member and does not
    // permit extra properties (`sectionTitle`), so a structural spread cannot satisfy
    // the class type even though the runtime shape is a correct superset. Cast through
    // `unknown` to keep this purely type-only with no runtime change.
    return /** @type {SummaryViewModel} */ (
      /** @type {unknown} */ ({
        ...viewModel,
        sectionTitle,
        ...(backLink ? { backLink } : {})
      })
    )
  }

  makePostRouteHandler() {
    /**
     * Refresh stale derived answers before continuing from Check answers.
     * @param {AnyFormRequest} request
     * @param {FormContext} context
     * @param {FormResponseToolkit} h
     * @returns {Promise<ResponseObject>}
     */
    const fn = async (request, context, h) => {
      return (
        (await this.#refreshDerivedPages(request, context, h)) ?? this.proceed(request, h, this.getNextPath(context))
      )
    }
    return fn
  }
}

/**
 * @import { FormContext, FormContextRequest, AnyFormRequest, FormResponseToolkit, BackLink } from '@defra/forms-engine-plugin/types'
 * @import { ResponseObject } from '@hapi/hapi'
 * @import { FormModel, SummaryViewModel } from '@defra/forms-engine-plugin/engine/models/index.js'
 * @import { PageSummary } from '@defra/forms-model'
 * @import { AdditionalSection } from '~/src/server/common/helpers/additional-answers.js'
 * @import { DerivedStatePage } from '~/src/server/common/helpers/state/refresh-derived-pages.js'
 */
