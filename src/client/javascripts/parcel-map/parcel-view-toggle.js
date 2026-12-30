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
 * @param {HTMLElement} list
 * @param {HTMLInputElement | undefined} focusedInput
 * @param {() => void} onRender
 */
function initPagination(list, focusedInput, onRender) {
  const pagination = initParcelListPagination(list, focusedInput, onRender)
  if (pagination) {
    clearParcelPageSelectionOnSubmit(list)
  }
  return pagination
}

/** @param {HTMLInputElement[]} inputs */
const checkedIds = (inputs) => inputs.filter((input) => input.checked).map((input) => input.value)

/**
 * The list opens when the user was using it: an input changed or focused
 * before the page loaded, which the user's earlier list selection reports.
 * @param {HTMLElement} list
 * @param {HTMLInputElement[]} inputs
 * @param {(ids: string[]) => void} onListSelection
 */
function initialListState(list, inputs, onListSelection) {
  const focusedInput = inputs.find((input) => input === document.activeElement)
  const selectionChanged = inputs.some((input) => input.checked !== input.defaultChecked)
  if (selectionChanged) {
    onListSelection(checkedIds(inputs))
  }
  return { focusedInput, view: selectionChanged || focusedInput ? 'list' : initialParcelView(list) }
}

/** @param {HTMLElement} list */
function renderUnpaginatedRange(list) {
  const count = matchingParcelRows(list).length
  renderParcelRange(document.getElementById('parcel-range'), count ? 1 : 0, count, count)
}

/**
 * Point the error summary's parcel links at what can fix the error: the active
 * view, or the search when it matched nothing and so hid both views.
 * @param {() => string} getView
 */
function createParcelErrorLinks(getView) {
  const views = document.getElementById('parcel-views')
  const links = [
    ...document.querySelectorAll(
      '.govuk-error-summary a[href="#land-parcels"], .govuk-error-summary a[href="#parcel-search-input"]'
    )
  ]
  const target = () => {
    if (views?.hidden) {
      return '#parcel-search-input'
    }
    return getView() === 'map' ? '#parcel-map' : '#land-parcels'
  }
  return {
    links,
    retarget: () => links.forEach((errorLink) => errorLink.setAttribute('href', target()))
  }
}

/** @param {HTMLElement} link */
function setToggleLinkQuery(link) {
  // A query-only link reloads this path without its fragment. Set the query
  // through the URL property so location data cannot supply a link protocol.
  link.setAttribute('href', '?')
  ;/** @type {HTMLAnchorElement} */ (link).search = window.location.search
}

/**
 * @param {HTMLElement} link
 * @param {HTMLElement} label
 * @param {boolean} isMap
 */
function labelToggleLink(link, label, isMap) {
  link.dataset.targetView = isMap ? 'list' : 'map'
  label.textContent = isMap ? 'Show as a list' : 'Show as a map'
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
  const label = document.getElementById('parcel-view-toggle-text')
  if (!list || !map || !link || !label) {
    return null
  }
  document.getElementById('parcel-selection-map-hint')?.removeAttribute('hidden')
  const inputs = [...list.querySelectorAll('input')].filter((input) => input.name === 'landParcels')
  const panels = [...list.querySelectorAll('[data-parcel-details]')]
  setToggleLinkQuery(link)
  const initial = initialListState(list, inputs, onListSelection)
  let view = initial.view
  const errorLinks = createParcelErrorLinks(() => view)
  const updateHiddenSelection = () => renderHiddenSelection(list, view === 'list')
  const pagination = initPagination(list, initial.focusedInput, updateHiddenSelection)

  /** @param {string[]} ids */
  const syncSelection = (ids) => {
    syncParcelSelection(inputs, panels, ids)
    updateHiddenSelection()
  }
  /** @param {string[]} ids */
  const syncAndSaveSelection = (ids) => {
    syncSelection(ids)
    updateParcelChangeUrl(ids, list, /** @type {HTMLAnchorElement} */ (link))
    if (pagination) {
      saveParcelPageSelection(ids)
    }
  }

  const applyView = () => {
    const isMap = view === 'map'
    applyParcelViewVisibility(list, map, inputs, isMap, multiSelect)
    pagination?.setMap(isMap)
    syncSelection(getSelectedIds())
    labelToggleLink(link, label, isMap)
    errorLinks.retarget()
    if (isMap) {
      onMapView()
    } else {
      onListView?.()
    }
  }

  bindListSelection(list, inputs, multiSelect ? getSelectedIds : null, (ids) => {
    syncAndSaveSelection(ids)
    onListSelection(ids)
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
    errorLinks: errorLinks.links,
    syncSelection: syncAndSaveSelection,
    isList: () => view === 'list',
    showList: () => {
      view = 'list'
      applyView()
    },
    // Re-pages the list after the search changes which rows it shows.
    refreshList: (/** @type {{ fromHistory?: boolean }} */ options) => {
      errorLinks.retarget()
      if (pagination) {
        pagination.refresh(options)
      } else {
        renderUnpaginatedRange(list)
        updateHiddenSelection()
      }
    }
  }
}
