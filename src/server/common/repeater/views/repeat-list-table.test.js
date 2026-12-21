import { createPageRenderer } from '../../test-helpers/component-helpers.js'

const translations = {
  'errors.title': 'There is a problem',
  'pages.repeater.addAnother': 'Add another',
  'pages.repeater.continue': 'Continue'
}
const linkClasses = 'govuk-link--no-visited-state'
const normalise = (text) => text.replace(/\s+/g, ' ').trim()

const render = createPageRenderer(import.meta.url, 'repeat-list-table.html', {
  t: (key) => translations[key],
  evaluate: (text) => text,
  pageTitle: 'Other businesses you are sharing water with',
  sectionTitle: 'About your project',
  showTitle: true,
  listTable: {
    intro:
      '<p class="govuk-body">Add information about a business you are sharing water with.</p>' +
      '<ul class="govuk-list govuk-list--bullet"><li>the business name</li><li>its postcode</li></ul>',
    addText: 'Add a business',
    headings: ['Business name', 'Postcode'],
    rows: [
      {
        id: 'item-1',
        cells: [{ text: 'East Farm Ltd' }, { text: 'LS8 1AA' }],
        actions: [
          { text: 'Change', href: '/grant/businesses/1', classes: linkClasses, visuallyHiddenText: 'Business 1' },
          {
            text: 'Remove',
            href: '/grant/businesses/1/confirm-delete',
            classes: linkClasses,
            visuallyHiddenText: 'Business 1'
          }
        ]
      },
      {
        id: 'item-2',
        cells: [{ html: 'West &amp; Sons' }, { text: 'WF1 2BB' }],
        actions: [
          { text: 'Change', href: '/grant/businesses/2', classes: linkClasses, visuallyHiddenText: 'Business 2' }
        ]
      }
    ]
  }
})

describe('repeat-list-table.html', () => {
  it('shows the caption, heading and intro above the add button, table and Continue', () => {
    const $ = render()

    expect($('#section-title').text().trim()).toBe('About your project')
    expect($('h1').text().trim()).toBe('Other businesses you are sharing water with')
    expect($('h1').nextAll('p.govuk-body').first().text()).toBe(
      'Add information about a business you are sharing water with.'
    )
    expect(
      $('h1')
        .nextAll('ul.govuk-list--bullet')
        .find('li')
        .map((_, item) => $(item).text())
        .get()
    ).toEqual(['the business name', 'its postcode'])
    expect(
      $('form')
        .find('button, table')
        .map((_, element) => (element.tagName === 'table' ? 'table' : $(element).text().trim()))
        .get()
    ).toEqual(['Add a business', 'table', 'Continue'])
    expect($('button[value="add-another"]').hasClass('govuk-button--secondary')).toBe(true)
    expect($('button[value="continue"]').hasClass('govuk-button--secondary')).toBe(false)
    expect($('input[name="crumb"]').val()).toBe('test-crumb')
  })

  it('shows a header row and one row per item, with the first column as the row header', () => {
    const $ = render()

    expect(
      $('thead th')
        .map((_, heading) => $(heading).text().trim())
        .get()
    ).toEqual(['Business name', 'Postcode', 'Actions'])
    expect(
      $('tbody tr')
        .map((_, row) => $(row).attr('id'))
        .get()
    ).toEqual(['item-1', 'item-2'])
    expect($('#item-1 th[scope="row"]').text().trim()).toBe('East Farm Ltd')
    expect($('#item-1 td').first().text().trim()).toBe('LS8 1AA')
    expect(normalise($('#item-2 th[scope="row"]').text())).toBe('West & Sons')
    expect($('table .govuk-tag')).toHaveLength(0)
  })

  it('names each Change and Remove link after its item', () => {
    const $ = render()

    expect(
      $('#item-1 a')
        .map((_, link) => [[normalise($(link).text()), $(link).attr('href')]])
        .get()
    ).toEqual([
      ['Change Business 1', '/grant/businesses/1'],
      ['Remove Business 1', '/grant/businesses/1/confirm-delete']
    ])
    expect($('#item-2 a')).toHaveLength(1)
  })

  it('uses the standard add label when none is configured and omits a missing intro', () => {
    const $ = render({ listTable: { headings: ['Business name'], rows: [] } })

    expect($('button[value="add-another"]').text().trim()).toBe('Add another')
    expect($('h1').nextAll('p.govuk-body')).toHaveLength(0)
  })

  it('uses the standard add and Continue labels when the configured ones are empty', () => {
    const $ = render({ listTable: { headings: ['Business name'], rows: [], addText: '', continueText: '' } })

    expect($('button[value="add-another"]').text().trim()).toBe('Add another')
    expect($('button[value="continue"]').text().trim()).toBe('Continue')
  })

  it('uses the configured Continue label', () => {
    const $ = render({ listTable: { headings: ['Business name'], rows: [], continueText: 'Save and continue' } })

    expect($('button[value="continue"]').text().trim()).toBe('Save and continue')
  })

  it('captions the table for screen readers only when given a caption', () => {
    const rows = [{ id: 'item-1', cells: [{ text: 'East Farm Ltd' }], actions: [] }]
    const $ = render({ listTable: { headings: ['Business name'], rows, caption: 'You have added 1 business' } })

    expect($('caption.govuk-visually-hidden').text().trim()).toBe('You have added 1 business')
    expect(render()('caption')).toHaveLength(0)
  })

  it('shows the empty message in place of the table, with the same buttons, when there are no items', () => {
    const $ = render({
      listTable: { headings: ['Business name'], rows: [], emptyText: 'You have not added any businesses' }
    })

    expect($('table')).toHaveLength(0)
    expect($('form p.govuk-hint').text()).toBe('You have not added any businesses')
    expect($('form button')).toHaveLength(2)
    expect($('button[value="add-another"]').hasClass('govuk-button--secondary')).toBe(true)
    expect($('button[value="continue"]').hasClass('govuk-button--secondary')).toBe(false)
  })

  it('shows the maximum message in place of the add button, above the table, when the list is full', () => {
    const rows = [{ id: 'item-1', cells: [{ text: 'East Farm Ltd' }], actions: [] }]
    const $ = render({
      listTable: { headings: ['Business name'], rows, isFull: true, maxText: 'You cannot add any more businesses' }
    })

    expect($('button[value="add-another"]')).toHaveLength(0)
    expect($('form .govuk-inset-text').text().trim()).toBe('You cannot add any more businesses')
    expect($('form .govuk-inset-text').next().is('table')).toBe(true)
  })

  it('shows no maximum message while more items can be added', () => {
    expect(render()('.govuk-inset-text')).toHaveLength(0)
  })

  it('links an error to the row it is about', () => {
    const $ = render({ errors: [{ text: 'Complete or remove business 2', href: '#item-2' }] })

    const link = $('.govuk-error-summary a')
    expect(link.text().trim()).toBe('Complete or remove business 2')
    expect($(link.attr('href'))).toHaveLength(1)
  })
})
