import { createPageRenderer } from '../../test-helpers/component-helpers.js'

const render = createPageRenderer(import.meta.url, 'repeat-item-last-page.html', {
  t: (key) => key,
  evaluate: (text) => text,
  pageTitle: 'Land East Farm Ltd will irrigate',
  showTitle: true,
  components: [],
  submitButtonText: 'Save and continue'
})
const buttons = ($) =>
  $('form .govuk-button-group button')
    .map((_, button) => ({
      text: $(button).text().trim(),
      name: $(button).attr('name'),
      secondary: $(button).hasClass('govuk-button--secondary')
    }))
    .get()

describe('repeat-item-last-page.html', () => {
  it('shows Save and continue, then the button that saves and adds another', () => {
    const $ = render({ addAnother: { name: 'saveAndAddAnother', text: 'Save and add another business' } })

    expect(buttons($)).toEqual([
      { text: 'Save and continue', name: undefined, secondary: false },
      { text: 'Save and add another business', name: 'saveAndAddAnother', secondary: true }
    ])
    expect($('button[name="saveAndAddAnother"]').val()).toBe('true')
    expect($('form input[name="crumb"]').val()).toBe('test-crumb')
    expect($('h1').text().trim()).toBe('Land East Farm Ltd will irrigate')
  })

  it('shows only Save and continue when another item cannot be added', () => {
    expect(buttons(render())).toEqual([{ text: 'Save and continue', name: undefined, secondary: false }])
  })
})
