import { formatParcelReference } from '~/src/shared/format-parcel.js'

/** @param {number} current @param {number} last */
function pageItems(current, last) {
  const pages = [...new Set([1, current - 1, current, current + 1, last])]
    .filter((page) => page >= 1 && page <= last)
    .sort((first, second) => first - second)
  return pages.flatMap((page, index) => (page - pages[index - 1] > 1 ? [null, page] : [page]))
}

/** @param {HTMLElement} list @param {HTMLInputElement | undefined} focusedInput */
export function initParcelListPagination(list, focusedInput) {
  const pagination = document.getElementById('parcel-pagination-links')
  const range = document.getElementById('parcel-range')
  if (!pagination || !range) {
    return null
  }

  const rows = [...list.querySelectorAll('.parcel-list-item')]
  const summary = document.getElementById('carried-parcel-summary')
  const form = list.closest('form')
  const pageSize = Number(pagination.dataset.pageSize)
  const lastPage = Math.ceil(rows.length / pageSize)
  const numbers = pagination.querySelector('.govuk-pagination__list')
  const items = [...pagination.querySelectorAll('.govuk-pagination__item')].filter((item) => item.querySelector('a'))
  const ellipses = [...pagination.querySelectorAll('.govuk-pagination__item--ellipsis')]
  const previous = pagination.querySelector('.govuk-pagination__prev')
  const next = pagination.querySelector('.govuk-pagination__next')
  const originalTitle = document.title
  let page = 1
  let isMap = false

  /** @param {number} number */
  const pageQuery = (number) => {
    const query = new URLSearchParams(window.location.search)
    query.set('parcelPage', String(number))
    return `?${query}`
  }

  const pageFromUrl = () => {
    const number = Number(new URLSearchParams(window.location.search).get('parcelPage'))
    return Number.isSafeInteger(number) && number >= 1 && number <= lastPage ? number : 1
  }

  const updateTitle = () => {
    const suffix = ` (page ${page} of ${lastPage})`
    const separator = originalTitle.indexOf(' | ')
    const listTitle =
      separator === -1
        ? originalTitle + suffix
        : originalTitle.slice(0, separator) + suffix + originalTitle.slice(separator)
    document.title = isMap ? originalTitle : listTitle
  }

  const updateSelection = () => {
    const references = [...list.querySelectorAll('.parcel-list-item[hidden] input:checked')]
      .map((input) => formatParcelReference(/** @type {HTMLInputElement} */ (input).value))
      .join(', ')
    const text = summary?.querySelector('span')
    if (summary && text) {
      summary.hidden = !references
      text.textContent = references
    }
  }

  /** @param {Element | null} control @param {number} number */
  const updateDirection = (control, number) => {
    control?.toggleAttribute('hidden', number < 1 || number > lastPage)
    control?.querySelector('a')?.setAttribute('href', pageQuery(number))
  }

  /** @param {number} destination */
  const renderPage = (destination) => {
    page = destination
    const first = (page - 1) * pageSize
    const end = Math.min(first + pageSize, rows.length)
    rows.forEach((row, index) => row.toggleAttribute('hidden', index < first || index >= end))
    range.textContent = `Showing ${first + 1} to ${end} of ${rows.length} parcels`
    let itemIndex = 0
    let ellipsisIndex = 0
    numbers?.replaceChildren(
      ...pageItems(page, lastPage).map((number) => {
        if (number === null) {
          return ellipses[ellipsisIndex++]
        }
        const item = items[itemIndex++]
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
    )
    updateDirection(previous, page - 1)
    updateDirection(next, page + 1)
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
    updateSelection()
    updateTitle()
  }

  pagination.addEventListener('click', (event) => {
    const anchor = event.target instanceof window.Element ? event.target.closest('a') : null
    if (!anchor || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return
    }
    event.preventDefault()
    const destination = Number(new URL(anchor.href).searchParams.get('parcelPage'))
    if (destination !== page) {
      window.history.pushState(null, '', anchor.href)
      renderPage(destination)
    }
    range.focus()
  })
  window.addEventListener('popstate', () => {
    const destination = pageFromUrl()
    if (destination !== page) {
      renderPage(destination)
      if (!isMap) {
        range.focus()
      }
    }
  })

  const focusedRow = focusedInput?.closest('.parcel-list-item')
  const initialPage = focusedRow ? Math.floor(rows.indexOf(focusedRow) / pageSize) + 1 : pageFromUrl()
  if (initialPage !== pageFromUrl()) {
    window.history.replaceState(null, '', pageQuery(initialPage))
  }
  renderPage(initialPage)
  pagination.hidden = false

  return {
    updateSelection,
    setMap(/** @type {boolean} */ active) {
      isMap = active
      updateTitle()
    }
  }
}
