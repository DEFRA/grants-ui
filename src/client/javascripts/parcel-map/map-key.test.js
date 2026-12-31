// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import { buildMapKeyHtml, createParcelMapKeyPlugin, getMapKeyItems } from './map-key.js'

/** @param {string} html */
function render(html) {
  const container = document.createElement('div')
  container.innerHTML = html
  return container
}

/** @param {Element} item @param {string} selector @param {string} attribute */
const attr = (item, selector, attribute) => item.querySelector(selector)?.getAttribute(attribute)

describe('map key', () => {
  it('lists the multi-select parcel styles under a Multi-select heading', () => {
    const key = render(buildMapKeyHtml(true))

    expect(key.querySelector('h3')?.textContent).toBe('Multi-select')
    expect([...key.querySelectorAll('li')].map((item) => item.textContent)).toEqual([
      'Available',
      'Selected',
      'Added to application',
      '3Group of land parcels (select to zoom in)'
    ])
  })

  it('draws each multi-select symbol in the colours the map paints the parcels', () => {
    const [available, selected, added, group] = render(buildMapKeyHtml(true)).querySelectorAll('li')

    expect(attr(available, 'rect', 'fill')).toBe('#1d70b8')
    expect(attr(available, 'rect', 'fill-opacity')).toBe('0.2')
    expect(attr(available, 'rect', 'stroke')).toBe('#1d70b8')
    expect(attr(selected, 'rect', 'fill')).toBe('#ffdd00')
    expect(attr(selected, 'rect', 'stroke')).toBe('#000000')
    expect(attr(added, 'rect', 'fill')).toBe('#1d70b8')
    expect(attr(added, 'rect', 'fill-opacity')).toBe('1')
    expect(attr(added, 'rect', 'stroke')).toBe('#003078')
    expect(attr(group, 'circle', 'fill')).toBe('#1d70b8')
  })

  it('keys only the selection outline and groups on a single-select map, where parcels vary in colour', () => {
    const key = render(buildMapKeyHtml(false))

    expect(key.querySelector('h3')).toBeNull()
    expect(getMapKeyItems(false).map((item) => item.label)).toEqual([
      'Selected',
      'Group of land parcels (select to zoom in)'
    ])
    expect(attr(key.querySelector('li'), 'rect', 'stroke')).toBe('#0b0c0c')
  })

  it('hides the decorative symbols from assistive technology', () => {
    const symbols = render(buildMapKeyHtml(true)).querySelectorAll('svg')

    expect(symbols).toHaveLength(4)
    symbols.forEach((symbol) => {
      expect(symbol.getAttribute('aria-hidden')).toBe('true')
      expect(symbol.getAttribute('focusable')).toBe('false')
    })
  })

  it('adds a labelled top-right Key button that opens the key below the buttons', async () => {
    const plugin = createParcelMapKeyPlugin({ multiSelect: true })
    const manifest = await plugin.load()
    const [button] = manifest.buttons
    const [panel] = manifest.panels

    expect(plugin.id).toBe('parcelMapKey')
    expect(button).toMatchObject({ label: 'Key', panelId: panel.id, iconId: manifest.icons[0].id })
    for (const breakpoint of ['mobile', 'tablet', 'desktop']) {
      expect(button[breakpoint]).toEqual({ slot: 'top-right', showLabel: true, order: 2 })
      expect(panel[breakpoint]).toEqual({ slot: 'right-top', width: '280px', dismissible: true })
    }
    expect(panel).toMatchObject({ label: 'Key', html: buildMapKeyHtml(true) })
  })
})
