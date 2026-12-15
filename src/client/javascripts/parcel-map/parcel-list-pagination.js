import { formatParcelReference } from '~/src/shared/format-parcel.js'

const PARCEL_PAGE_QUERY_PARAM = 'parcelPage'
const PARCEL_ROW_SELECTOR = '.parcel-list-item'
const SEARCH_EXCLUDED_ATTRIBUTE = 'data-search-excluded'

/**
 * The list rows the current search shows.
 * @param {HTMLElement} list
 */
export const matchingParcelRows = (list) =>
  [...list.querySelectorAll(PARCEL_ROW_SELECTOR)].filter((row) => !row.hasAttribute(SEARCH_EXCLUDED_ATTRIBUTE))

/**
 * @param {HTMLElement | null} range
 * @param {number} first
 * @param {number} last
 * @param {number} total
 */
export function renderParcelRange(range, first, last, total) {
  if (range) {
    range.hidden = total === 0
    range.textContent = `Showing ${first} to ${last} of ${total} parcels`
  }
}

/** @param {number} current @param {number} last */
function pageItems(current, last) {
  const pages = [...new Set([1, current - 1, current, current + 1, last])]
    .filter((page) => page >= 1 && page <= last)
    .sort((first, second) => first - second)
  return pages.flatMap((page, index) => (page - pages[index - 1] > 1 ? [null, page] : [page]))
}

/** @param {number} number */
function pageQuery(number) {
  const query = new URLSearchParams(window.location.search)
  query.set(PARCEL_PAGE_QUERY_PARAM, String(number))
  return `?${query}`
}

/** @param {number} lastPage @param {number} defaultPage */
function pageFromUrl(lastPage, defaultPage) {
  const value = new URLSearchParams(window.location.search).get(PARCEL_PAGE_QUERY_PARAM)
  if (value === null) {
    return defaultPage
  }
  const number = Number(value)
  return Number.isSafeInteger(number) && number >= 1 && number <= lastPage ? number : 1
}

/** @param {Element | null} control @param {number} number @param {number} lastPage */
function updateDirection(control, number, lastPage) {
  control?.toggleAttribute('hidden', number < 1 || number > lastPage)
  control?.querySelector('a')?.setAttribute('href', pageQuery(number))
}

/** @param {HTMLElement} pagination */
function createPaginationControls(pagination) {
  const numbers = pagination.querySelector('.govuk-pagination__list')
  const items = [...pagination.querySelectorAll('.govuk-pagination__item')].filter((item) => item.querySelector('a'))
  const ellipses = [...pagination.querySelectorAll('.govuk-pagination__item--ellipsis')]
  const previous = pagination.querySelector('.govuk-pagination__prev')
  const next = pagination.querySelector('.govuk-pagination__next')

  return (/** @type {number} */ page, /** @type {number} */ lastPage) => {
    let itemIndex = 0
    let ellipsisIndex = 0
    const controls = pageItems(page, lastPage).map((number) => {
      if (number === null) {
        const ellipsis = ellipses[ellipsisIndex]
        ellipsisIndex += 1
        return ellipsis
      }
      const item = items[itemIndex]
      itemIndex += 1
      const anchor = item.querySelector('a')
      item.classList.toggle('govuk-pagination__item--current', number === page)
      if (anchor) {
        anchor.href = pageQuery(number)
        anchor.textContent = String(number)
        anchor.setAttribute('aria-label', `Page ${number}`)
        if (number === page) {
          anchor.setAttribute('aria-current', 'page')
        } else {
          anchor.removeAttribute('aria-current')
        }
      }
      return item
    })
    numbers?.replaceChildren(...controls)
    updateDirection(previous, page - 1, lastPage)
    updateDirection(next, page + 1, lastPage)
  }
}

/** @param {HTMLFormElement | null} form @param {number} page */
function updateFormAction(form, page) {
  if (form) {
    const action = new URL(form.action)
    const query = new URLSearchParams(pageQuery(page))
    for (const [key, value] of action.searchParams) {
      if (!query.has(key)) {
        query.set(key, value)
      }
    }
    action.search = query.toString()
    form.action = action.href
  }
}

/** @param {string} originalTitle @param {number} page @param {number} lastPage @param {boolean} isMap */
function updatePageTitle(originalTitle, page, lastPage, isMap) {
  if (isMap || lastPage <= 1) {
    document.title = originalTitle
    return
  }
  const suffix = ` (page ${page} of ${lastPage})`
  const separator = originalTitle.indexOf(' | ')
  const listTitle =
    separator === -1
      ? originalTitle + suffix
      : originalTitle.slice(0, separator) + suffix + originalTitle.slice(separator)
  document.title = listTitle
}

/** @param {number | null} page - null for the map view, which has no page. */
function replaceUrlPage(page) {
  const url = new URL(window.location.href)
  if (page === null) {
    url.searchParams.delete(PARCEL_PAGE_QUERY_PARAM)
  } else {
    url.searchParams.set(PARCEL_PAGE_QUERY_PARAM, String(page))
  }
  if (url.href !== window.location.href) {
    window.history.replaceState(window.history.state, '', url)
  }
}

/** @param {number} rowCount @param {number} pageSize */
const pageCount = (rowCount, pageSize) => Math.max(1, Math.ceil(rowCount / pageSize))

/** @param {HTMLElement} list */
function updateSelectionSummary(list) {
  const summary = document.getElementById('carried-parcel-summary')
  const text = summary?.querySelector('span')
  if (summary && text) {
    const references = [...list.querySelectorAll(`${PARCEL_ROW_SELECTOR}[hidden] input:checked`)]
      .map((input) => formatParcelReference(/** @type {HTMLInputElement} */ (input).value))
      .join(', ')
    summary.hidden = !references
    text.textContent = references
  }
}

/** @param {HTMLElement} list @param {HTMLInputElement | undefined} focusedInput */
export function initParcelListPagination(list, focusedInput) {
  const pagination = document.getElementById('parcel-pagination-links')
  const range = document.getElementById('parcel-range')
  if (!pagination || !range) {
    return null
  }

  const allRows = [...list.querySelectorAll(PARCEL_ROW_SELECTOR)]
  let rows = matchingParcelRows(list)
  const form = list.closest('form')
  const pageSize = Number(pagination.dataset.pageSize)
  let lastPage = pageCount(rows.length, pageSize)
  /** @param {Element | null | undefined} row */
  const pageOf = (row) => (row && rows.includes(row) ? Math.floor(rows.indexOf(row) / pageSize) + 1 : 1)
  const defaultPage = pageOf(list.querySelector('input[name="landParcels"]:checked')?.closest(PARCEL_ROW_SELECTOR))
  const originalTitle = document.title
  const renderControls = createPaginationControls(pagination)
  let page = 1
  let isMap = false
  const updateSelection = () => updateSelectionSummary(list)
  const updateTitle = () => updatePageTitle(originalTitle, page, lastPage, isMap)

  /** @param {number} destination */
  const renderPage = (destination) => {
    page = destination
    const first = (page - 1) * pageSize
    const end = Math.min(first + pageSize, rows.length)
    const shown = new Set(rows.slice(first, end))
    // Excluded rows are hidden too, so a selection they hold shows as carried.
    allRows.forEach((row) => row.toggleAttribute('hidden', !shown.has(row)))
    renderParcelRange(range, first + 1, end, rows.length)
    pagination.hidden = lastPage <= 1
    renderControls(page, lastPage)
    updateFormAction(form, page)
    updateSelection()
    updateTitle()
  }

  pagination.addEventListener('click', (event) => {
    const anchor = event.target instanceof window.Element ? event.target.closest('a') : null
    if (!anchor || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return
    }
    event.preventDefault()
    const destination = Number(new URL(anchor.href).searchParams.get(PARCEL_PAGE_QUERY_PARAM))
    if (destination !== page) {
      window.history.pushState(null, '', anchor.href)
      renderPage(destination)
    }
    range.focus()
  })
  window.addEventListener('popstate', () => {
    const destination = pageFromUrl(lastPage, defaultPage)
    if (destination !== page) {
      renderPage(destination)
      if (!isMap) {
        range.focus()
      }
    }
  })

  const focusedRow = focusedInput?.closest(PARCEL_ROW_SELECTOR)
  const urlPage = pageFromUrl(lastPage, defaultPage)
  const initialPage = focusedRow ? pageOf(focusedRow) : urlPage
  if (focusedRow && initialPage !== urlPage) {
    window.history.replaceState(null, '', pageQuery(initialPage))
  }
  renderPage(initialPage)

  return {
    updateSelection,
    setMap(/** @type {boolean} */ active) {
      if (active !== isMap) {
        replaceUrlPage(active ? null : page)
      }
      isMap = active
      updateTitle()
    },
    /**
     * A new search starts again from its first page. A search restored by Back
     * or Forward keeps the page its history entry records.
     * @param {{ fromHistory?: boolean }} [options]
     */
    refresh({ fromHistory = false } = {}) {
      rows = matchingParcelRows(list)
      lastPage = pageCount(rows.length, pageSize)
      renderPage(fromHistory ? pageFromUrl(lastPage, 1) : 1)
      if (!isMap && !fromHistory) {
        replaceUrlPage(page)
      }
    }
  }
}
