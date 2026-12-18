import { getTaskListConfig, hasTaskListRules } from './task-list-config.js'

/**
 * Check answers and submission also use auxiliary state such as calculated
 * answers. Project it for those consumers without changing saved answers.
 */
export function getTaskRelevantState(model, context) {
  const { state } = context
  if (!state || !hasTaskListRules(getTaskListConfig(model?.def)) || !context.relevantPages) {
    return state
  }

  const relevantPaths = new Set(context.relevantPages.map(({ path }) => path))
  const hidden = model.pages.filter((page) => page.pageDef.section && page.condition && !relevantPaths.has(page.path))
  if (!hidden.length) {
    return state
  }

  const relevantKeys = new Set(context.relevantPages.flatMap((page) => page.keys ?? []))
  const relevantDerivedKeys = new Set(context.relevantPages.flatMap((page) => page.derivedState?.stateKeys ?? []))
  const hiddenKeys = new Set(hidden.flatMap((page) => page.keys ?? []))
  const hiddenDerivedKeys = new Set(hidden.flatMap((page) => page.derivedState?.stateKeys ?? []))
  const projected = Object.fromEntries(
    Object.entries(state).filter(([key]) => !hiddenKeys.has(key) || relevantKeys.has(key))
  )
  if (state.additionalAnswers && hiddenDerivedKeys.size) {
    projected.additionalAnswers = Object.fromEntries(
      Object.entries(state.additionalAnswers).filter(
        ([key]) => !hiddenDerivedKeys.has(key) || relevantDerivedKeys.has(key)
      )
    )
  }
  return projected
}
