import { toParcelData } from './parcel-features.js'
import { formatParcelReference } from '~/src/shared/format-parcel.js'
import { getAddedActionsForStateParcel } from '~/src/server/land-grants/view-state/land-parcel.view-state.js'

// Matches the map's AREA_DECIMAL_PLACES/TOTAL_AREA_DECIMAL_PLACES so both views agree.
const AREA_DECIMAL_PLACES = 4

/**
 * Basic parcel information for the list, with no action or consent calculation.
 * @param {import('./types.js').HydratedParcel[]} hydratedParcels
 * @param {object} state
 */
export function buildParcelList(hydratedParcels, state) {
  const parcels = toParcelData(hydratedParcels)
    .map((parcel) => ({
      ...parcel,
      reference: formatParcelReference(parcel.id),
      area: parcel.areaHa == null ? 'Not available' : `${parcel.areaHa.toFixed(AREA_DECIMAL_PLACES)} ha`,
      added: getAddedActionsForStateParcel(state, parcel.id).length > 0
    }))
    .sort((a, b) => a.reference.localeCompare(b.reference, 'en', { numeric: true }))
  const totalArea = parcels.reduce((sum, parcel) => sum + (parcel.areaHa ?? 0), 0).toFixed(AREA_DECIMAL_PLACES)
  return { parcels, totalArea }
}

/** @param {unknown} value @param {number} pageCount */
function parcelPageNumber(value, pageCount) {
  const page = Number(value)
  return Number.isSafeInteger(page) && page >= 1 && page <= pageCount ? page : 1
}

/** @param {number} current @param {number} last */
function parcelPageItems(current, last) {
  const pages = [...new Set([1, current - 1, current, current + 1, last])]
    .filter((page) => page >= 1 && page <= last)
    .sort((a, b) => a - b)
  return pages.flatMap((page, index) => (page - pages[index - 1] > 1 ? [null, page] : [page]))
}

/**
 * @param {ReturnType<typeof buildParcelList>['parcels']} parcels
 * @param {number} pageSize
 * @param {unknown} requestedPage
 * @param {string[]} [selectedIds]
 */
export function paginateParcelList(parcels, pageSize, requestedPage, selectedIds) {
  const total = parcels.length
  const pageCount = Math.ceil(total / pageSize)
  const page = parcelPageNumber(requestedPage, pageCount)
  const offset = (page - 1) * pageSize
  const pageParcels = parcels.slice(offset, offset + pageSize)
  const view = {
    parcels: pageParcels,
    parcelRange: { first: total ? offset + 1 : 0, last: offset + pageParcels.length, total }
  }
  if (pageCount <= 1) {
    return selectedIds ? { ...view, selectedParcelIds: selectedIds } : view
  }

  const parcelIds = new Set(parcels.map(({ id }) => id))
  const visibleIds = new Set(pageParcels.map(({ id }) => id))
  const selectedParcelIds = (selectedIds ?? []).filter((id) => parcelIds.has(id))
  const carriedParcelIds = selectedParcelIds.filter((id) => !visibleIds.has(id))
  return {
    ...view,
    selectedParcelIds,
    carriedParcelIds,
    carriedParcelReferences: carriedParcelIds.map(formatParcelReference).join(', '),
    parcelPagination: { page, pageCount, items: parcelPageItems(page, pageCount) }
  }
}
