import CheckPreviousAnswersPageController from './check-previous-answers.controller.js'

/**
 * Sends the user back to a check previous answers page whose declaration is not ticked when
 * they request a page past it, so a direct link cannot skip the declaration.
 *
 * The engine's page walk stops at the current page, so a check previous answers page in
 * `relevantPages` comes before it. Its change and API pages, and the pages its API pages
 * redirect to, stay reachable.
 * @param {AnyFormRequest} request
 * @param {ResponseToolkit} h
 * @param {FormContext} context
 */
export function previousAnswersDeclarationRedirect(request, h, context) {
  if (context.isForceAccess) {
    return h.continue
  }

  const currentPath = `/${request.params?.path}`
  const undeclaredPage = context.relevantPages.find(
    (page) =>
      page instanceof CheckPreviousAnswersPageController &&
      page.path !== currentPath &&
      !page.isDeclared(context.state) &&
      !page.isDeclarationExempt(currentPath)
  )
  return undeclaredPage ? h.redirect(undeclaredPage.getHref(undeclaredPage.path)).takeover() : h.continue
}

/**
 * @import { ResponseToolkit } from '@hapi/hapi'
 * @import { AnyFormRequest, FormContext } from '@defra/forms-engine-plugin/engine/types.js'
 */
