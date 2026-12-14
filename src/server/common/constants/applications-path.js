/** Where a grant lists the business's applications, below the grant slug. */
export const APPLICATIONS_PATH = '/applications'

/**
 * @param {string} slug
 * @returns {string}
 */
export function applicationsSelectorPath(slug) {
  return `/${slug}${APPLICATIONS_PATH}`
}

/**
 * Where the applications selector posts to start the phase a default-phase application's post-submission rules
 * call for.
 * @param {string} slug
 * @param {string} referenceNumber - The default-phase application's reference
 * @returns {string}
 */
export function startPhasePath(slug, referenceNumber) {
  return `${applicationsSelectorPath(slug)}/${encodeURIComponent(referenceNumber)}/phase`
}
