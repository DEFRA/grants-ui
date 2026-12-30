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
  /** @type {ReturnType<typeof setTimeout> | null} */
  let timer = null
  /** @type {Args | null} */
  let lastArgs = null

  const stop = () => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }

  const cancel = () => {
    stop()
    lastArgs = null
  }

  const flush = () => {
    if (timer === null) {
      return
    }
    const args = /** @type {Args} */ (lastArgs)
    cancel()
    fn(...args)
  }

  /** @param {Args} args */
  const debounced = (...args) => {
    stop()
    lastArgs = args
    timer = setTimeout(flush, waitMs)
  }

  return Object.assign(debounced, { cancel, flush, pending: () => timer !== null })
}
