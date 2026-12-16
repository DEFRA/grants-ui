/**
 * @template {unknown[]} Args
 * @typedef {((...args: Args) => void) & {
 *   cancel: () => void,
 *   flush: () => void,
 *   pending: () => boolean
 * }} Debounced
 */

/**
 * Delay calls to `fn` until `waitMs` has passed without another call, then run it once with
 * the latest arguments. Keeps no shared state: each call returns an independent debouncer.
 * @template {unknown[]} Args
 * @param {(...args: Args) => void} fn
 * @param {number} waitMs
 * @returns {Debounced<Args>}
 */
export function debounce(fn, waitMs) {
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer
  /** @type {Args | undefined} */
  let lastArgs

  const cancel = () => {
    clearTimeout(timer)
    timer = undefined
    lastArgs = undefined
  }

  const flush = () => {
    if (timer === undefined) {
      return
    }
    const args = /** @type {Args} */ (lastArgs)
    cancel()
    fn(...args)
  }

  /** @param {Args} args */
  const debounced = (...args) => {
    clearTimeout(timer)
    lastArgs = args
    timer = setTimeout(flush, waitMs)
  }

  return Object.assign(debounced, { cancel, flush, pending: () => timer !== undefined })
}
