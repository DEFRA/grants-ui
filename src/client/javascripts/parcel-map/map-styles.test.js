import { vi, describe, it, expect } from 'vitest'

vi.mock('@defra/interactive-map/plugins/map-styles', () => ({
  default: vi.fn((options) => ({ id: 'mapStyles', ...options }))
}))

import createMapStylesPlugin from '@defra/interactive-map/plugins/map-styles'
import { createParcelMapStylesPlugin, getParcelMapStyles } from './map-styles.js'

describe('map styles', () => {
  it('offers Outdoor, Dark and Black/White, Outdoor first as the default', () => {
    expect(getParcelMapStyles().map(({ id, label }) => ({ id, label }))).toEqual([
      { id: 'outdoor', label: 'Outdoor' },
      { id: 'dark', label: 'Dark' },
      { id: 'black-white', label: 'Black/White' }
    ])
  })

  it('points each style at its basemap style document and thumbnail, with OS attribution', () => {
    for (const style of getParcelMapStyles()) {
      expect(style.url).toBe(`/api/map/os-basemap?style=${style.id}`)
      expect(style.thumbnail).toBe(`/public/assets/defra/images/map-styles/map-style-${style.id}.jpg`)
      expect(style.attribution).toContain('Crown copyright')
    }
  })

  it('switches overlays to their dark-map colours only on the Dark style', () => {
    expect(getParcelMapStyles().map((style) => style.mapColorScheme)).toEqual(['light', 'dark', 'light'])
    expect(getParcelMapStyles().some((style) => 'appColorScheme' in style)).toBe(false)
  })

  it('moves the labelled Styles button to the top-right, before the Key, keeping the narrow-map drawer', () => {
    createParcelMapStylesPlugin()

    const [{ mapStyles, manifest }] = vi.mocked(createMapStylesPlugin).mock.calls.at(-1)
    expect(mapStyles).toHaveLength(3)
    const [button] = manifest.buttons
    const [panel] = manifest.panels
    expect(button.id).toBe('mapStyles')
    expect(panel.id).toBe('mapStyles')
    for (const breakpoint of ['mobile', 'tablet', 'desktop']) {
      expect(button[breakpoint]).toEqual({ slot: 'top-right', showLabel: true, order: 1 })
    }
    expect(panel.mobile).toBeUndefined()
    expect(panel.tablet).toMatchObject({ slot: 'map-styles-button', modal: true })
    expect(panel.desktop).toMatchObject({ slot: 'map-styles-button', modal: true })
  })
})
