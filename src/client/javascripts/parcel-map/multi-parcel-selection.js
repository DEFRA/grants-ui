import { formatParcelReference } from '../../../shared/format-parcel.js'
import {
  DEFER_LOADING_ATTRIBUTE,
  EVENT_ERROR,
  EVENT_READY,
  EVENT_SELECTION,
  TOTAL_AREA_DECIMAL_PLACES
} from './config.js'
import { initParcelViewToggle } from './parcel-view-toggle.js'

/**
 * The selection belongs to the form. Map interactions inspect a parcel, and
 * list interactions change only the checkbox that fired the event.
 * @param {import('./parcel-select-page.js').ParcelMapElement} map
 * @param {string[]} initialIds
 * @param {(ids: string[]) => void} writeInputs
 * @param {(detail: import('./parcel-select-page.js').ReadyDetail) => import('./helpers.js').MetaIndex} readMapMetadata
 */
export function initMultiParcelSelection(map, initialIds, writeInputs, readMapMetadata) {
  const summary = document.getElementById('parcel-selection-summary')
  const count = document.getElementById('parcel-selection-count')
  const items = document.getElementById('parcel-selection-items')
  const clear = document.getElementById('parcel-selection-clear')
  const card = document.getElementById('parcel-map-choice')
  const cardHeading = document.getElementById('parcel-map-choice-heading')
  const reference = document.getElementById('parcel-map-choice-reference')
  const area = document.getElementById('parcel-map-choice-area')
  const action = document.getElementById('parcel-map-choice-action')
  const close = document.getElementById('parcel-map-choice-close')
  if (!summary || !count || !items || !clear || !card || !cardHeading || !reference || !area || !action || !close) {
    return false
  }

  let selected = new Set(initialIds)
  let inspected = ''
  /** @type {import('./helpers.js').MetaIndex} */
  let mapMetadata = {}
  const listAreas = new Map(
    Array.from(document.querySelectorAll('#land-parcels input[data-area-ha]'), (element) => {
      const input = /** @type {HTMLInputElement} */ (element)
      return [input.value, Number(input.dataset.areaHa)]
    })
  )
  /** @param {string} id */
  const areaFor = (id) => {
    const value = listAreas.get(id) ?? mapMetadata[id]?.areaHa
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined
  }
  /** @param {number} hectares */
  const formatArea = (hectares) => `${Number(hectares.toFixed(TOTAL_AREA_DECIMAL_PLACES))} ha`

  const dismissCard = () => {
    inspected = ''
    card.hidden = true
    map.focus({ preventScroll: true })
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
    const areas = ids.map(areaFor)
    const total = areas.every((value) => value !== undefined)
      ? `${formatArea(areas.reduce((sum, value) => sum + (value ?? 0), 0))} total`
      : 'total area unavailable'
    count.textContent = `${ids.length} selected (${total})`
    clear.hidden = ids.length === 0
    items.replaceChildren(
      ...ids.map((id) => {
        const row = document.createElement('li')
        const remove = document.createElement('button')
        const parcelReference = formatParcelReference(id)
        remove.type = 'button'
        remove.className = 'parcel-selection-summary__remove'
        remove.textContent = `${parcelReference} ×`
        remove.setAttribute('aria-label', `Remove land parcel ${parcelReference}`)
        remove.addEventListener('click', () => {
          const index = [...selected].indexOf(id)
          selected.delete(id)
          render()
          const buttons = items.querySelectorAll('button')
          const next = buttons[Math.min(index, buttons.length - 1)] ?? count
          next.focus()
        })
        row.append(remove)
        return row
      })
    )
  }

  map.addEventListener(EVENT_SELECTION, (event) => {
    const { selectedParcels } = /** @type {CustomEvent<import('./parcel-select-page.js').SelectionDetail>} */ (event)
      .detail
    const parcel = selectedParcels.at(-1)
    if (!parcel || viewToggle?.isList()) {
      return
    }
    inspected = parcel.id
    reference.textContent = formatParcelReference(inspected)
    const hectares = areaFor(inspected)
    area.textContent = hectares == null ? 'Not available' : formatArea(hectares)
    const alreadyAdded = selected.has(inspected)
    action.textContent = alreadyAdded ? 'Remove parcel' : 'Add parcel'
    action.classList.toggle('govuk-button--secondary', alreadyAdded)
    card.hidden = false
    map.clearSelection?.()
    cardHeading.focus({ preventScroll: true })
  })
  action.addEventListener('click', () => {
    if (!selected.delete(inspected)) {
      selected.add(inspected)
    }
    dismissCard()
    render()
  })
  close.addEventListener('click', dismissCard)
  clear.addEventListener('click', () => {
    selected.clear()
    if (!card.hidden) {
      dismissCard()
    }
    render()
    count.focus()
  })

  /** @param {CustomEvent<import('./parcel-select-page.js').ReadyDetail>} event */
  const onReady = (event) => {
    mapMetadata = readMapMetadata(event.detail)
    render()
  }
  const onError = () => viewToggle?.showList()
  map.addEventListener(EVENT_READY, (event) => onReady(/** @type {CustomEvent} */ (event)))
  map.addEventListener(EVENT_ERROR, onError)
  const ready = map.getLastEvent?.(EVENT_READY)
  if (ready) {
    onReady(ready)
  }
  if (map.getLastEvent?.(EVENT_ERROR)) {
    onError()
  }
  bindErrorLinks(viewToggle, map)
  count.tabIndex = -1
  summary.hidden = false
  render()
  return true
}

/**
 * @param {{ errorLinks: Element[], isList: () => boolean } | null} viewToggle
 * @param {import('./parcel-select-page.js').ParcelMapElement} map
 */
function bindErrorLinks(viewToggle, map) {
  viewToggle?.errorLinks.forEach((link) => {
    link.addEventListener('click', () => {
      if (!viewToggle.isList()) {
        map.focusParcels?.()
      }
    })
  })
}
