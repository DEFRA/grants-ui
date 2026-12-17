import { formatParcelReference } from '~/src/shared/format-parcel.js'
import { PARCEL_ROW_SELECTOR, SEARCH_EXCLUDED_ATTRIBUTE } from './config.js'
import { initParcelListPagination, matchingParcelRows, renderParcelRange } from './parcel-list-pagination.js'

export const PARCEL_VIEW_STORAGE_KEY = 'grants-ui-parcel-view'
export const PARCEL_SELECTION_STORAGE_KEY = 'grants-ui-parcel-view-selection'

function parcelPageSelectionKey() {
  const url = new URL(window.location.href)
  url.searchParams.delete('parcelPage')
  return `grants-ui-parcel-page-selection:${url.pathname}${url.search}`
}

/**
 * Restore an unsubmitted selection after toggling views or reopening a page of the list.
 * Ignore parcel references that are no longer available.
 * @param {HTMLElement} mapEl
 */
export function restoreParcelViewSelection(mapEl) {
  try {
    const saved = window.sessionStorage.getItem(PARCEL_SELECTION_STORAGE_KEY)
    window.sessionStorage.removeItem(PARCEL_SELECTION_STORAGE_KEY)
    const navigationSelection = saved ? JSON.parse(saved) : null
    const selectionForUrl =
      navigationSelection?.path === window.location.pathname + window.location.search ? navigationSelection.ids : null
    const isParcelPage = new URLSearchParams(window.location.search).has('parcelPage')
    const ids =
      selectionForUrl ??
      (isParcelPage ? JSON.parse(window.sessionStorage.getItem(parcelPageSelectionKey()) ?? 'null') : null)
    if (!Array.isArray(ids) || (isParcelPage && mapEl.dataset.selectedParcels)) {
      return
    }
    const inputs = [...document.querySelectorAll('#land-parcels input')].map(
      (input) => /** @type {HTMLInputElement} */ (input)
    )
    if (inputs.some((input) => input.checked !== input.defaultChecked)) {
      return
    }
    const selectedIds = inputs.filter((input) => ids.includes(input.value)).map((input) => input.value)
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
 */
function applyParcelViewVisibility(list, map, inputs, isMap) {
  list.hidden = isMap
  map.hidden = !isMap
  document.body.classList.toggle('map-select-parcel--map', isMap)
  document.getElementById('parcel-map-details-view')?.toggleAttribute('hidden', !isMap)
  list.toggleAttribute('disabled', isMap)
  inputs.forEach((input) => {
    input.disabled = isMap
  })
  document.querySelectorAll('#selected-parcels-inputs input').forEach((input) => {
    ;/** @type {HTMLInputElement} */ (input).disabled = !isMap
  })
}

/**
 * Lists the selected parcels out of view: those the search excludes and, in
 * the list view, those on other pages. Continue still submits them.
 * @param {HTMLElement} list
 * @param {boolean} isList
 */
function renderHiddenSelection(list, isList) {
  const summary = document.getElementById('hidden-parcel-selection')
  const text = summary?.querySelector('span')
  if (!summary || !text) {
    return
  }
  const excludedRows = `${PARCEL_ROW_SELECTOR}[${SEARCH_EXCLUDED_ATTRIBUTE}]`
  const hiddenRows = isList ? `${excludedRows}, ${PARCEL_ROW_SELECTOR}[hidden]` : excludedRows
  const references = [...list.querySelectorAll(hiddenRows)]
    .map((row) => /** @type {HTMLInputElement | null} */ (row.querySelector('input[name="landParcels"]')))
    .filter((input) => input?.checked)
    .map((input) => formatParcelReference(/** @type {HTMLInputElement} */ (input).value))
  summary.hidden = !references.length
  text.textContent = references.join(', ')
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
  const label = document.getElementById('parcel-view-toggle-text')
  if (!list || !map || !link || !label) {
    return null
  }
  document.getElementById('parcel-selection-map-hint')?.removeAttribute('hidden')
  const inputs = [...list.querySelectorAll('input')].filter((input) => input.name === 'landParcels')
  const panels = [...list.querySelectorAll('[data-parcel-details]')]
  // A query-only link reloads this path without its fragment. Set the query
  // through the URL property so location data cannot supply a link protocol.
  link.setAttribute('href', '?')
  ;/** @type {HTMLAnchorElement} */ (link).search = window.location.search
  const views = document.getElementById('parcel-views')
  const errorLinks = [
    ...document.querySelectorAll(
      '.govuk-error-summary a[href="#land-parcels"], .govuk-error-summary a[href="#parcel-search-input"]'
    )
  ]
  const errorTarget = () => {
    // A search with no matches hides both views, leaving the search to fix.
    if (views?.hidden) {
      return '#parcel-search-input'
    }
    return view === 'map' ? '#parcel-map' : '#land-parcels'
  }
  const retargetErrorLinks = () => {
    const target = errorTarget()
    errorLinks.forEach((errorLink) => errorLink.setAttribute('href', target))
  }
  const focusedInput = inputs.find((input) => input === document.activeElement)
  const selectionChanged = inputs.some((input) => input.checked !== input.defaultChecked)
  if (selectionChanged) {
    onListSelection(inputs.filter((input) => input.checked).map((input) => input.value))
  }
  let view = selectionChanged || focusedInput ? 'list' : initialParcelView(list)
  const updateHiddenSelection = () => renderHiddenSelection(list, view === 'list')
  const pagination = initParcelListPagination(list, focusedInput, updateHiddenSelection)
  if (pagination) {
    clearParcelPageSelectionOnSubmit(list)
  }

  /** @param {string[]} ids */
  const syncSelection = (ids) => {
    syncParcelSelection(inputs, panels, ids)
    updateHiddenSelection()
  }

  const applyView = () => {
    const isMap = view === 'map'
    applyParcelViewVisibility(list, map, inputs, isMap)
    pagination?.setMap(isMap)
    syncSelection(getSelectedIds())
    link.dataset.targetView = isMap ? 'list' : 'map'
    label.textContent = isMap ? 'Show as a list' : 'Show as a map'
    retargetErrorLinks()
    if (isMap) {
      onMapView()
    }
  }

  list.addEventListener('change', () => {
    const ids = inputs.filter((input) => input.checked).map((input) => input.value)
    syncSelection(ids)
    onListSelection(ids)
    if (pagination) {
      saveParcelPageSelection(ids)
    }
  })
  link.addEventListener('click', (event) => {
    // The search changes the URL after the page loads.
    ;/** @type {HTMLAnchorElement} */ (link).search = window.location.search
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
      if (pagination) {
        saveParcelPageSelection(ids)
      }
    },
    isList: () => view === 'list',
    showList: () => {
      view = 'list'
      applyView()
    },
    // Re-pages the list after the search changes which rows it shows.
    refreshList: (/** @type {{ fromHistory?: boolean }} */ options) => {
      retargetErrorLinks()
      if (pagination) {
        pagination.refresh(options)
      } else {
        const count = matchingParcelRows(list).length
        renderParcelRange(document.getElementById('parcel-range'), count ? 1 : 0, count, count)
        updateHiddenSelection()
      }
    }
  }
}
