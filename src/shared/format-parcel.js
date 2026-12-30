// A compound parcel id is a 6-character sheet id, a hyphen, then a 4-digit
// parcel id (e.g. "SD7946-0155").
export const COMPOUND_PARCEL_ID_PATTERN = /^[A-Za-z0-9]{6}-\d{4}$/

/**
 * @param {string} landParcel
 * @returns {boolean}
 */
export const isValidCompoundParcelId = (landParcel) => COMPOUND_PARCEL_ID_PATTERN.test(landParcel)

/**
 * Parse land parcel
 * @param {string | null | undefined} landParcel - The land parcel identifier
 * @returns {string[]} - Array containing [sheetId, parcelId]
 */
export const parseLandParcel = (landParcel) => {
  return (landParcel || '').split('-')
}

/**
 * Converts landParcel object into a string
 * @param {ParcelIdentifier} parcel
 * @returns {string}
 */
export const stringifyParcel = ({ parcelId, sheetId }) => `${sheetId}-${parcelId}`

/**
 * Formats a parcel reference for display, e.g. "SD7946 0155". This is the
 * single source of truth for how a parcel reference is shown to users; it
 * must not be used for URLs or state keys (use stringifyParcel for those).
 * Accepts either a parcel identifier object or a compound id string
 * (e.g. "SD7946-0155").
 * @param {ParcelIdentifier | string} parcel
 * @returns {string}
 */
export const formatParcelReference = (parcel) => {
  const [sheetId, parcelId] = typeof parcel === 'string' ? parseLandParcel(parcel) : [parcel.sheetId, parcel.parcelId]
  return [sheetId, parcelId].filter((part) => part != null && part !== '').join(' ')
}

/**
 * @typedef {{ sheetId: string, parcelId: string }} ParcelIdentifier
 */

/**
 * Normalises a parcel reference for matching: uppercase, without the space or
 * hyphen, so "sd7946 0155" and "SD7946-0155" compare equal.
 * @param {string | null | undefined} value
 * @returns {string}
 */
export const compactParcelReference = (value) => (value ?? '').replace(/[\s-]/g, '').toUpperCase()

// Shorter searches would match most of a holding, so they show every parcel.
export const PARCEL_SEARCH_MIN_LENGTH = 3

/**
 * The compact term a land parcel search matches on, or '' when the query is
 * too short to search.
 * @param {string | null | undefined} query
 * @returns {string}
 */
export const parcelSearchTerm = (query) => {
  const term = compactParcelReference(query)
  return term.length >= PARCEL_SEARCH_MIN_LENGTH ? term : ''
}

/**
 * Partial, case-insensitive match that ignores spaces and hyphens. An empty
 * term matches every parcel.
 * @param {string} parcelId
 * @param {string} term - from parcelSearchTerm
 * @returns {boolean}
 */
export const matchesParcelSearch = (parcelId, term) => compactParcelReference(parcelId).includes(term)

/**
 * Compares full parcel references by sheet ID, then parcel ID.
 * Accepts parcel objects and compound IDs without changing their stored format.
 * @param {ParcelIdentifier | string} left
 * @param {ParcelIdentifier | string} right
 * @returns {number}
 */
export const compareParcelReferences = (left, right) =>
  formatParcelReference(left).localeCompare(formatParcelReference(right), 'en', { numeric: true })
