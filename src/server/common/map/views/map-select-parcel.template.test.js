// @vitest-environment node
import { beforeAll, describe, it, expect } from 'vitest'
import { JSDOM } from 'jsdom'
import { compileAsync, NodePackageImporter } from 'sass-embedded'
import { PARCEL_VIEW_STORAGE_KEY } from '~/src/client/javascripts/parcel-map/parcel-view-toggle.js'
import { MAP_DEFAULT_HEIGHT } from '~/src/client/javascripts/parcel-map/config.js'
import { buildEnvironmentBannerConfig } from '~/src/config/nunjucks/context/build-environment-banner-config.js'
import { createPageRenderer } from '~/src/server/common/test-helpers/component-helpers.js'

const renderPage = createPageRenderer(import.meta.url, 'map-select-parcel.html', {
  pageTitle: 'Select a land parcel',
  formAction: '/select-land-parcel'
})

const normalise = (text) => text.replace(/\s+/g, ' ').trim()

describe('parcel view before the page modules load', () => {
  let css
  beforeAll(async () => {
    css = (
      await compileAsync('src/client/stylesheets/components/_map-select-parcel.scss', {
        loadPaths: ['src/client/stylesheets'],
        importers: [new NodePackageImporter()],
        quietDeps: true
      })
    ).css
  })

  function openPage({ preference, blockedStorage = false, javaScript = true, viewData = {} } = {}) {
    const $ = renderPage({ cspNonce: 'test-nonce', ...viewData })
    $('head').append(`<style>${css}</style>`)
    return new JSDOM($.html(), {
      url: 'https://grants.example/select-land-parcel',
      ...(javaScript ? { runScripts: 'dangerously' } : {}),
      beforeParse(window) {
        if (preference) {
          window.localStorage.setItem(PARCEL_VIEW_STORAGE_KEY, preference)
        }
        if (blockedStorage) {
          Object.defineProperty(window, 'localStorage', {
            get() {
              throw new Error('Storage blocked')
            }
          })
        }
      }
    })
  }

  it.each([undefined, 'map', 'invalid'])(
    'uses the wide map layout immediately with preference %s and deferred modules still unloaded',
    (preference) => {
      const dom = openPage({ preference })
      const { document, getComputedStyle } = dom.window
      expect(document.querySelector('.govuk-skip-link + script[nonce="test-nonce"]')).not.toBeNull()
      expect(document.body.classList.contains('map-select-parcel--map')).toBe(true)
      expect(getComputedStyle(document.querySelector('.govuk-width-container')).maxWidth).toBe('1400px')
      expect(getComputedStyle(document.getElementById('land-parcels')).display).toBe('none')
      expect(getComputedStyle(document.getElementById('parcel-map-view')).display).toBe('block')
      expect(getComputedStyle(document.getElementById('parcel-map-view')).minHeight).toBe(MAP_DEFAULT_HEIGHT)
      expect(document.getElementById('parcel-map').hasAttribute('defer-loading')).toBe(true)
      dom.window.close()
    }
  )

  it.each([{ preference: 'list' }, { javaScript: false }])('keeps the native list for %j', (options) => {
    const dom = openPage(options)
    expect(dom.window.document.body.classList.contains('map-select-parcel--map')).toBe(false)
    expect(dom.window.getComputedStyle(dom.window.document.getElementById('land-parcels')).display).not.toBe('none')
    expect(dom.window.getComputedStyle(dom.window.document.getElementById('parcel-map-view')).display).toBe('none')
    dom.window.close()
  })

  it('reserves map space on a paginated page and reveals the full list if enhancement fails', () => {
    const dom = openPage({
      preference: 'map',
      viewData: {
        parcels: [{ id: 'SD7148-9000', reference: 'SD7148 9000', area: '1 ha' }],
        parcelPagination: { pageSize: 1 }
      }
    })
    const { document, getComputedStyle } = dom.window
    const fullList = document.getElementById('land-parcels')
    const map = document.getElementById('parcel-map-view')
    expect(getComputedStyle(fullList).display).toBe('none')
    expect(getComputedStyle(map).minHeight).toBe(MAP_DEFAULT_HEIGHT)

    dom.window.dispatchEvent(new dom.window.Event('load'))

    expect(getComputedStyle(fullList).display).not.toBe('none')
    expect(getComputedStyle(map).display).toBe('none')
    dom.window.close()
  })

  it('shows only matching parcels without JavaScript, keeping excluded selections in the submission', () => {
    const dom = openPage({
      javaScript: false,
      viewData: {
        parcels: [
          { id: 'SO3757-3184', reference: 'SO3757 3184', area: '1 ha' },
          { id: 'SD6351-8781', reference: 'SD6351 8781', area: '2 ha', excluded: true }
        ],
        selectedParcelIds: ['SD6351-8781'],
        parcelRange: { first: 1, last: 1, total: 1 },
        parcelSearch: { query: 'so3757', action: '/select-land-parcel', clearHref: '/select-land-parcel' }
      }
    })
    const { document, getComputedStyle, FormData } = dom.window
    const rows = [...document.querySelectorAll('.parcel-list-item')]
    expect(rows.map((row) => getComputedStyle(row).display !== 'none')).toEqual([true, false])
    expect(normalise(document.getElementById('parcel-range').textContent)).toBe('Showing 1 to 1 of 1 parcels')
    expect(getComputedStyle(document.getElementById('parcel-search-clear')).display).not.toBe('none')
    expect(new FormData(document.getElementById('parcel-select-form')).getAll('landParcels')).toEqual(['SD6351-8781'])
    dom.window.close()
  })

  it('matches the default map preference when storage is blocked', () => {
    const dom = openPage({ blockedStorage: true })
    expect(dom.window.document.body.classList.contains('map-select-parcel--map')).toBe(true)
    dom.window.close()
  })

  it.each([false, true])('restores the native list on module failure only (enhanced=%s)', (enhanced) => {
    const dom = openPage()
    dom.window.document.getElementById('parcel-view-toggle-container').hidden = !enhanced
    dom.window.dispatchEvent(new dom.window.Event('load'))
    expect(dom.window.document.body.classList.contains('map-select-parcel--map')).toBe(enhanced)
    if (!enhanced) {
      expect(dom.window.getComputedStyle(dom.window.document.getElementById('land-parcels')).display).not.toBe('none')
      expect(dom.window.getComputedStyle(dom.window.document.getElementById('parcel-map-view')).display).toBe('none')
    }
    dom.window.close()
  })
})

describe('map-select-parcel.html', () => {
  describe('land parcel search', () => {
    const parcelSearch = { query: '', action: '/select-land-parcel', clearHref: '/select-land-parcel' }

    it('renders a GET search above both views, outside the selection form', () => {
      const $ = renderPage({ parcelSearch })
      const form = $('#parcel-search-form')
      expect(form.attr('method')).toBe('get')
      expect(form.attr('action')).toBe('/select-land-parcel')
      expect(form.attr('role')).toBe('search')
      expect(form.closest('#parcel-select-form')).toHaveLength(0)
      expect(normalise($('label[for="parcel-search-input"]').text())).toBe('Search by land parcel reference')
      expect($('#parcel-search-input').attr('name')).toBe('parcelSearch')
      expect($('#parcel-search-input').attr('aria-describedby')).toBe('parcel-search-hint')
      expect(normalise($('#parcel-search-hint').text())).toBe('For example PF 2617 0561 or 0561')
      expect(normalise(form.find('button[type=submit]').text())).toBe('Search')
      expect($('#parcel-search-clear').attr('hidden')).toBeDefined()
      expect($('#parcel-search-empty').attr('hidden')).toBeDefined()
      expect($('#parcel-views').attr('hidden')).toBeUndefined()
      expect($('[name="origin"]')).toHaveLength(0)
      const order = $('#parcel-search-form, #land-parcels, #parcel-map-view')
        .toArray()
        .map((element) => element.attribs.id)
      expect(order).toEqual(['parcel-search-form', 'land-parcels', 'parcel-map-view'])
    })

    it('keeps the query, the clear link and the confirmation-page origin', () => {
      const $ = renderPage({
        parcelSearch: {
          ...parcelSearch,
          query: 'so3757',
          origin: 'confirm-land-and-actions',
          clearHref: '/select-land-parcel?origin=confirm-land-and-actions'
        }
      })
      expect($('#parcel-search-input').val()).toBe('so3757')
      const clear = $('#parcel-search-clear')
      expect(clear.attr('hidden')).toBeUndefined()
      expect(clear.attr('href')).toBe('/select-land-parcel?origin=confirm-land-and-actions')
      expect(normalise(clear.text())).toBe('Clear search')
      expect($('#parcel-search-form [name="origin"]').val()).toBe('confirm-land-and-actions')
    })

    it('replaces both views with the no-match message, keeping the total in the sidebar', () => {
      const $ = renderPage({
        parcels: [{ id: 'SO3757-3184', reference: 'SO3757 3184', area: '1 ha', excluded: true }],
        parcelRange: { first: 0, last: 0, total: 0 },
        parcelSearch: { ...parcelSearch, query: 'INVALID999', noMatches: true }
      })
      const empty = $('#parcel-search-empty')
      expect(empty.attr('hidden')).toBeUndefined()
      expect(normalise(empty.find('p').first().text())).toBe('No matching land parcels')
      expect(empty.find('a').attr('href')).toBe('/select-land-parcel')
      expect(normalise(empty.find('a').text())).toBe('Clear your search')
      expect($('#parcel-views').attr('hidden')).toBeDefined()
      expect($('#parcel-views #land-parcels, #parcel-views #parcel-map-view')).toHaveLength(2)
      expect($('#parcel-range').attr('hidden')).toBeDefined()
      expect($('.parcel-list-item').attr('data-search-excluded')).toBeDefined()
      expect(normalise($('#parcel-map-total-count').text())).toBe('1')
    })

    it('lists selected parcels the search hides outside the hidden views', () => {
      const $ = renderPage({
        parcels: [
          { id: 'SD6351-8781', reference: 'SD6351 8781', area: '1 ha', excluded: true },
          { id: 'SO3757-3184', reference: 'SO3757 3184', area: '1 ha', excluded: true },
          { id: 'SO3757-3185', reference: 'SO3757 3185', area: '1 ha', excluded: true }
        ],
        selectedParcelIds: ['SO3757-3185', 'SD6351-8781'],
        parcelRange: { first: 0, last: 0, total: 0 },
        parcelSearch: { ...parcelSearch, query: 'INVALID999', noMatches: true }
      })
      const summary = $('#hidden-parcel-selection')
      expect(summary.attr('hidden')).toBeUndefined()
      expect(summary.closest('#parcel-views')).toHaveLength(0)
      expect(normalise(summary.text())).toBe('Selected but not shown: SD6351 8781, SO3757 3185')
    })

    it('hides the selection summary when every selected parcel is shown', () => {
      const $ = renderPage({
        parcels: [{ id: 'SO3757-3184', reference: 'SO3757 3184', area: '1 ha' }],
        selectedParcelIds: ['SO3757-3184']
      })
      expect($('#hidden-parcel-selection').attr('hidden')).toBeDefined()
    })
  })

  it('shows the range and hides pagination on a single page', () => {
    const $ = renderPage({ parcelRange: { first: 1, last: 8, total: 8 } })
    expect(normalise($('#land-parcels').text())).toContain('Showing 1 to 8 of 8 parcels')
    expect($('.govuk-pagination')).toHaveLength(0)
    expect($('#land-parcels [autofocus]')).toHaveLength(0)
  })

  it('omits the range when there are no parcels', () => {
    const $ = renderPage({ parcels: [], parcelRange: { first: 0, last: 0, total: 0 } })
    expect($('#land-parcels').text()).not.toContain('Showing')
  })

  it.each([false, true])('keeps the full list usable without the page module (JavaScript enabled=%s)', (javaScript) => {
    const first = { id: 'SD7148-9000', reference: 'SD7148 9000', area: '1 ha' }
    const second = { id: 'SD7148-9020', reference: 'SD7148 9020', area: '2 ha' }
    const $ = renderPage({
      parcels: [first, second],
      parcelRange: { first: 1, last: 2, total: 2 },
      selectedParcelIds: [first.id, second.id],
      parcelPagination: { pageSize: 1 },
      multiSelect: true
    })
    const dom = new JSDOM($.html(), javaScript ? { runScripts: 'dangerously' } : {})
    if (javaScript) {
      dom.window.dispatchEvent(new dom.window.Event('load'))
    }
    const { document, FormData } = dom.window
    const form = document.getElementById('parcel-select-form')
    const fullList = document.getElementById('land-parcels')
    expect(document.body.classList.contains('map-select-parcel--map')).toBe(false)
    expect(fullList.hidden).toBe(false)
    expect(normalise(fullList.textContent)).toContain('Showing 1 to 2 of 2 parcels')
    expect(fullList.querySelectorAll('.parcel-list-item')).toHaveLength(2)
    expect(fullList.querySelector('#parcel-pagination-links').hidden).toBe(true)
    expect(form.querySelectorAll('button[type=submit]')).toHaveLength(1)
    expect(document.title).not.toContain('(page 2 of 2)')
    expect(new FormData(form).getAll('landParcels')).toEqual([first.id, second.id])

    fullList.querySelector('input[name=landParcels]').checked = false
    const data = new FormData(form)
    expect(data.getAll('landParcels')).toEqual([second.id])
    dom.window.close()
  })

  it('renders the banner once between the skip link and the map bootstrap', () => {
    const $ = renderPage({ environmentBanner: buildEnvironmentBannerConfig('local') })
    const $banner = $('[data-testid="environment-banner"]')

    expect($banner).toHaveLength(1)
    expect($banner.prev().is('.govuk-skip-link')).toBe(true)
    expect($banner.next('script').text()).toContain('grants-ui-parcel-view')
  })

  it('uses the DAL business name in both the account bar and parcel sidebar', () => {
    const $ = renderPage({
      accountBar: { organisationName: 'DAL Farm', name: 'Jane Test', sbi: '800000001' },
      auth: { organisationName: 'Defra ID Farm', name: 'Defra ID User' }
    })

    expect($('#parcel-map-totals caption').text().trim()).toBe('DAL Farm')
    expect($('.defra-account-bar').text()).toContain('DAL Farm')
    expect($.root().text()).not.toContain('Defra ID Farm')
  })

  it('shows a list-only hint without JavaScript, with map wording hidden until enhancement', () => {
    const $ = renderPage()
    const hint = $('#parcel-selection-hint').clone()
    expect(hint.find('#parcel-selection-map-hint').attr('hidden')).toBeDefined()
    hint.find('[hidden]').remove()
    expect(normalise(hint.text())).toBe('Select a parcel from the list of your parcels.')
  })

  it('exposes the map as a named group for assistive technology', () => {
    const map = renderPage()('#parcel-map')
    expect(map.attr('role')).toBe('group')
    expect(map.attr('aria-label')).toBe('Land parcel selection map')
  })

  it('renders a real parcel-page link for switching views without submitting the form', () => {
    const $ = renderPage({ formAction: '/test-grant/select-land-parcel?origin=confirm-land-and-actions' })
    expect($('#parcel-view-toggle').attr('href')).toBe('/test-grant/select-land-parcel?origin=confirm-land-and-actions')
    expect($('#parcel-view-toggle').is('a')).toBe(true)
  })

  it('constrains the parcel guidance inset to the same responsive grid column as the radio list', () => {
    const $ = renderPage()
    const inset = $('.parcel-selection-main > .govuk-inset-text')
    const listColumn = $('#land-parcels').closest('.parcel-selection-main')

    expect(inset).toHaveLength(1)
    expect(normalise(inset.text())).toBe(
      'You need to add each parcel individually. You can select actions and supplements for each parcel when you continue through the service.'
    )
    expect(inset.parent().attr('class')).toBe(listColumn.attr('class'))
    expect(inset.parent().parent().hasClass('govuk-grid-row')).toBe(true)
  })

  it('keeps the requirements notice hidden until requirements are available', () => {
    const $ = renderPage()
    const row = $('#selected-parcel-requirements-row')
    expect(row.attr('hidden')).toBeDefined()
    expect(row.find('dt').text()).toBe('Requirements')
    expect($('#selected-parcel-requirements-intro').text()).toBe('')
    expect($('#selected-parcel-requirements-list li')).toHaveLength(0)
  })

  it('keeps the live notice outside the hidden requirements row', () => {
    const $ = renderPage()
    const status = $('output#selected-parcel-requirements-status')
    expect(status).toHaveLength(1)
    expect(status.closest('#selected-parcel-details')).toHaveLength(1)
    expect(status.closest('#selected-parcel-requirements-row')).toHaveLength(0)
  })

  it('passes enabled action codes to the map without adding an action-code content block', () => {
    const $ = renderPage({ enabledLandActions: ['CLIG3', 'CSAM3'] })

    expect($('#parcel-map').attr('data-enabled-land-actions')).toBe('CLIG3,CSAM3')
    expect($('[data-enabled-land-actions]').not('#parcel-map')).toHaveLength(0)
  })

  it('renders the no-actions message hidden initially', () => {
    const $ = renderPage()
    const message = $('#summary-parcel-no-actions')

    expect(message.attr('hidden')).toBe('hidden')
    expect(normalise(message.text())).toBe(
      'There are no actions available for this land parcel. Select another land parcel to continue.'
    )
  })

  it('uses the available actions row layout for the list loading message', () => {
    const $ = renderPage({ parcels: [{ id: 'SO3757-3184', reference: 'SO3757 3184', area: '12.3456 ha' }] })
    const status = $('[data-parcel-details-status]')
    expect(status.hasClass('govuk-summary-list__row')).toBe(true)
    expect(status.closest('dl.govuk-summary-list').hasClass('govuk-!-font-size-16')).toBe(true)
    expect(status.children('dt').hasClass('govuk-summary-list__key')).toBe(true)
    expect(status.children('dd').hasClass('govuk-summary-list__value')).toBe(true)
    expect(status.attr('hidden')).toBeDefined()
  })

  it('renders Cancel only when a cancel href is provided', () => {
    const standardPage = renderPage()
    const returnPage = renderPage({ cancelHref: '/test-grant/confirm-land-and-actions' })

    expect(standardPage('main a').filter((_, link) => normalise(standardPage(link).text()) === 'Cancel')).toHaveLength(
      0
    )
    const cancel = returnPage('main a').filter((_, link) => normalise(returnPage(link).text()) === 'Cancel')
    expect(cancel).toHaveLength(1)
    expect(cancel.attr('href')).toBe('/test-grant/confirm-land-and-actions')
  })

  it('server-renders a usable text list and totals with extra details hidden without JavaScript', () => {
    const $ = renderPage({
      parcels: [
        {
          id: 'SO3757-3184',
          reference: 'SO3757 3184',
          area: '38.7654 ha',
          areaHa: 38.7654,
          added: true
        }
      ],
      selectedParcelIds: ['SO3757-3184'],
      totalArea: '38.7654'
    })
    const input = $('#land-parcels input')
    expect(input.attr('type')).toBe('radio')
    expect(input.attr('name')).toBe('landParcels')
    expect(input.attr('checked')).toBeDefined()
    expect(input.attr('disabled')).toBeUndefined()
    const label = $(`label[for="${input.attr('id')}"]`)
    expect(label.find(`#${input.attr('id')}-reference`).text()).toBe('SO3757 3184')
    expect(normalise(label.find(`#${input.attr('id')}-hint`).text())).toContain('Total area: 38.7654 ha')
    expect(input.attr('aria-labelledby')).toBe(`${input.attr('id')}-reference`)
    const firstDetailsRow = $('[data-parcel-details] .govuk-summary-list__row').first()
    expect(normalise(firstDetailsRow.find('dt').text())).toBe('Total area')
    expect(normalise(firstDetailsRow.find('dd').text())).toBe('38.7654 ha')
    expect(firstDetailsRow.attr('hidden')).toBeUndefined()
    expect($('#land-parcels').attr('hidden')).toBeUndefined()
    expect($('[data-parcel-details]').attr('hidden')).toBeDefined()
    expect($('[data-parcel-actions-row]').attr('hidden')).toBeDefined()
    expect($('[data-parcel-requirements-row]').attr('hidden')).toBeDefined()
    expect($('[data-parcel-action-count]').text()).toBe('')
    expect($('#land-parcels noscript')).toHaveLength(0)
    expect(normalise($('#land-parcels').text())).toContain('Added to application')
    expect($('#land-parcels').text()).not.toContain('Land covers')
    expect(normalise($('#parcel-map-total-count').text())).toBe('1')
    expect(normalise($('#parcel-map-total-area').text())).toBe('38.7654')
    expect($('#parcel-map-view').attr('hidden')).toBeDefined()
    expect($('#parcel-view-toggle-container').attr('hidden')).toBeDefined()
    expect($('#selected-parcels-inputs input').attr('disabled')).toBeDefined()
  })

  it('omits the saved-action tag when parcel details are disabled for multi-select', () => {
    const $ = renderPage({
      multiSelect: true,
      showParcelDetails: false,
      parcels: [{ id: 'SO3757-3184', reference: 'SO3757 3184', area: '38.7654 ha', added: true }],
      selectedParcelIds: []
    })

    expect($('#land-parcel-1').attr('type')).toBe('checkbox')
    expect($('#land-parcel-1').attr('checked')).toBeUndefined()
    expect($('#land-parcels').text()).not.toContain('Added to application')
  })

  it('describes parcels only by their hints before JavaScript reveals their details', () => {
    const $ = renderPage({
      parcels: ['SO3757-3184', 'SO3757-3185'].map((id) => ({ id, reference: id.replace('-', ' '), area: '1.0000 ha' })),
      selectedParcelIds: ['SO3757-3185']
    })
    expect($('#land-parcel-1').attr('aria-describedby')).toBe('land-parcel-1-hint')
    expect($('#land-parcel-2').attr('aria-describedby')).toBe('land-parcel-2-hint')
    expect($('[data-parcel-details][hidden]')).toHaveLength(2)
  })

  it.each([
    [false, 'radio', 'govuk-radios', 'Select a parcel from the list of your parcels.', 1],
    [true, 'checkbox', 'govuk-checkboxes', 'Select one or more parcels from the list of your parcels.', 0]
  ])(
    'renders multiSelect=%s as %s controls with matching guidance',
    (multiSelect, type, controlClass, hint, insets) => {
      const $ = renderPage({
        multiSelect,
        parcels: [{ id: 'SO3757-3184', reference: 'SO3757 3184', area: '1.0000 ha' }]
      })
      const input = $('#land-parcels input')
      expect(input.attr('type')).toBe(type)
      expect(input.hasClass(`${controlClass}__input`)).toBe(true)
      expect(input.parent().hasClass(`${controlClass}__item`)).toBe(true)
      expect($(`label[for="${input.attr('id')}"]`).hasClass(`${controlClass}__label`)).toBe(true)
      expect($(`#land-parcels > .${controlClass}`)).toHaveLength(1)
      const hintEl = $('#parcel-selection-hint').clone()
      hintEl.find('[hidden]').remove()
      expect(normalise(hintEl.text())).toBe(hint)
      expect($('.parcel-selection-main > .govuk-inset-text')).toHaveLength(insets)
    }
  )

  describe('field-level error rendering', () => {
    it('renders without error classes, error message or aria-describedby when there are no errors', () => {
      const $ = renderPage()

      expect($('.govuk-error-summary')).toHaveLength(0)
      expect($('.govuk-form-group--error')).toHaveLength(0)
      expect($('.govuk-error-message')).toHaveLength(0)
      expect($('#parcel-map').attr('aria-describedby')).toBeUndefined()
    })

    it('renders field-level error and associates with parcel-map when text error is provided', () => {
      const errorText = 'Select a land parcel before you continue.'
      const $ = renderPage({
        errors: [{ text: errorText, href: '#land-parcels' }]
      })

      const summary = $('.govuk-error-summary')
      expect(summary).toHaveLength(1)
      expect(normalise(summary.find('a').text())).toBe(errorText)
      expect(summary.find('a').attr('href')).toBe('#land-parcels')

      const formGroup = $('#parcel-map').closest('.govuk-form-group')
      expect(formGroup.hasClass('govuk-form-group--error')).toBe(true)

      const errorMessage = formGroup.find('.govuk-error-message')
      expect(errorMessage).toHaveLength(1)
      expect(errorMessage.attr('id')).toBe('parcel-map-error')
      expect(normalise(errorMessage.text())).toContain(errorText)

      expect($('#parcel-map').attr('aria-describedby')).toBe('parcel-map-error')
      expect($('#land-parcels').attr('aria-describedby')).toBe('parcel-selection-hint parcel-map-error')
    })

    it('renders field-level errors and associates all error IDs with parcel-map when multiple HTML errors are provided', () => {
      const errorHtml1 =
        'There are no actions available for parcel SD7148 9160. Select another land parcel to continue.'
      const errorHtml2 =
        'There are no actions available for parcel SD7148 9161. Select another land parcel to continue.'
      const $ = renderPage({
        errors: [
          { html: errorHtml1, href: '#land-parcels' },
          { html: errorHtml2, href: '#land-parcels' }
        ]
      })

      const summary = $('.govuk-error-summary')
      expect(summary).toHaveLength(1)
      expect(summary.find('a')).toHaveLength(2)

      const formGroup = $('#parcel-map').closest('.govuk-form-group')
      expect(formGroup.hasClass('govuk-form-group--error')).toBe(true)

      const errorMessages = formGroup.find('.govuk-error-message')
      expect(errorMessages).toHaveLength(2)
      expect(errorMessages.eq(0).attr('id')).toBe('parcel-map-error')
      expect(errorMessages.eq(0).html()).toContain(errorHtml1)
      expect(errorMessages.eq(1).attr('id')).toBe('parcel-map-error-2')
      expect(errorMessages.eq(1).html()).toContain(errorHtml2)

      expect($('#parcel-map').attr('aria-describedby')).toBe('parcel-map-error parcel-map-error-2')
    })
  })
})
