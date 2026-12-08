import { formatParcelReference } from '~/src/shared/format-parcel.js'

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

function enhanceParcelPagination() {
  const links = document.getElementById('parcel-pagination-links')
  const submit = document.getElementById('parcel-pagination-submit')
  if (!links || !(submit instanceof window.HTMLButtonElement) || !submit.form) {
    return () => {}
  }

  const form = submit.form
  links.hidden = false
  links.addEventListener('click', (event) => {
    const link = event.target instanceof window.Element ? event.target.closest('a') : null
    if (!link || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return
    }
    const page = new URL(link.href).searchParams.get('parcelPage')
    if (page) {
      event.preventDefault()
      submit.value = page
      form.requestSubmit(submit)
    }
  })

  const mapTitle = document.title
  const suffix = links.dataset.pageSuffix ?? ''
  const separator = mapTitle.indexOf(' | ')
  const listTitle =
    separator === -1 ? mapTitle + suffix : mapTitle.slice(0, separator) + suffix + mapTitle.slice(separator)
  return (/** @type {boolean} */ isMap) => {
    document.title = isMap ? mapTitle : listTitle
  }
}

/** @param {HTMLElement | null} container @param {string[]} ids */
function updateCarriedInputs(container, ids) {
  container?.replaceChildren(
    ...ids.map((id) => {
      const input = document.createElement('input')
      input.type = 'hidden'
      input.name = 'carriedLandParcels'
      input.value = id
      return input
    })
  )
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
  const carriedSummary = document.getElementById('carried-parcel-summary')
  const panels = [...list.querySelectorAll('[data-parcel-details]')]
  // A query-only link reloads this path without its fragment. Set the query
  // through the URL property so location data cannot supply a link protocol.
  link.setAttribute('href', '?')
  ;/** @type {HTMLAnchorElement} */ (link).search = window.location.search
  const errorLinks = [
    ...document.querySelectorAll(
      '.govuk-error-summary a[href="#land-parcels"], .govuk-error-summary a[href="#parcel-selection"]'
    )
  ]
  const fullList = document.getElementById('all-land-parcels')
  const initialInputs = fullList ? [...fullList.querySelectorAll('input')] : inputs
  const focusedInput = initialInputs.find((input) => input === document.activeElement)
  const selectionChanged = initialInputs.some((input) => input.checked !== input.defaultChecked)
  if (selectionChanged) {
    onListSelection(initialInputs.filter((input) => input.checked).map((input) => input.value))
  }
  let view = selectionChanged || focusedInput ? 'list' : initialParcelView(list)
  const updateTitle = enhanceParcelPagination()

  /** @param {string[]} ids */
  const syncSelection = (ids) => {
    syncParcelSelection(inputs, panels, ids)
    const carriedIds = ids.filter((id) => !visibleIds.has(id))
    updateCarriedInputs(carriedInputs, carriedIds)
    const references = carriedSummary?.querySelector('span')
    if (carriedSummary && references) {
      references.textContent = carriedIds.map(formatParcelReference).join(', ')
      carriedSummary.hidden = carriedIds.length === 0
    }
  }

  const applyView = () => {
    const isMap = view === 'map'
    applyParcelViewVisibility(list, map, inputs, isMap)
    updateTitle(isMap)
    syncSelection(getSelectedIds())
    link.textContent = isMap ? 'View parcels as a list' : 'View parcels on a map'
    errorLinks.forEach((errorLink) => errorLink.setAttribute('href', isMap ? '#parcel-map' : '#land-parcels'))
    if (isMap) {
      onMapView()
    }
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
    if (canReloadParcelView(view, Boolean(carriedInputs), getSelectedIds)) {
      // Reload the unpaginated view with GET, including after a failed POST.
      return
    }
    event.preventDefault()
    applyView()
  })

  applyView()
  fullList?.remove()
  if (focusedInput) {
    const replacement = inputs.find((input) => input.value === focusedInput.value)
    ;(replacement ?? list).focus()
  } else if (view === 'list') {
    ;/** @type {HTMLElement | null} */ (list.querySelector('[autofocus]'))?.focus()
  }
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
