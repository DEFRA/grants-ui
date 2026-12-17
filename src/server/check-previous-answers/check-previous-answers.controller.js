import { QuestionPageController } from '@defra/forms-engine-plugin/controllers/QuestionPageController.js'
import { redirectPath } from '@defra/forms-engine-plugin/engine/helpers.js'
import { formatItemValue } from '~/src/server/common/helpers/additional-answers.js'
import { shouldDisplayAnswer } from '~/src/server/common/helpers/answer-components.js'
import { resolvePath } from '~/src/server/common/helpers/path-utils.js'
import { readStatePath } from '~/src/server/common/helpers/state/with-derived-state.js'
import { refreshDerivedPages } from '~/src/server/common/helpers/state/refresh-derived-pages.js'
import { statusCodes } from '~/src/server/common/constants/status-codes.js'
import { renderAnswerValue } from '~/src/server/check-responses/repeat-answers.js'
import { validatePreviousAnswersConfig } from './previous-answers-config.js'

const NOT_PROVIDED = 'Not provided'

/**
 * Shows a configured set of previously given answers, grouped under plain headings, before
 * the user continues the journey. Answers come from state, which is prepopulated elsewhere:
 * - `field` items are form answers with a change link to their page (or `changePage`);
 * - `repeater` items show one card per repeater item, each linking to that item's page;
 * - `stateValue` items are read-only values, or read-only cards when `fields` is set.
 *
 * Change links carry `returnUrl`, so the engine returns here after the edit. On each GET and
 * POST, stale pages in `derivedStatePages` are refreshed (an ApiInvocationController page with
 * `requiresAcknowledgement: false` calls its API only when its inputs changed), then the first
 * of those pages whose `conditionalRedirects` match the refreshed state sends the user there.
 *
 * Change and API pages are placed straight after this page so the engine's page walk can
 * reach them; Continue skips them, and hideOwnedPagesFromBackLinks keeps them out of the next
 * page's back link. Keeping the redirect rules on the API page, after the
 * change pages in the walk, means the change pages stay reachable while a rule matches.
 *
 * An optional `declaration` must be ticked to continue; ticking saves `true` to its `stateKey`,
 * and previousAnswersDeclarationRedirect sends later pages back here until it is set. It is
 * not a form field: a required field here would stop the engine's page walk at this page and
 * make the change pages after it unreachable.
 *
 * An optional `checkAnswersSummary` replaces this page's answers on the check answers page.
 */
export default class CheckPreviousAnswersPageController extends QuestionPageController {
  /**
   * @param {any} model
   * @param {any} pageDef
   */
  constructor(model, pageDef) {
    super(model, pageDef)
    this.viewName = 'check-previous-answers-page'
    const { previousAnswers, derivedStatePages, changePaths, declaration, checkAnswersSummary } =
      validatePreviousAnswersConfig(model, pageDef.path)
    this.previousAnswers = previousAnswers
    this.derivedStatePages = derivedStatePages
    this.changePaths = changePaths
    this.declaration = declaration
    this.checkAnswersSummary = checkAnswersSummary
    this.ownedPaths = new Set([...changePaths.values(), ...derivedStatePages])
    /** Pages whose answers the check answers page replaces with `checkAnswersSummary` */
    this.summarisedPaths = new Set(checkAnswersSummary ? [this.path, ...this.ownedPaths] : [])
  }

  /**
   * @param {FormContext['state']} state
   * @returns {boolean} Whether the user can move past this page
   */
  isDeclared(state) {
    return !this.declaration || state[this.declaration.stateKey] === true
  }

  /**
   * Pages the user may visit before ticking the declaration: the change and API pages, and the
   * pages the API pages' conditional redirects send the user to.
   * @param {string} path
   */
  isDeclarationExempt(path) {
    return (
      this.ownedPaths.has(path) ||
      this.derivedStatePages.some((derivedPath) =>
        /** @type {any} */ (this.model.pages.find((page) => page.path === derivedPath))?.conditionalRedirects?.some(
          (/** @type {{ redirectTo: string }} */ rule) => rule.redirectTo === path
        )
      )
    )
  }

  /**
   * The card that replaces this page's answers on a check answers page. Its change link
   * returns to that page after Continue here.
   * @param {FormContext} context
   * @param {string} returnHref - The check answers page
   * @returns {any} A check answers section, or undefined when no summary is configured
   */
  getCheckAnswersSummary(context, returnHref) {
    if (!this.checkAnswersSummary) {
      return undefined
    }
    const { title, items } = this.checkAnswersSummary
    const rows = items.map((item) =>
      this.#row(item.title, {
        text: 'text' in item ? item.text : this.#displayText(item, readStatePath(context.state, item.stateValue))
      })
    )
    const card = {
      title: { text: title },
      ...(!context.isForceAccess && { actions: { items: [this.#changeAction(this.path, undefined, returnHref)] } })
    }
    return { summaryList: { rows }, answerGroups: [{ card, rows }] }
  }

  makeGetRouteHandler() {
    const render = super.makeGetRouteHandler()
    return async (request, context, h) =>
      (await this.#refreshAndRedirect(request, context, h)) ?? render(request, context, h)
  }

  makePostRouteHandler() {
    return async (request, context, h) => {
      const response = await this.#refreshAndRedirect(request, context, h)
      if (response) {
        return response
      }
      if (this.declaration) {
        const { stateKey } = this.declaration
        if (![request.payload?.[stateKey]].flat().includes('true')) {
          return this.#renderDeclarationError(request, context, h)
        }
        context.state = await this.setState(request, { ...context.state, [stateKey]: true })
      }
      return this.proceed(request, h, this.#getContinuePath(context))
    }
  }

  /**
   * Re-renders the page with the declaration error. The error is kept out of the engine's
   * `errors` handling, which only keeps errors for form fields.
   * @param {AnyFormRequest} request
   * @param {FormContext} context
   * @param {FormResponseToolkit} h
   */
  #renderDeclarationError(request, context, h) {
    const translator = this.getTranslator(request)
    return h.view(this.viewName, {
      ...this.getViewModel(request, context, translator),
      declarationError: /** @type {import('./previous-answers-config.js').Declaration} */ (this.declaration)
        .errorMessage,
      t: translator.t
    })
  }

  /**
   * @param {AnyFormRequest} request
   * @param {FormContext} context
   * @param {any} [translator]
   */
  getViewModel(request, context, translator) {
    return {
      ...super.getViewModel(request, context, translator),
      previousAnswerSections: this.previousAnswers.map((section) => ({
        title: section.title,
        groups: this.#buildGroups(section.items, context)
      })),
      declaration: this.declaration
    }
  }

  /**
   * Refreshes stale API pages, then applies their conditional redirects to the refreshed state.
   * The configured API pages sit after this page in the walk, so they are not yet in
   * `relevantPages`; they are treated as applicable whenever this page is.
   * @param {AnyFormRequest} request
   * @param {FormContext} context
   * @param {FormResponseToolkit} h
   * @returns {Promise<ResponseObject | undefined>}
   */
  async #refreshAndRedirect(request, context, h) {
    if (context.isForceAccess) {
      return undefined
    }

    const derivedPages = this.derivedStatePages.map(
      (path) => /** @type {any} */ (this.model.pages.find((page) => page.path === path))
    )
    const derivedContext = { ...context, relevantPages: [...context.relevantPages, ...derivedPages] }
    const response = await refreshDerivedPages(this, derivedPages, request, derivedContext, h)
    context.state = derivedContext.state
    if (response) {
      return response
    }

    const redirectTo = derivedPages
      .map((page) => /** @type {any} */ (page)?.getConditionalRedirectPath?.(context.state))
      .find(Boolean)
    return redirectTo
      ? h
          .redirect(this.getHref(redirectTo))
          .code(request.method === 'post' ? statusCodes.seeOther : statusCodes.redirect)
      : undefined
  }

  /**
   * The next page in the journey, skipping the change and API pages owned by this page.
   * @param {FormContext} context
   * @returns {string | undefined}
   */
  #getContinuePath(context) {
    let path = this.getNextPath(context)
    while (path && this.ownedPaths.has(path)) {
      path = this.model.pages.find((/** @type {any} */ page) => page.path === path)?.getNextPath(context)
    }
    return path
  }

  /**
   * Builds summary lists for a section: consecutive rows share a list, and each list item
   * (repeater or read-only list) becomes its own card so its answers stay together.
   * @param {import('./previous-answers-config.js').PreviousAnswerItem[]} items
   * @param {FormContext} context
   */
  #buildGroups(items, context) {
    /** @type {any[]} */
    const groups = []
    /** @type {any[]} */
    let rows = []
    for (const item of items) {
      const { row, cards } = this.#buildItem(item, context)
      if (cards) {
        if (rows.length) {
          groups.push({ rows })
          rows = []
        }
        groups.push(...cards)
      } else {
        rows.push(row)
      }
    }
    if (rows.length) {
      groups.push({ rows })
    }
    return groups
  }

  /**
   * A single answer becomes a row; a non-empty list becomes one card per list item.
   * An empty list is a "Not provided" row, so the question is still visible and changeable.
   * @param {import('./previous-answers-config.js').PreviousAnswerItem} item
   * @param {FormContext} context
   * @returns {{ row?: any, cards?: any[] }}
   */
  #buildItem(item, context) {
    if ('field' in item) {
      const field = /** @type {any} */ (this.model.componentMap.get(item.field))
      const title = item.title ?? field.label
      const answer = { ...renderAnswerValue(field, context.state), classes: 'app-prose-scope' }
      return { row: this.#row(title, answer, this.changePaths.get(item), context) }
    }

    if ('repeater' in item) {
      return this.#buildRepeaterCards(item, context)
    }

    const value = readStatePath(context.state, item.stateValue)
    return item.fields
      ? this.#buildListCards(item.title, item.fields, value)
      : { row: this.#row(item.title, { text: this.#displayText(item, value) }) }
  }

  /**
   * One read-only card per list entry, with a row per configured field.
   * @param {string} title - Card title prefix, numbered per entry
   * @param {import('./previous-answers-config.js').ListField[]} fields
   * @param {unknown} list
   * @returns {{ row?: any, cards?: any[] }}
   */
  #buildListCards(title, fields, list) {
    if (!Array.isArray(list) || !list.length) {
      return { row: this.#row(title, { text: NOT_PROVIDED }) }
    }
    return {
      cards: list.map((entry, index) =>
        this.#card(
          `${title} ${index + 1}`,
          fields.map((field) =>
            this.#row(field.title, { text: this.#displayText(field, resolvePath(entry, field.key)) })
          )
        )
      )
    }
  }

  /**
   * One card per repeater item, titled with the repeater's item title and number, linking to
   * that item's page. The engine returns to the repeater's list page, then here on Continue.
   * @param {import('./previous-answers-config.js').RepeaterItem} item
   * @param {FormContext} context
   * @returns {{ row?: any, cards?: any[] }}
   */
  #buildRepeaterCards(item, context) {
    const page = /** @type {any} */ (this.model.pages.find((candidate) => candidate.path === item.repeater))
    const title = item.title ?? page.repeat.options.title
    const list = page.getListFromState(context.state)
    if (!list.length) {
      return { row: this.#row(title, { text: NOT_PROVIDED }, page.path, context) }
    }

    const fields = page.collection.fields.filter(shouldDisplayAnswer)
    return {
      cards: list.map((/** @type {any} */ itemState, /** @type {number} */ index) =>
        this.#card(
          `${title} ${index + 1}`,
          fields.map((/** @type {any} */ field) =>
            this.#row(field.label, { ...renderAnswerValue(field, itemState), classes: 'app-prose-scope' })
          ),
          context.isForceAccess ? undefined : `${page.path}/${itemState.itemId}`
        )
      )
    }
  }

  /**
   * @param {string} title
   * @param {object} value - Summary list value (`text` or escaped `html`)
   * @param {string} [changePath] - Page that edits the answer; omitted for read-only answers
   * @param {FormContext} [context]
   */
  #row(title, value, changePath, context) {
    return {
      key: { text: title },
      value,
      ...(changePath && !context?.isForceAccess && { actions: { items: [this.#changeAction(changePath, title)] } })
    }
  }

  /**
   * @param {{ format?: string, stateValue?: string, key?: string }} item
   * @param {unknown} value
   */
  #displayText(item, value) {
    if (value === undefined || value === null || value === '') {
      return NOT_PROVIDED
    }
    return String(
      formatItemValue({ title: '', stateValue: item.stateValue ?? item.key ?? '', format: item.format }, value)
    )
  }

  /**
   * A change link that returns to `returnHref` after the edit.
   * @param {string} path - Page path, optionally followed by a repeater item id
   * @param {string} [title] - Row title for screen readers; summary cards add their own title
   * @param {string} [returnHref] - Defaults to this page
   */
  #changeAction(path, title, returnHref = this.getHref(this.path)) {
    return {
      href: redirectPath(this.getHref(path), { returnUrl: returnHref }),
      text: 'Change',
      ...(title && { visuallyHiddenText: title.toLowerCase() }),
      classes: 'govuk-link--no-visited-state'
    }
  }

  /**
   * @param {string} title
   * @param {any[]} rows
   * @param {string} [changePath] - Page that edits this card's item; omitted for read-only cards
   */
  #card(title, rows, changePath) {
    return {
      card: {
        title: { text: title },
        ...(changePath && { actions: { items: [this.#changeAction(changePath)] } })
      },
      rows
    }
  }
}

/**
 * @import { AnyFormRequest, FormContext, FormResponseToolkit } from '@defra/forms-engine-plugin/types'
 * @import { ResponseObject } from '@hapi/hapi'
 */
