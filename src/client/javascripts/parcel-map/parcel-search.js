import { debounce } from '../../../shared/debounce.js'
import { matchesParcelSearch, parcelSearchTerm } from '../../../shared/format-parcel.js'
import { PARCEL_ROW_SELECTOR, PARCEL_SEARCH_DEBOUNCE_MS, SEARCH_EXCLUDED_ATTRIBUTE } from './config.js'

export const PARCEL_SEARCH_QUERY_PARAM = 'parcelSearch'

/** @param {number} count */
function resultText(count) {
  if (count === 0) {
    return 'No matching land parcels'
  }
  return `${count} land parcel${count === 1 ? '' : 's'} found`
}

/**
 * @param {URL} url
 * @param {string} query
 */
function setSearchParam(url, query) {
  if (query) {
    url.searchParams.set(PARCEL_SEARCH_QUERY_PARAM, query)
  } else {
    url.searchParams.delete(PARCEL_SEARCH_QUERY_PARAM)
  }
  return url
}

/** @param {string} query */
function updateUrls(query) {
  const url = setSearchParam(new URL(window.location.href), query)
  if (url.href !== window.location.href) {
    window.history.replaceState(window.history.state, '', url)
  }
  const form = /** @type {HTMLFormElement | null} */ (document.getElementById('parcel-select-form'))
  if (form) {
    form.action = setSearchParam(new URL(form.action), query).href
  }
}

/**
 * Applies the search after a pause in typing, at once on submit or either
 * clear link, and when Back or Forward restores another query.
 * @param {{ form: HTMLElement, input: HTMLInputElement, clear: HTMLElement | null }} controls
 * @param {import('../../../shared/debounce.js').Debounced<[fromHistory?: boolean]>} applyWhenTypingPauses
 * @param {(fromHistory?: boolean) => void} applyNow
 */
function bindSearchEvents({ form, input, clear }, applyWhenTypingPauses, applyNow) {
  const clearSearch = (/** @type {Event} */ event) => {
    event.preventDefault()
    input.value = ''
    clear?.toggleAttribute('hidden', true)
    applyNow()
    input.focus()
  }

  input.addEventListener('input', () => {
    clear?.toggleAttribute('hidden', !input.value)
    applyWhenTypingPauses()
  })
  form.addEventListener('submit', (event) => {
    event.preventDefault()
    applyNow()
  })
  clear?.addEventListener('click', clearSearch)
  document.getElementById('parcel-search-empty-clear')?.addEventListener('click', clearSearch)
  // A click on the view toggle or a page link, or Continue, reads the query
  // from the URL or form action, so a search still waiting for the pause
  // must be applied first.
  document.addEventListener('click', applyWhenTypingPauses.flush, true)
  document.getElementById('parcel-select-form')?.addEventListener('submit', applyWhenTypingPauses.flush, true)
  // Pagination pushes history entries, each carrying the search it was made with.
  window.addEventListener('popstate', () => {
    const query = new URLSearchParams(window.location.search).get(PARCEL_SEARCH_QUERY_PARAM) ?? ''
    if (query !== input.value.trim()) {
      input.value = query
      clear?.toggleAttribute('hidden', !query)
      applyNow(true)
    }
  })
}

/**
 * Filters the server-rendered list in place, so the search needs no request.
 * The query lives in the URL, which carries it across the view toggle, a
 * reload and a rejected Continue.
 * @param {{ onSearch: (term: string, options: { fromHistory: boolean }) => void }} options - Runs after
 *   each change of search term; `fromHistory` when Back or Forward restored it.
 */
export function initParcelSearch({ onSearch }) {
  const form = document.getElementById('parcel-search-form')
  const input = /** @type {HTMLInputElement | null} */ (document.getElementById('parcel-search-input'))
  if (!form || !input) {
    return null
  }
  const clear = document.getElementById('parcel-search-clear')
  const empty = document.getElementById('parcel-search-empty')
  const views = document.getElementById('parcel-views')
  const status = document.getElementById('parcel-search-status')
  const rows = [...document.querySelectorAll(`#land-parcels ${PARCEL_ROW_SELECTOR}`)].map((row) => ({
    row,
    id: /** @type {HTMLInputElement | null} */ (row.querySelector('input[name="landParcels"]'))?.value ?? ''
  }))
  let term = parcelSearchTerm(input.value)
  let hasMatches = true

  const showMatches = () => {
    const count = rows.filter(({ row, id }) => {
      const matches = matchesParcelSearch(id, term)
      row.toggleAttribute(SEARCH_EXCLUDED_ATTRIBUTE, !matches)
      return matches
    }).length
    hasMatches = rows.length === 0 || count > 0
    empty?.toggleAttribute('hidden', hasMatches)
    views?.toggleAttribute('hidden', !hasMatches)
    return count
  }

  const apply = (fromHistory = false) => {
    const query = input.value.trim()
    updateUrls(query)
    const nextTerm = parcelSearchTerm(query)
    if (nextTerm === term) {
      return
    }
    term = nextTerm
    const count = showMatches()
    if (status) {
      status.textContent = term ? resultText(count) : ''
    }
    onSearch(term, { fromHistory })
  }
  const applyWhenTypingPauses = debounce(apply, PARCEL_SEARCH_DEBOUNCE_MS)
  const applyNow = (fromHistory = false) => {
    applyWhenTypingPauses.cancel()
    apply(fromHistory)
  }
  bindSearchEvents({ form, input, clear }, applyWhenTypingPauses, applyNow)

  // The browser can restore a different value than the server rendered.
  clear?.toggleAttribute('hidden', !input.value)
  showMatches()
  updateUrls(input.value.trim())

  return {
    term: () => term,
    // False while the no-match message replaces both views.
    hasMatches: () => hasMatches
  }
}

/**
 * Narrow the map to the parcels the search matches. A hidden map cannot be
 * sized or framed, so it catches up once it is shown: after the list view, or
 * after a search that matched nothing.
 * @param {import('./parcel-select-page.js').ParcelMapElement} mapEl
 * @param {() => { search: { hasMatches: () => boolean, term: () => string } | null, mapParcelIds: string[] }} read
 * @param {() => void} [resizeMap] - Sizes a map that has just been shown.
 */
export function createMapSearchFilter(mapEl, read, resizeMap = () => mapEl.resize?.()) {
  let resizePending = false
  /** @param {{ resize: boolean }} options */
  return ({ resize }) => {
    const { search, mapParcelIds } = read()
    if (search && !search.hasMatches()) {
      resizePending = true
      return
    }
    const shown = resize || resizePending
    if (shown) {
      resizePending = false
      resizeMap()
    }
    const term = search?.term()
    const ids = term ? mapParcelIds.filter((id) => matchesParcelSearch(id, term)) : null
    mapEl.filterParcels?.(ids, { animate: !shown })
  }
}
