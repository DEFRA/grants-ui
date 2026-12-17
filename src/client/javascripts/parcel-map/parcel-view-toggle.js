import { initParcelListPagination } from './parcel-list-pagination.js'

export const PARCEL_VIEW_STORAGE_KEY = 'grants-ui-parcel-view'
export const PARCEL_SELECTION_STORAGE_KEY = 'grants-ui-parcel-view-selection'

function parcelPageSelectionKey() {
  const url = new URL(window.location.href)
  url.searchParams.delete('parcelPage')
  return `grants-ui-parcel-page-selection:${url.pathname}${url.search}`
}

/** @param {string[]} ids @param {HTMLInputElement} input */
function updateCheckboxSelection(ids, input) {
  const updatedIds = ids.filter((id) => id !== input.value)
  if (input.checked) {
    updatedIds.push(input.value)
  }
  return updatedIds
}

/** @param {boolean} isParcelPage */
function readStoredParcelSelection(isParcelPage) {
  const saved = window.sessionStorage.getItem(PARCEL_SELECTION_STORAGE_KEY)
  window.sessionStorage.removeItem(PARCEL_SELECTION_STORAGE_KEY)
  const navigationSelection = saved ? JSON.parse(saved) : null
  const selectionForUrl =
    navigationSelection?.path === window.location.pathname + window.location.search ? navigationSelection.ids : null
  return (
    selectionForUrl ??
    (isParcelPage ? JSON.parse(window.sessionStorage.getItem(parcelPageSelectionKey()) ?? 'null') : null)
  )
}

/**
 * Restore an unsubmitted selection after toggling views or reopening a page of the list.
 * Ignore parcel references that are no longer available.
 * @param {HTMLElement} mapEl
 */
export function restoreParcelViewSelection(mapEl) {
  try {
    const isParcelPage = new URLSearchParams(window.location.search).has('parcelPage')
    const ids = readStoredParcelSelection(isParcelPage)
    if (!Array.isArray(ids) || (isParcelPage && mapEl.dataset.selectedParcels)) {
      return
    }
    const inputs = [...document.querySelectorAll('#land-parcels input[name=landParcels]')].map(
      (input) => /** @type {HTMLInputElement} */ (input)
    )
    if (inputs.some((input) => input.checked !== input.defaultChecked)) {
      return
    }
    const selectedIds =
      mapEl.getAttribute('multi-select') === 'true'
        ? ids.filter((id) => typeof id === 'string')
        : inputs.filter((input) => ids.includes(input.value)).map((input) => input.value)
    inputs.forEach((input) => {
      input.defaultChecked = selectedIds.includes(input.value)
      input.checked = input.defaultChecked
    })
    mapEl.dataset.selectedParcels = selectedIds.join(',')
  } catch {
    // Storage is optional; keep any selection rendered by the server.
  }
}

/** @param {HTMLInputElement[]} inputs @param {Element[]} panels @param {string[]} ids */
function syncParcelSelection(inputs, panels, ids) {
  const detailedId = ids.length === 1 ? ids[0] : undefined
  inputs.forEach((input) => {
    input.checked = ids.includes(input.value)
    const describedBy = [`${input.id}-hint`]
    if (input.value === detailedId && document.getElementById(`${input.id}-details`)) {
      describedBy.push(`${input.id}-details`)
    }
    input.setAttribute('aria-describedby', describedBy.join(' '))
  })
  panels.forEach((panel) => {
    const element = /** @type {HTMLElement} */ (panel)
    element.hidden = !detailedId || element.dataset.parcelDetails !== detailedId
  })
}

/**
 * @param {HTMLElement} list
 * @returns {'map' | 'list'}
 */
function initialParcelView(list) {
  if (list.dataset.showList !== undefined) {
    return 'list'
  }
  try {
    return window.localStorage.getItem(PARCEL_VIEW_STORAGE_KEY) === 'list' ? 'list' : 'map'
  } catch {
    return 'map'
  }
}

/**
 * Save the view preference and indicate whether the toggle can reload with GET.
 * @param {'map' | 'list'} view
 * @param {boolean} paginated
 * @param {() => string[]} getSelectedIds
 */
function canReloadParcelView(view, paginated, getSelectedIds) {
  try {
    window.localStorage.setItem(PARCEL_VIEW_STORAGE_KEY, view)
    if (paginated) {
      return false
    }
    const path = window.location.pathname + window.location.search
    window.sessionStorage.setItem(PARCEL_SELECTION_STORAGE_KEY, JSON.stringify({ path, ids: getSelectedIds() }))
    return true
  } catch {
    return false
  }
}

/**
 * @param {HTMLElement} list
 * @param {HTMLElement} map
 * @param {HTMLInputElement[]} inputs
 * @param {boolean} isMap
 * @param {boolean} multiSelect
 */
function applyParcelViewVisibility(list, map, inputs, isMap, multiSelect) {
  list.hidden = isMap
  map.hidden = !isMap
  document.body.classList.toggle('map-select-parcel--map', isMap)
  document.getElementById('parcel-map-details-view')?.toggleAttribute('hidden', !isMap)
  list.toggleAttribute('disabled', isMap)
  inputs.forEach((input) => {
    input.disabled = isMap
    if (multiSelect) {
      input.removeAttribute('name')
    }
  })
  document.querySelectorAll('#selected-parcels-inputs input').forEach((input) => {
    ;/** @type {HTMLInputElement} */ (input).disabled = !isMap && !multiSelect
  })
}

/** @param {string[]} ids */
function saveParcelPageSelection(ids) {
  try {
    window.sessionStorage.setItem(parcelPageSelectionKey(), JSON.stringify(ids))
  } catch {
    // Selection still works between pages in this document.
  }
}

/** @param {HTMLElement} list */
function clearParcelPageSelectionOnSubmit(list) {
  list.closest('form')?.addEventListener('submit', () => {
    try {
      window.sessionStorage.removeItem(parcelPageSelectionKey())
    } catch {
      // Storage is optional.
    }
  })
}

/** @param {string[]} ids @param {HTMLElement} list @param {HTMLAnchorElement} toggle */
function updateParcelChangeUrl(ids, list, toggle) {
  const url = new URL(window.location.href)
  const [id] = ids
  if (!id || !url.searchParams.has('parcelId') || url.searchParams.get('parcelId') === id) {
    return
  }

  url.searchParams.set('parcelId', id)
  window.history.replaceState(window.history.state, '', url)
  toggle.search = url.search
  const pageLinks = /** @type {NodeListOf<HTMLAnchorElement>} */ (list.querySelectorAll('#parcel-pagination-links a'))
  for (const anchor of pageLinks) {
    const pageUrl = new URL(anchor.href)
    pageUrl.searchParams.set('parcelId', id)
    anchor.href = pageUrl.href
  }
  const form = list.closest('form')
  if (form) {
    const action = new URL(form.action)
    if (action.searchParams.has('parcelId')) {
      action.searchParams.set('parcelId', id)
      form.action = action.href
    }
  }
}

/** @param {HTMLAnchorElement} link */
function initialiseViewLink(link) {
  // A query-only link reloads this path without its fragment. Set the query
  // through the URL property so location data cannot supply a link protocol.
  link.setAttribute('href', '?')
  link.search = window.location.search
}

/** @param {HTMLInputElement[]} inputs @param {(ids: string[]) => void} onListSelection */
function restoreEarlyListSelection(inputs, onListSelection) {
  const selectionChanged = inputs.some((input) => input.checked !== input.defaultChecked)
  if (selectionChanged) {
    const checkedIds = inputs.filter((input) => input.checked).map((input) => input.value)
    onListSelection(checkedIds)
  }
  return selectionChanged
}

/**
 * @param {HTMLElement} list
 * @param {HTMLInputElement[]} inputs
 * @param {(() => string[]) | null} getMultiSelectedIds
 * @param {(ids: string[]) => void} onChange
 */
function bindListSelection(list, inputs, getMultiSelectedIds, onChange) {
  list.addEventListener('change', (event) => {
    const input = event.target
    const ids =
      getMultiSelectedIds && input instanceof HTMLInputElement
        ? updateCheckboxSelection(getMultiSelectedIds(), input)
        : inputs.filter((element) => element.checked).map((element) => element.value)
    onChange(ids)
  })
}

/**
 * Enhance the server-rendered list without changing the form's field names.
 * Only the active view's inputs submit, so the selection cannot be duplicated.
 * @param {object} options
 * @param {(ids: string[]) => void} options.onListSelection
 * @param {() => void} options.onMapView
 * @param {() => void} [options.onListView]
 * @param {() => string[]} options.getSelectedIds - The page's current selection, whichever view made it.
 * @param {boolean} [options.multiSelect]
 */
export function initParcelViewToggle({ onListSelection, onMapView, onListView, getSelectedIds, multiSelect = false }) {
  const list = document.getElementById('land-parcels')
  const map = document.getElementById('parcel-map-view')
  const link = document.getElementById('parcel-view-toggle')
  if (!list || !map || !link) {
    return null
  }
  document.getElementById('parcel-selection-map-hint')?.removeAttribute('hidden')
  const inputs = [...list.querySelectorAll('input')].filter((input) => input.name === 'landParcels')
  const panels = [...list.querySelectorAll('[data-parcel-details]')]
  initialiseViewLink(/** @type {HTMLAnchorElement} */ (link))
  const errorLinks = [...document.querySelectorAll('.govuk-error-summary a[href="#land-parcels"]')]
  const focusedInput = inputs.find((input) => input === document.activeElement)
  const selectionChanged = restoreEarlyListSelection(inputs, onListSelection)
  let view = selectionChanged || focusedInput ? 'list' : initialParcelView(list)
  const pagination = initParcelListPagination(list, focusedInput)
  if (pagination) {
    clearParcelPageSelectionOnSubmit(list)
  }

  /** @param {string[]} ids */
  const syncSelection = (ids) => {
    syncParcelSelection(inputs, panels, ids)
    pagination?.updateSelection()
  }

  const applyView = () => {
    const isMap = view === 'map'
    applyParcelViewVisibility(list, map, inputs, isMap, multiSelect)
    pagination?.setMap(isMap)
    syncSelection(getSelectedIds())
    link.textContent = isMap ? 'View parcels as a list' : 'View parcels on a map'
    errorLinks.forEach((errorLink) => errorLink.setAttribute('href', isMap ? '#parcel-map' : '#land-parcels'))
    if (isMap) {
      onMapView()
    } else {
      onListView?.()
    }
  }

  /** @param {string[]} ids */
  const saveSelection = (ids) => {
    updateParcelChangeUrl(ids, list, /** @type {HTMLAnchorElement} */ (link))
    if (pagination) {
      saveParcelPageSelection(ids)
    }
  }

  bindListSelection(list, inputs, multiSelect ? getSelectedIds : null, (ids) => {
    syncSelection(ids)
    onListSelection(ids)
    saveSelection(ids)
  })
  link.addEventListener('click', (event) => {
    view = view === 'map' ? 'list' : 'map'
    if (canReloadParcelView(view, Boolean(pagination), getSelectedIds)) {
      // Reload the unpaginated view with GET, including after a failed POST.
      return
    }
    event.preventDefault()
    applyView()
  })

  applyView()
  document.getElementById('parcel-view-toggle-container')?.removeAttribute('hidden')

  return {
    errorLinks,
    syncSelection: (ids) => {
      syncSelection(ids)
      saveSelection(ids)
    },
    isList: () => view === 'list',
    showList: () => {
      view = 'list'
      applyView()
    }
  }
}
