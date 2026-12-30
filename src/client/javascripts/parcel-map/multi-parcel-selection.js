import { formatParcelReference } from '../../../shared/format-parcel.js'
import { DEFER_LOADING_ATTRIBUTE, EVENT_SELECTION, TOTAL_AREA_DECIMAL_PLACES } from './config.js'
import { initParcelViewToggle } from './parcel-view-toggle.js'
import { createMapSearchFilter, initParcelSearch } from './parcel-search.js'
import { bindMapErrorLinks, bindMapStatusEvents } from './map-page-events.js'

/** @param {number} hectares */
const formatArea = (hectares) => `${hectares.toFixed(TOTAL_AREA_DECIMAL_PLACES)} ha`

/**
 * @param {(id: string) => number | undefined} areaFor
 * @param {(id: string) => void} removeParcel
 * @param {() => void} clearSelection
 */
function initSelectionSummary(areaFor, removeParcel, clearSelection) {
  const summary = document.getElementById('parcel-selection-summary')
  const count = document.getElementById('parcel-selection-count')
  const items = document.getElementById('parcel-selection-items')
  const clear = document.getElementById('parcel-selection-clear')
  const template = document.getElementById('parcel-selection-item-template')
  if (!summary || !count || !items || !clear || !(template instanceof window.HTMLTemplateElement)) {
    return null
  }

  const viewToggleLink = document.getElementById('parcel-view-toggle')
  clear.addEventListener('click', () => {
    clearSelection()
    viewToggleLink?.focus()
  })

  return (/** @type {string[]} */ ids) => {
    const areas = ids.map(areaFor)
    const total = areas.every((value) => value !== undefined)
      ? `${formatArea(areas.reduce((sum, value) => sum + (value ?? 0), 0))} total`
      : 'total area unavailable'
    count.textContent = `${ids.length} selected (${total})`
    items.replaceChildren(
      ...ids.map((id, index) => {
        const chip = /** @type {DocumentFragment} */ (template.content.cloneNode(true))
        const button = /** @type {HTMLButtonElement} */ (chip.querySelector('button'))
        const label = /** @type {HTMLElement} */ (chip.querySelector('[data-parcel-reference]'))
        const reference = formatParcelReference(id)
        label.textContent = reference
        button.setAttribute('aria-label', `Remove land parcel ${reference}`)
        button.addEventListener('click', () => {
          removeParcel(id)
          const buttons = items.querySelectorAll('button')
          const next = buttons[Math.min(index, buttons.length - 1)] ?? viewToggleLink
          next?.focus()
        })
        return chip
      })
    )
    summary.hidden = ids.length === 0
  }
}

/** @param {HTMLElement} map @param {HTMLElement} card */
function keepParcelCardInFullscreen(map, card) {
  const mapView = card.parentElement
  document.addEventListener('fullscreenchange', () => {
    const fullscreen = document.fullscreenElement
    // InteractiveMap makes its inner container fullscreen, so the overlay
    // must be inside that container to remain visible.
    if (fullscreen && map.contains(fullscreen)) {
      fullscreen.appendChild(card)
      return
    }
    if (card.parentElement !== mapView) {
      mapView?.appendChild(card)
    }
  })
}

function getParcelCardElements() {
  const card = document.getElementById('parcel-map-choice')
  const heading = document.getElementById('parcel-map-choice-heading')
  const reference = document.getElementById('parcel-map-choice-reference')
  const area = document.getElementById('parcel-map-choice-area')
  const action = document.getElementById('parcel-map-choice-action')
  const close = document.getElementById('parcel-map-choice-close')
  if (!card || !heading || !reference || !area || !action || !close) {
    return null
  }
  return { card, heading, reference, area, action, close }
}

/**
 * @param {import('./parcel-select-page.js').ParcelMapElement} map
 * @param {(id: string) => void} toggleParcel
 * @param {(id: string) => boolean} isAdded
 * @param {() => boolean} hasSingleSelection
 */
function initParcelCard(map, toggleParcel, isAdded, hasSingleSelection) {
  const elements = getParcelCardElements()
  if (!elements) {
    return null
  }
  const { card, heading, reference, area, action, close } = elements

  keepParcelCardInFullscreen(map, card)

  let inspected = ''
  /** @type {AbortController | undefined} */
  let focusRequest
  const syncSelection = () => {
    if (!inspected) {
      return
    }
    const alreadyAdded = isAdded(inspected)
    action.textContent = alreadyAdded ? 'Remove parcel' : 'Add parcel'
    action.classList.toggle('govuk-button--secondary', alreadyAdded)
    map.highlightInspection?.(inspected)
  }

  const dismiss = () => {
    focusRequest?.abort()
    inspected = ''
    card.hidden = true
    map.highlightInspection?.()
    map.focus({ preventScroll: true })
  }

  const zoomOutToParcelArea = () => {
    focusRequest?.abort()
    map.zoomOutToParcelArea?.()
  }

  action.addEventListener('click', () => {
    const id = inspected
    const removing = isAdded(id)
    const removingLast = removing && hasSingleSelection()
    if (!removingLast) {
      dismiss()
    }
    toggleParcel(id)
    if (removing) {
      zoomOutToParcelArea()
    }
  })
  close.addEventListener('click', dismiss)
  return {
    syncSelection,
    zoomOutToParcelArea,
    isOpen: () => !card.hidden,
    /** @param {string} id @param {number | undefined} hectares */
    show(id, hectares) {
      focusRequest?.abort()
      inspected = id
      reference.textContent = formatParcelReference(id)
      area.textContent = hectares == null ? 'Not available' : formatArea(hectares)
      card.hidden = false
      syncSelection()
      map.clearSelection?.()
      heading.focus({ preventScroll: true })
      if (map.focusParcel) {
        focusRequest = new AbortController()
        void map.focusParcel(id, card, focusRequest.signal)
      }
    },
    dismissIfOpen() {
      if (!card.hidden) {
        dismiss()
      }
    }
  }
}

/** @param {unknown} area */
function availableParcelArea(area) {
  return typeof area === 'number' && Number.isFinite(area) ? area : undefined
}

/**
 * @param {import('./parcel-select-page.js').ParcelMapElement} map
 * @param {string[]} ids
 * @param {() => void} resizeAndFilter - Sizes the map and narrows it to the parcels the search matches.
 * @param {(ids: string[]) => void} [updateListDetails]
 */
function showParcelMap(map, ids, resizeAndFilter, updateListDetails) {
  updateListDetails?.([])
  map.removeAttribute(DEFER_LOADING_ATTRIBUTE)
  resizeAndFilter()
  map.highlightSelection?.(ids)
}

/**
 * The selection belongs to the form. Map interactions inspect a parcel, and
 * list interactions change only the checkbox that fired the event.
 * @param {import('./parcel-select-page.js').ParcelMapElement} map
 * @param {string[]} initialIds
 * @param {(ids: string[]) => void} writeInputs
 * @param {(detail: import('./parcel-select-page.js').ReadyDetail) => import('./helpers.js').MetaIndex} readMapMetadata
 * @param {(ids: string[]) => void} [updateListDetails]
 */
export function initMultiParcelSelection(map, initialIds, writeInputs, readMapMetadata, updateListDetails) {
  let selected = new Set(initialIds)
  /** @type {import('./helpers.js').MetaIndex} */
  let mapMetadata = {}
  /** @type {string[]} */
  let mapParcelIds = []
  /** @type {Map<string, number | null>} */
  const parcelAreas = new Map(JSON.parse(map.dataset.parcelAreas ?? '[]'))
  /** @param {string} id */
  const areaFor = (id) => availableParcelArea(parcelAreas.get(id) ?? mapMetadata[id]?.areaHa)
  const card = initParcelCard(
    map,
    (id) => {
      if (!selected.delete(id)) {
        selected.add(id)
      }
      render()
    },
    (id) => selected.has(id),
    () => selected.size === 1
  )
  if (!card) {
    return false
  }
  const renderSummary = initSelectionSummary(
    areaFor,
    (id) => {
      selected.delete(id)
      render()
      if (!viewToggle?.isList()) {
        card.zoomOutToParcelArea()
      }
    },
    () => {
      selected.clear()
      card.dismissIfOpen()
      render()
    }
  )
  if (!renderSummary) {
    return false
  }

  // An open card keeps the viewport on its parcel.
  const showSearchOnMap = createMapSearchFilter(
    map,
    () => ({ search, mapParcelIds }),
    () => map.resize?.({ fitParcels: !card.isOpen() })
  )
  // Started before the view toggle, so the list's first page already reflects the search.
  const search = initParcelSearch({
    onSearch: (_term, options) => {
      viewToggle?.refreshList(options)
      if (!viewToggle?.isList()) {
        showSearchOnMap({ resize: false })
      }
    }
  })

  let initialising = true
  const viewToggle = initParcelViewToggle({
    multiSelect: true,
    getSelectedIds: () => [...selected],
    onListSelection: (ids) => {
      selected = new Set(ids)
      if (!initialising) {
        render()
      }
    },
    onListView: () => updateListDetails?.([...selected]),
    onMapView: () => showParcelMap(map, [...selected], () => showSearchOnMap({ resize: true }), updateListDetails)
  })

  const render = () => {
    const ids = [...selected]
    writeInputs(ids)
    viewToggle?.syncSelection(ids)
    map.highlightSelection?.(ids)
    card.syncSelection()
    renderSummary(ids)
    updateListDetails?.(viewToggle?.isList() ? ids : [])
  }

  initialising = false
  bindParcelInspection(map, card, areaFor, () => viewToggle?.isList() ?? false)
  bindMapEvents(map, viewToggle, (detail) => {
    mapMetadata = readMapMetadata(detail)
    mapParcelIds = detail.parcelIds ?? []
    if (!viewToggle?.isList()) {
      showSearchOnMap({ resize: true })
    }
    render()
  })
  render()
  return true
}

/**
 * @param {HTMLElement} map
 * @param {NonNullable<ReturnType<typeof initParcelCard>>} card
 * @param {(id: string) => number | undefined} areaFor
 * @param {() => boolean} isList
 */
function bindParcelInspection(map, card, areaFor, isList) {
  map.addEventListener(EVENT_SELECTION, (event) => {
    const { selectedParcels } = /** @type {CustomEvent<import('./parcel-select-page.js').SelectionDetail>} */ (event)
      .detail
    const parcel = selectedParcels.at(-1)
    if (parcel && !isList()) {
      card.show(parcel.id, areaFor(parcel.id))
    }
  })
}

/**
 * @param {import('./parcel-select-page.js').ParcelMapElement} map
 * @param {{ errorLinks: Element[], showList: () => void } | null} viewToggle
 * @param {(detail: import('./parcel-select-page.js').ReadyDetail) => void} onReady
 */
function bindMapEvents(map, viewToggle, onReady) {
  bindMapStatusEvents(map, onReady, () => viewToggle?.showList())
  bindMapErrorLinks(map, viewToggle)
}
