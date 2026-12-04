export const PARCEL_VIEW_STORAGE_KEY = 'grants-ui-parcel-view'
export const PARCEL_SELECTION_STORAGE_KEY = 'grants-ui-parcel-view-selection'

/**
 * Carry an unsubmitted selection across the toggle's GET navigation only.
 * Consume it once, scope it to this journey URL and ignore unavailable parcels.
 * @param {HTMLElement} mapEl
 */
export function restoreParcelViewSelection(mapEl) {
  try {
    const saved = window.sessionStorage.getItem(PARCEL_SELECTION_STORAGE_KEY)
    window.sessionStorage.removeItem(PARCEL_SELECTION_STORAGE_KEY)
    if (!saved) {
      return
    }
    const { path, ids } = JSON.parse(saved)
    if (path !== window.location.pathname + window.location.search || !Array.isArray(ids)) {
      return
    }
    const inputs = [...document.querySelectorAll('#land-parcels input')].map(
      (input) => /** @type {HTMLInputElement} */ (input)
    )
    const selectedIds = inputs.filter((input) => ids.includes(input.value)).map((input) => input.value)
    inputs.forEach((input) => {
      input.checked = selectedIds.includes(input.value)
    })
    mapEl.dataset.selectedParcels = selectedIds.join(',')
  } catch {
    // Storage is optional; keep any selection rendered by the server.
  }
}

/** @param {HTMLInputElement[]} inputs @param {Element[]} panels @param {string[]} ids */
function syncParcelSelection(inputs, panels, ids) {
  inputs.forEach((input) => {
    input.checked = ids.includes(input.value)
    const describedBy = [`${input.id}-hint`]
    if (input.checked) {
      describedBy.push(`${input.id}-details`)
    }
    input.setAttribute('aria-describedby', describedBy.join(' '))
  })
  panels.forEach((panel) => {
    const element = /** @type {HTMLElement} */ (panel)
    element.hidden = !ids.includes(element.dataset.parcelDetails ?? '')
  })
}

/**
 * Enhance the server-rendered list without changing the form's field names.
 * Only the active view's inputs submit, so the selection cannot be duplicated.
 * @param {object} options
 * @param {(ids: string[]) => void} options.onListSelection
 * @param {() => void} options.onMapView
 * @param {() => string[]} options.getSelectedIds - The page's current selection, whichever view made it.
 */
export function initParcelViewToggle({ onListSelection, onMapView, getSelectedIds }) {
  const list = document.getElementById('land-parcels')
  const map = document.getElementById('parcel-map-view')
  const link = document.getElementById('parcel-view-toggle')
  if (!list || !map || !link) {
    return null
  }
  document.getElementById('parcel-selection-map-hint')?.removeAttribute('hidden')
  const inputs = [...list.querySelectorAll('input')].filter((input) => input.name === 'landParcels')
  const visibleIds = new Set(inputs.map((input) => input.value))
  const carriedInputs = document.getElementById('carried-parcel-inputs')
  const panels = [...list.querySelectorAll('[data-parcel-details]')]
  const path = window.location.pathname + window.location.search
  // A query-only link reloads this path without its fragment. Set the query
  // through the URL property so location data cannot supply a link protocol.
  link.setAttribute('href', '?')
  ;/** @type {HTMLAnchorElement} */ (link).search = window.location.search
  const errorLinks = [...document.querySelectorAll('.govuk-error-summary a[href="#land-parcels"]')]
  let view = 'map'
  try {
    view = window.localStorage.getItem(PARCEL_VIEW_STORAGE_KEY) === 'list' ? 'list' : 'map'
  } catch {
    // Browser storage can be unavailable. Switching still works for this visit.
  }

  if (list.hasAttribute('data-show-list')) {
    view = 'list'
  }

  /** @param {string[]} ids */
  const syncSelection = (ids) => {
    syncParcelSelection(inputs, panels, ids)
    carriedInputs?.replaceChildren(
      ...ids
        .filter((id) => !visibleIds.has(id))
        .map((id) => {
          const input = document.createElement('input')
          input.type = 'hidden'
          input.name = 'carriedLandParcels'
          input.value = id
          input.disabled = view === 'map'
          return input
        })
    )
  }

  const applyView = () => {
    const isMap = view === 'map'
    list.hidden = isMap
    map.hidden = !isMap
    document.body.classList.toggle('map-select-parcel--map', isMap)
    document.getElementById('parcel-map-details-view')?.toggleAttribute('hidden', !isMap)
    list.toggleAttribute('disabled', isMap)
    inputs.forEach((input) => {
      input.disabled = isMap
    })
    syncSelection(getSelectedIds())
    document.querySelectorAll('#selected-parcels-inputs input').forEach((input) => {
      ;/** @type {HTMLInputElement} */ (input).disabled = !isMap
    })
    link.textContent = isMap ? 'View parcels as a list' : 'View parcels on a map'
    errorLinks.forEach((errorLink) => errorLink.setAttribute('href', isMap ? '#parcel-map' : '#land-parcels'))
    if (isMap) {
      onMapView()
    }
  }

  if (carriedInputs) {
    list.addEventListener('keydown', (event) => {
      const input = event.target
      if (
        event.key === 'Enter' &&
        input instanceof HTMLInputElement &&
        input.name === 'landParcels' &&
        input.type === 'radio'
      ) {
        // Enter can otherwise submit the form using the first pagination button.
        event.preventDefault()
        input.click()
      }
    })
  }

  list.addEventListener('change', () => {
    const checkedIds = inputs.filter((input) => input.checked).map((input) => input.value)
    const carriedIds = getSelectedIds().filter((id) => !visibleIds.has(id))
    const ids = inputs[0]?.type === 'radio' && checkedIds.length ? checkedIds : [...carriedIds, ...checkedIds]
    syncSelection(ids)
    onListSelection(ids)
  })
  link.addEventListener('click', (event) => {
    view = view === 'map' ? 'list' : 'map'
    try {
      window.localStorage.setItem(PARCEL_VIEW_STORAGE_KEY, view)
      if (!carriedInputs) {
        window.sessionStorage.setItem(PARCEL_SELECTION_STORAGE_KEY, JSON.stringify({ path, ids: getSelectedIds() }))
        // Reload the unpaginated view with GET, including after a failed POST.
        return
      }
    } catch {
      // Keep switching available when browser storage is blocked.
    }
    // The paginated document holds selections from other pages.
    event.preventDefault()
    applyView()
  })

  applyView()
  document.getElementById('parcel-view-toggle-container')?.removeAttribute('hidden')

  return {
    errorLinks,
    syncSelection,
    isList: () => view === 'list',
    showList: () => {
      view = 'list'
      applyView()
    }
  }
}
