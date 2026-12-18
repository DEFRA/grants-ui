/**
 * The engine's journey walk checks the saved selections on each page against
 * its conditional list items. Use the same check for task completion so saves
 * invalidated by an earlier edit cannot satisfy a prerequisite.
 */
export function getInvalidListAnswers(model, page, state, evaluationState) {
  const errors = []
  if (page) {
    model.pageStateIsInvalid?.({ state, evaluationState, errors }, page)
  }
  return errors
}

export function resetInvalidEvaluationValues(page, evaluationState, errors) {
  const defaults = page.collection.getContextValueFromState({})
  for (const { name } of errors) {
    evaluationState[name] = defaults[name]
  }
}
