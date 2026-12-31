// @ts-ignore — no type declarations shipped with this package
import createMapStylesPlugin from '@defra/interactive-map/plugins/map-styles'
import {
  OS_BASEMAP_STYLE_BLACK_WHITE,
  OS_BASEMAP_STYLE_DARK,
  OS_BASEMAP_STYLE_OUTDOOR
} from '~/src/shared/os-basemap-styles.js'
import {
  MAP_CONTROLS_SLOT,
  MAP_STYLES_BUTTON_ORDER,
  MAP_STYLES_THUMBNAIL_PATH,
  MAP_STYLE_URL,
  getMapStyleAttribution
} from './config.js'

/**
 * @param {string} id  one of the shared OS basemap style ids
 * @param {string} label
 * @param {{ mapColorScheme: 'light' | 'dark', backgroundColor: string }} scheme
 */
function basemapStyle(id, label, { mapColorScheme, backgroundColor }) {
  return {
    id,
    label,
    url: `${MAP_STYLE_URL}?style=${id}`,
    thumbnail: `${MAP_STYLES_THUMBNAIL_PATH}/map-style-${id}.jpg`,
    attribution: getMapStyleAttribution(),
    // The vendor's selection outline and halos follow mapColorScheme; the
    // panels and buttons stay light so the map key keeps its contrast.
    mapColorScheme,
    backgroundColor
  }
}

/**
 * The basemap styles offered by the Styles panel, Outdoor first so it is the
 * default until the user picks another (the vendor remembers that choice).
 */
export function getParcelMapStyles() {
  return [
    basemapStyle(OS_BASEMAP_STYLE_OUTDOOR, 'Outdoor', { mapColorScheme: 'light', backgroundColor: '#f5f5f0' }),
    basemapStyle(OS_BASEMAP_STYLE_DARK, 'Dark', { mapColorScheme: 'dark', backgroundColor: '#1a1a1a' }),
    basemapStyle(OS_BASEMAP_STYLE_BLACK_WHITE, 'Black/White', { mapColorScheme: 'light', backgroundColor: '#f2f2f2' })
  ]
}

/**
 * The vendor Styles button and panel (map style and map size), moved to the
 * top-right beside the Key button and labelled at every breakpoint. The panel
 * opens as a drawer on a narrow map and next to its button otherwise.
 */
export function createParcelMapStylesPlugin() {
  const button = { slot: MAP_CONTROLS_SLOT, showLabel: true, order: MAP_STYLES_BUTTON_ORDER }
  const besideButton = { slot: 'map-styles-button', modal: true, width: '400px', dismissible: true }
  return createMapStylesPlugin({
    mapStyles: getParcelMapStyles(),
    manifest: {
      buttons: [{ id: 'mapStyles', mobile: button, tablet: button, desktop: button }],
      panels: [{ id: 'mapStyles', tablet: besideButton, desktop: besideButton }]
    }
  })
}
