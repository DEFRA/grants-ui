import CheckPreviousAnswersPageController from './check-previous-answers.controller.js'

/**
 * Removes the change and API pages owned by a check previous answers page from the paths the
 * engine builds back links from, so the next journey page links back to the check previous
 * answers page rather than to a page its Continue skipped. The owned pages keep the full paths
 * when they are the current page.
 *
 * Runs in the forms request pipeline: the engine has already resolved the relevant path from
 * `context.paths`, so afterwards only back links read it.
 * @param {AnyFormRequest} request
 * @param {FormContext} context
 */
export function hideOwnedPagesFromBackLinks(request, context) {
  const currentPath = `/${request.params?.path}`
  const hiddenPaths = new Set(
    context.relevantPages
      .filter((page) => page instanceof CheckPreviousAnswersPageController && !page.ownedPaths.has(currentPath))
      .flatMap((page) => [.../** @type {CheckPreviousAnswersPageController} */ (page).ownedPaths])
  )
  if (hiddenPaths.size) {
    context.paths = context.paths.filter((path) => !hiddenPaths.has(path))
  }
}

/**
 * @import { AnyFormRequest, FormContext } from '@defra/forms-engine-plugin/engine/types.js'
 */
