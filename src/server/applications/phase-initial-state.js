/**
 * The phases whose state the mappings read, each once.
 *
 * @param {PhaseInitialisationMapping[]} mappings
 * @returns {string[]}
 */
export function listSourcePhases(mappings) {
  return [...new Set(mappings.map((mapping) => mapping.from.phase))]
}

/**
 * The initial form state of a new phase application: its reference number and the answers and additional answers
 * the phase's `phaseInitialisation` mappings copy from the source phases' states. A mapping whose source state or
 * value is missing is skipped; a later mapping overwrites an earlier one. Values are copied, never shared.
 *
 * @param {PhaseInitialisationMapping[]} mappings - Already validated by `validatePhaseConfig`
 * @param {Map<string, Record<string, any>>} sourceStates - Form state by source phase (`DEFAULT_PHASE` for the default phase)
 * @param {string} referenceNumber - The new phase application's reference number
 * @returns {Record<string, any>}
 */
export function buildPhaseInitialState(mappings, sourceStates, referenceNumber) {
  /** @type {Record<string, any>} */
  const answers = {}
  /** @type {Record<string, any>} */
  const additionalAnswers = {}

  for (const { from, to } of mappings) {
    const value = readMappedValue(from, sourceStates)
    if (value !== undefined) {
      const [target, path] = to.answer
        ? [answers, to.answer]
        : [additionalAnswers, /** @type {string} */ (to.additionalAnswer)]
      writePath(target, path, structuredClone(value))
    }
  }

  return {
    ...answers,
    $$__referenceNumber: referenceNumber,
    ...(Object.keys(additionalAnswers).length > 0 && { additionalAnswers })
  }
}

/**
 * The value a mapping copies: an answer, or an additional answer, of its source phase's state.
 *
 * @param {PhaseInitialisationMapping['from']} from
 * @param {Map<string, Record<string, any>>} sourceStates
 * @returns {unknown}
 */
function readMappedValue(from, sourceStates) {
  const source = sourceStates.get(from.phase)
  if (!source) {
    return undefined
  }
  return from.answer
    ? readPath(source, from.answer)
    : readPath(source.additionalAnswers, /** @type {string} */ (from.additionalAnswer))
}

/**
 * @param {unknown} root
 * @param {string} path - Dot path
 * @returns {unknown}
 */
function readPath(root, path) {
  return path
    .split('.')
    .reduce(
      (/** @type {any} */ value, segment) =>
        value !== null && typeof value === 'object' && Object.hasOwn(value, segment) ? value[segment] : undefined,
      root
    )
}

/**
 * Writes a value at a dot path, creating plain objects along it (replacing any non-object in the way).
 *
 * @param {Record<string, any>} root
 * @param {string} path - Dot path
 * @param {unknown} value
 */
function writePath(root, path, value) {
  const segments = path.split('.')
  const last = /** @type {string} */ (segments.pop())
  let target = root
  for (const segment of segments) {
    const next = target[segment]
    target[segment] = next !== null && typeof next === 'object' && !Array.isArray(next) ? next : {}
    target = target[segment]
  }
  target[last] = value
}

/**
 * @typedef {object} PhaseInitialisationMapping
 * @property {{ phase: string, answer?: string, additionalAnswer?: string }} from
 * @property {{ answer?: string, additionalAnswer?: string }} to
 */
