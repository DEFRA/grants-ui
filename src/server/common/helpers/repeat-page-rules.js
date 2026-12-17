import { RepeatPageController } from '@defra/forms-engine-plugin/controllers/RepeatPageController.js'
import { getPage, redirectPath } from '@defra/forms-engine-plugin/engine/helpers.js'
import { resolvePageConfig } from '~/src/config/nunjucks/page-config.js'
import { GrantsSummaryPageController } from '../controllers/summary-page.controller.js'
import { ApplicationStatus } from '../constants/application-status.js'
import { statusCodes } from '../constants/status-codes.js'

const EDITABLE_STATUSES = new Set([ApplicationStatus.CLEARED, ApplicationStatus.REOPENED])

const decoratedPages = new WeakSet()

/**
 * Applies the `uniqueBy` and `references` options from a repeat page's `config:` block.
 * Reports broken rules on the requested item, and sends requests for later pages back to
 * the first saved item that breaks one.
 * @param {AnyFormRequest} request
 * @param {ResponseToolkit} h
 * @param {FormContext} context
 * @returns {symbol | ResponseObject}
 */
export function enforceRepeatPageRules(request, h, context) {
  const { model } = request.app
  if (!model || context.isForceAccess) {
    return h.continue
  }

  const page = getPage(model, request)
  const itemHref = findEarlierInvalidItemHref(page, context)
  if (itemHref) {
    const returnUrl = `${request.url.pathname}${request.url.search}`
    return h
      .redirect(redirectPath(itemHref, { returnUrl }))
      .code(request.method === 'post' ? statusCodes.seeOther : statusCodes.redirect)
      .takeover()
  }

  if (hasRules(page)) {
    decoratePage(page)
    addItemErrors(page, request, context)
  }
  return h.continue
}

/**
 * Finds the first saved item that breaks one of its page's rules.
 * @param {PageControllerClass} page
 * @param {FormSubmissionState} state
 * @returns {RepeatItemState | undefined}
 */
export function findInvalidRepeatItem(page, state) {
  if (!hasRules(page)) {
    return undefined
  }
  const list = page.getListFromState(state)
  return list.find((item, index) => getBrokenRules(page, item, list.slice(0, index), state).length)
}

/**
 * @param {PageControllerClass} page
 * @returns {page is RepeatPageController}
 */
function hasRules(page) {
  const { uniqueBy, references } = getRules(page)
  return page instanceof RepeatPageController && Boolean(uniqueBy || references)
}

/**
 * @param {PageControllerClass} page
 * @returns {{ uniqueBy?: RepeatRule, references?: ReferencesRule }}
 */
function getRules(page) {
  return resolvePageConfig(/** @type {FormEnginePage} */ (/** @type {unknown} */ (page)))
}

/**
 * Submitted applications are excluded: their answers are read-only, so the status
 * redirect would send the applicant straight back.
 * @param {PageControllerClass} page
 * @param {FormContext} context
 * @returns {string | undefined}
 */
function findEarlierInvalidItemHref(page, context) {
  const { paths, relevantPages, state } = context
  const status = /** @type {string | undefined} */ (state.applicationStatus)
  if (status && !EDITABLE_STATUSES.has(status)) {
    return undefined
  }

  for (const earlierPage of relevantPages) {
    if (earlierPage === page || !paths.includes(earlierPage.path)) {
      return undefined
    }
    const item = findInvalidRepeatItem(earlierPage, state)
    if (item) {
      return earlierPage.getHref(`${earlierPage.path}/${item.itemId}`)
    }
  }
  return undefined
}

/**
 * @param {RepeatPageController} page
 * @param {AnyFormRequest} request
 * @param {FormContext} context
 */
function addItemErrors(page, request, context) {
  const { action } = page.getFormParams(request)
  const list = page.getListFromState(context.state)
  const item = page.getItemFromList(list, page.getItemId(request))
  // The engine only validates answers for this action, so save and exit keeps unfinished ones.
  if (!item || (action && action !== 'validate')) {
    return
  }

  const others = list.filter((other) => other !== item)
  const errors = getBrokenRules(page, item, others, context.state)
    .filter(({ fields }) => !context.errors?.some(({ name }) => fields.includes(name)))
    .map(({ fields: [name], message }) => ({ path: [name], href: `#${name}`, name, text: message }))
  if (errors.length) {
    context.errors = [...(context.errors ?? []), ...errors]
  }
}

/**
 * @param {PageControllerClass} page
 * @param {RepeatItemState} item
 * @param {RepeatItemState[]} others
 * @param {FormSubmissionState} state
 * @returns {RepeatRule[]} Each with the item's own field names
 */
function getBrokenRules(page, item, others, state) {
  const { uniqueBy, references } = getRules(page)
  const broken = []
  if (uniqueBy) {
    const sameFields = uniqueBy.fields.map((field) => [field, field])
    if (hasMatch(item, others, sameFields)) {
      broken.push(uniqueBy)
    }
  }
  if (references && !hasMatch(item, getReferencedItems(references, state), Object.entries(references.fields))) {
    broken.push({ fields: Object.keys(references.fields), message: references.message })
  }
  return broken
}

/**
 * @param {RepeatItemState} item
 * @param {RepeatItemState[]} candidates
 * @param {string[][]} fieldPairs - The item's field and the candidate's field
 */
function hasMatch(item, candidates, fieldPairs) {
  return (
    fieldPairs.every(([field]) => item[field] !== undefined && item[field] !== null) &&
    candidates.some((candidate) =>
      fieldPairs.every(([field, candidateField]) => candidate[candidateField] === item[field])
    )
  )
}

/**
 * @param {ReferencesRule} references
 * @param {FormSubmissionState} state
 * @returns {RepeatItemState[]}
 */
function getReferencedItems({ repeat }, state) {
  return /** @type {RepeatItemState[] | undefined} */ (state[repeat]) ?? []
}

/**
 * @param {any} page - The engine's types protect getBackLink
 */
function decoratePage(page) {
  if (decoratedPages.has(page)) {
    return
  }

  const { getViewModel, getBackLink } = page
  page.getViewModel = function (request, context, translator) {
    const viewModel = getViewModel.call(this, request, context, translator)
    if (!context.isForceAccess) {
      offerReferencedOptions(this, viewModel, context.state)
    }
    return viewModel
  }
  page.getBackLink = function (request, context, t) {
    const backLink = getBackLink.call(this, request, context, t)
    if (!request.query.returnUrl || context.isForceAccess) {
      return backLink
    }
    if (this.getItemId(request)) {
      return linkBackToList(this, backLink, request, context.state)
    }
    return leadsBackToReturnUrl(this, request, context) ? backLink : linkBackToPreviousPage(this, context, t)
  }
  decoratedPages.add(page)
}

/**
 * @param {RepeatPageController} page
 * @param {FormPageViewModel} viewModel
 * @param {FormSubmissionState} state
 */
function offerReferencedOptions(page, viewModel, state) {
  const { references } = getRules(page)
  if (!references) {
    return
  }

  const referencedItems = getReferencedItems(references, state)
  for (const { model } of viewModel.components) {
    const { name, items } = model
    const referencedField = name && references.fields[name]
    if (referencedField && items) {
      // Select fields start with an empty option.
      model.items = items.filter(
        ({ value }) => value === '' || referencedItems.some((referenced) => referenced[referencedField] === value)
      )
    }
  }
}

/**
 * Whether a repeat list's back link should use its returnUrl. An applicant sent to fix an
 * item has a later page as the returnUrl, which would send them forwards to the item again.
 * @param {RepeatPageController} page
 * @param {FormContextRequest} request
 * @param {FormContext} context
 * @returns {boolean}
 */
export function leadsBackToReturnUrl(page, request, context) {
  const { returnUrl } = request.query
  if (!returnUrl || !hasRules(page)) {
    return Boolean(returnUrl)
  }
  const [returnPath] = returnUrl.split('?')
  const returnPage = page.model.pages.find(({ path }) => page.getHref(path) === returnPath)
  return returnPage instanceof GrantsSummaryPageController && !findInvalidRepeatItem(page, context.state)
}

/**
 * @param {RepeatPageController} page
 * @param {BackLink | undefined} backLink
 * @param {FormContextRequest} request
 * @param {FormSubmissionState} state
 * @returns {BackLink | undefined}
 */
function linkBackToList(page, backLink, request, state) {
  const { returnUrl } = request.query
  const listHref = page.getHref(`${page.path}${page.getSummaryPath()}`)
  if (!backLink || !page.getListFromState(state).length || returnUrl?.startsWith(listHref)) {
    return backLink
  }
  return { ...backLink, href: redirectPath(listHref, { returnUrl }) }
}

/**
 * @param {RepeatPageController} page
 * @param {FormContext} context
 * @param {(key: string) => string} t
 * @returns {BackLink | undefined}
 */
function linkBackToPreviousPage(page, { paths }, t) {
  const previousPath = paths.at(-2)
  return previousPath ? { text: t('common.back'), href: page.getHref(previousPath) } : undefined
}

/**
 * @typedef {object} RepeatRule
 * @property {string[]} fields - Compared together. Errors show against the first field.
 * @property {string} message
 */

/**
 * @typedef {object} ReferencesRule
 * @property {string} repeat - Name of the list that items must match
 * @property {Record<string, string>} fields - This list's fields mapped to that list's fields
 * @property {string} message
 */

/**
 * @import { ResponseObject, ResponseToolkit } from '@hapi/hapi'
 * @import { AnyFormRequest, FormContext, FormContextRequest, FormPageViewModel, FormSubmissionState, RepeatItemState } from '@defra/forms-engine-plugin/engine/types.js'
 * @import { BackLink } from '@defra/forms-engine-plugin/engine/components/types.js'
 * @import { PageControllerClass } from '@defra/forms-engine-plugin/engine/pageControllers/helpers/pages.js'
 * @import { FormEnginePage } from '~/src/config/nunjucks/page-config.js'
 */
