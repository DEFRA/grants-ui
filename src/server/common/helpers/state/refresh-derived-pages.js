import { statusCodes } from '~/src/server/common/constants/status-codes.js'

/**
 * Refreshes derived-state pages in the given (dependency) order before a summary-style page
 * renders or continues. A stale page that does not require acknowledgement is refreshed in
 * place, which may call its API; a stale page that does is visited instead, with `returnUrl`
 * set so its Continue action returns to the caller.
 * Include returnUrl in the destination: the engine strips it from GET redirects
 * made through getRelevantPath, losing the return to the calling page.
 * @param {{ path: string, getHref: (path: string) => string }} caller - The summary-style page
 * @param {(DerivedStatePage | undefined)[]} pages - Pages without derived state are ignored
 * @param {AnyFormRequest} request
 * @param {FormContext} context - `state` is replaced with the refreshed state
 * @param {FormResponseToolkit} h
 * @returns {Promise<ResponseObject | undefined>} A redirect, or undefined when every page is fresh
 */
export async function refreshDerivedPages(caller, pages, request, context, h) {
  for (const page of pages) {
    if (typeof page?.isStateStale === 'function' && (await page.isStateStale(request, context))) {
      if (page.derivedState?.requiresAcknowledgement === false) {
        context.state = await page.refreshState(request, context)
      } else {
        const query = new URLSearchParams({ returnUrl: caller.getHref(caller.path) })
        return h
          .redirect(`${caller.getHref(page.path)}?${query}`)
          .code(request.method === 'post' ? statusCodes.seeOther : statusCodes.redirect)
      }
    }
  }
  return undefined
}

/**
 * @typedef {object} DerivedStatePage
 * @property {string} path
 * @property {{ requiresAcknowledgement: boolean }} [derivedState]
 * @property {(request: AnyFormRequest, context: FormContext) => boolean | Promise<boolean>} [isStateStale]
 * @property {(request: AnyFormRequest, context: FormContext) => Promise<FormContext['state']>} refreshState
 */

/**
 * @import { FormContext, AnyFormRequest, FormResponseToolkit } from '@defra/forms-engine-plugin/types'
 * @import { ResponseObject } from '@hapi/hapi'
 */
