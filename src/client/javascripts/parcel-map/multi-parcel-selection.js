import { formatParcelReference } from '../../../shared/format-parcel.js'
import {
  DEFER_LOADING_ATTRIBUTE,
  EVENT_ERROR,
  EVENT_READY,
  EVENT_SELECTION,
  TOTAL_AREA_DECIMAL_PLACES
} from './config.js'
import { initParcelViewToggle } from './parcel-view-toggle.js'

/** @param {number} hectares */
const formatArea = (hectares) => `${Number(hectares.toFixed(TOTAL_AREA_DECIMAL_PLACES))} ha`

function getListParcelAreas() {
  return new Map(
    Array.from(document.querySelectorAll('#land-parcels input[data-area-ha]'), (element) => {
      const input = /** @type {HTMLInputElement} */ (element)
      return [input.value, Number(input.dataset.areaHa)]
    })
  )
}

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
  if (!summary || !count || !items || !clear) {
    return null
  }

  clear.addEventListener('click', () => {
    clearSelection()
    count.focus()
  })
  count.tabIndex = -1

  return (/** @type {string[]} */ ids) => {
    const areas = ids.map(areaFor)
    const total = areas.every((value) => value !== undefined)
      ? `${formatArea(areas.reduce((sum, value) => sum + (value ?? 0), 0))} total`
      : 'total area unavailable'
    count.textContent = `${ids.length} selected (${total})`
    clear.hidden = ids.length === 0
    items.replaceChildren(
      ...ids.map((id, index) => {
        const row = document.createElement('li')
        const button = document.createElement('button')
        const reference = formatParcelReference(id)
        button.type = 'button'
        button.className = 'parcel-selection-summary__remove'
        button.textContent = `${reference} ×`
        button.setAttribute('aria-label', `Remove land parcel ${reference}`)
        button.addEventListener('click', () => {
          removeParcel(id)
          const buttons = items.querySelectorAll('button')
          const next = buttons[Math.min(index, buttons.length - 1)] ?? count
          next.focus()
        })
        row.append(button)
        return row
      })
    )
    summary.hidden = false
  }
}

/**
 * @param {import('./parcel-select-page.js').ParcelMapElement} map
 * @param {(id: string) => void} toggleParcel
 */
function initParcelCard(map, toggleParcel) {
  const card = document.getElementById('parcel-map-choice')
  const heading = document.getElementById('parcel-map-choice-heading')
  const reference = document.getElementById('parcel-map-choice-reference')
  const area = document.getElementById('parcel-map-choice-area')
  const action = document.getElementById('parcel-map-choice-action')
  const close = document.getElementById('parcel-map-choice-close')
  if (!card || !heading || !reference || !area || !action || !close) {
    return null
  }

  let inspected = ''
  const dismiss = () => {
    inspected = ''
    card.hidden = true
    map.focus({ preventScroll: true })
  }

  action.addEventListener('click', () => {
    const id = inspected
    dismiss()
    toggleParcel(id)
  })
  close.addEventListener('click', dismiss)
  return {
    /** @param {string} id @param {number | undefined} hectares @param {boolean} alreadyAdded */
    show(id, hectares, alreadyAdded) {
      inspected = id
      reference.textContent = formatParcelReference(id)
      area.textContent = hectares == null ? 'Not available' : formatArea(hectares)
      action.textContent = alreadyAdded ? 'Remove parcel' : 'Add parcel'
      action.classList.toggle('govuk-button--secondary', alreadyAdded)
      card.hidden = false
      map.clearSelection?.()
      heading.focus({ preventScroll: true })
    },
    dismissIfOpen() {
      if (!card.hidden) {
        dismiss()
      }
    }
  }
}

/**
 * The selection belongs to the form. Map interactions inspect a parcel, and
 * list interactions change only the checkbox that fired the event.
 * @param {import('./parcel-select-page.js').ParcelMapElement} map
 * @param {string[]} initialIds
 * @param {(ids: string[]) => void} writeInputs
 * @param {(detail: import('./parcel-select-page.js').ReadyDetail) => import('./helpers.js').MetaIndex} readMapMetadata
 */
export function initMultiParcelSelection(map, initialIds, writeInputs, readMapMetadata) {
  let selected = new Set(initialIds)
  /** @type {import('./helpers.js').MetaIndex} */
  let mapMetadata = {}
  const listAreas = getListParcelAreas()
  /** @param {string} id */
  const areaFor = (id) => {
    const value = listAreas.get(id) ?? mapMetadata[id]?.areaHa
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined
  }
  const card = initParcelCard(map, (id) => {
    if (!selected.delete(id)) {
      selected.add(id)
    }
    render()
  })
  if (!card) {
    return false
  }
  const renderSummary = initSelectionSummary(
    areaFor,
    (id) => {
      selected.delete(id)
      render()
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

  const viewToggle = initParcelViewToggle({
    multiSelect: true,
    getSelectedIds: () => [...selected],
    onListSelection: (ids) => {
      selected = new Set(ids)
      render()
    },
    onMapView: () => {
      map.removeAttribute(DEFER_LOADING_ATTRIBUTE)
      map.resize?.()
      map.highlightSelection?.([...selected])
    }
  })

  const render = () => {
    const ids = [...selected]
    writeInputs(ids)
    viewToggle?.syncSelection(ids)
    map.highlightSelection?.(ids)
    renderSummary(ids)
  }

  map.addEventListener(EVENT_SELECTION, (event) => {
    const { selectedParcels } = /** @type {CustomEvent<import('./parcel-select-page.js').SelectionDetail>} */ (event)
      .detail
    const parcel = selectedParcels.at(-1)
    if (parcel && !viewToggle?.isList()) {
      card.show(parcel.id, areaFor(parcel.id), selected.has(parcel.id))
    }
  })
  bindMapEvents(map, viewToggle, (detail) => {
    mapMetadata = readMapMetadata(detail)
    render()
  })
  render()
  return true
}

/**
 * @param {import('./parcel-select-page.js').ParcelMapElement} map
 * @param {{ errorLinks: Element[], isList: () => boolean, showList: () => void } | null} viewToggle
 * @param {(detail: import('./parcel-select-page.js').ReadyDetail) => void} onReady
 */
function bindMapEvents(map, viewToggle, onReady) {
  const onError = () => viewToggle?.showList()
  map.addEventListener(EVENT_READY, (event) => onReady(/** @type {CustomEvent} */ (event).detail))
  map.addEventListener(EVENT_ERROR, onError)
  const ready = map.getLastEvent?.(EVENT_READY)
  if (ready) {
    onReady(ready.detail)
  }
  if (map.getLastEvent?.(EVENT_ERROR)) {
    onError()
  }
  viewToggle?.errorLinks.forEach((link) => {
    link.addEventListener('click', () => {
      if (!viewToggle.isList()) {
        map.focusParcels?.()
      }
    })
  })
}
