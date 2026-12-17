import { QuestionPageController } from '@defra/forms-engine-plugin/controllers/QuestionPageController.js'
import { withDerivedState } from '~/src/server/common/helpers/state/with-derived-state.js'
import { withConditionalRedirects } from '~/src/server/common/helpers/with-conditional-redirects.js'
import {
  mappedStatePaths,
  validateApiInvocationConfig
} from '~/src/server/common/services/api-invocation/api-invocation-config.js'
import { callConfiguredApi } from '~/src/server/common/services/api-invocation/api-invocation.service.js'

/**
 * Generic result page that calls an API configured in the page's `config.apiInvocation`
 * block, saves the mapped response as derived answers and renders them.
 * Freshness compares `derivedState.calculationInputs`, which defaults to the state
 * paths mapped in `query` and `body`, so Check answers never calls the API itself.
 * Optional `config.conditionalRedirects` choose the next page from the saved response.
 * See docs/DERIVED-STATE-PAGES.md.
 */
export default class ApiInvocationController extends withConditionalRedirects(
  withDerivedState(QuestionPageController)
) {
  /**
   * Validates the apiInvocation config at form load, after the derived-state contract,
   * and defaults the freshness inputs to the state paths the request reads.
   * @param {any} model - The form model
   * @param {any} pageDef - The page definition
   */
  constructor(model, pageDef) {
    super(model, pageDef)
    const configured = model?.def?.metadata?.pageConfig?.[pageDef?.path]?.apiInvocation
    this.apiInvocation = validateApiInvocationConfig(configured, this.derivedState, pageDef?.path)
    if (!this.derivedState.calculationInputs) {
      this.derivedState = Object.freeze({
        ...this.derivedState,
        calculationInputs: Object.freeze(mappedStatePaths(this.apiInvocation))
      })
    }
  }

  /**
   * Saved with the input snapshot, so a changed API call (endpoint, mapping) recalculates
   * instead of keeping results from the old one.
   */
  get calculationConfig() {
    return this.apiInvocation
  }

  /**
   * Refreshes the derived answers when inputs have changed, then renders them.
   */
  makeGetRouteHandler() {
    return async (request, context, h) => {
      context.state = await this.refreshState(request, context)

      const baseViewModel = this.getViewModel(request, context)
      return h.view(this.viewName, baseViewModel)
    }
  }

  /**
   * Calls the configured API without changing persisted state.
   * @param {import('@defra/forms-engine-plugin/types').AnyFormRequest} _request
   * @param {any} state
   * @returns {Promise<Record<string, any>>}
   */
  async getCalculatedAnswers(_request, state) {
    return callConfiguredApi(this.apiInvocation, state)
  }
}
