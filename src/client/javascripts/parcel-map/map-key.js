import {
  LABEL_CLUSTER_COLOR,
  LABEL_CLUSTER_TEXT_COLOR,
  LABEL_HALO_COLOR,
  MAP_CONTROLS_SLOT,
  MAP_KEY_BUTTON_ORDER,
  MAP_KEY_ICON_SVG,
  MAP_KEY_ID,
  MAP_KEY_PANEL_SLOT,
  MAP_KEY_PANEL_WIDTH,
  MSG_KEY,
  MSG_KEY_ADDED,
  MSG_KEY_AVAILABLE,
  MSG_KEY_GROUP,
  MSG_KEY_MULTI_SELECT,
  MSG_KEY_SELECTED,
  PARCEL_STYLE_ADDED,
  PARCEL_STYLE_AVAILABLE,
  PARCEL_STYLE_INSPECTED,
  PARCEL_STYLE_SINGLE_SELECTED
} from './config.js'

const SWATCH_SIZE = 20
const SWATCH_STROKE_WIDTH = 2
const SELECTED_STROKE_WIDTH = 3
const GROUP_SWATCH_COUNT = 3

/** @param {string} content */
const swatchSvg = (content) =>
  `<svg class="parcel-map-key__symbol" width="${SWATCH_SIZE}" height="${SWATCH_SIZE}" viewBox="0 0 ${SWATCH_SIZE} ${SWATCH_SIZE}" aria-hidden="true" focusable="false">${content}</svg>`

/**
 * A parcel symbol: a square drawn like the parcel layers' fill and outline.
 * @param {import('./config.js').ParcelStyle} style
 * @param {number} [strokeWidth]
 */
function parcelSwatch({ fill, fillOpacity, outline }, strokeWidth = SWATCH_STROKE_WIDTH) {
  const inset = strokeWidth / 2
  const size = SWATCH_SIZE - strokeWidth
  return swatchSvg(
    `<rect x="${inset}" y="${inset}" width="${size}" height="${size}" fill="${fill}" fill-opacity="${fillOpacity}" stroke="${outline}" stroke-width="${strokeWidth}"/>`
  )
}

// The cluster badge shown when the map is zoomed out (see buildParcelLabelClusterLayers).
function groupSwatch() {
  const centre = SWATCH_SIZE / 2
  return swatchSvg(
    `<circle cx="${centre}" cy="${centre}" r="${centre - 1}" fill="${LABEL_CLUSTER_COLOR}" stroke="${LABEL_HALO_COLOR}" stroke-width="1"/>` +
      `<text x="${centre}" y="${centre}" dy="0.35em" text-anchor="middle" font-size="11" fill="${LABEL_CLUSTER_TEXT_COLOR}">${GROUP_SWATCH_COUNT}</text>`
  )
}

/**
 * Key entries for the parcel styles selection.js paints in each mode.
 * Multi-select: every parcel is GOV.UK blue, the parcel open in the card is
 * yellow, and parcels added to the application are solid blue. Single-select:
 * parcels take a colour each, so only the selection outline is keyed.
 * @param {boolean} multiSelect
 * @returns {Array<{ symbol: string, label: string }>}
 */
export function getMapKeyItems(multiSelect) {
  const group = { symbol: groupSwatch(), label: MSG_KEY_GROUP }
  if (!multiSelect) {
    return [
      { symbol: parcelSwatch(PARCEL_STYLE_SINGLE_SELECTED, SELECTED_STROKE_WIDTH), label: MSG_KEY_SELECTED },
      group
    ]
  }
  return [
    { symbol: parcelSwatch(PARCEL_STYLE_AVAILABLE), label: MSG_KEY_AVAILABLE },
    { symbol: parcelSwatch(PARCEL_STYLE_INSPECTED), label: MSG_KEY_SELECTED },
    { symbol: parcelSwatch(PARCEL_STYLE_ADDED), label: MSG_KEY_ADDED },
    group
  ]
}

/**
 * The Key panel's content. Symbols are decorative; each entry's text names it.
 * @param {boolean} multiSelect
 * @returns {string}
 */
export function buildMapKeyHtml(multiSelect) {
  const heading = multiSelect ? `<h3 class="parcel-map-key__heading">${MSG_KEY_MULTI_SELECT}</h3>` : ''
  const items = getMapKeyItems(multiSelect)
    .map(({ symbol, label }) => `<li class="parcel-map-key__item">${symbol}<span>${label}</span></li>`)
    .join('')
  return `<div class="parcel-map-key">${heading}<ul class="parcel-map-key__list">${items}</ul></div>`
}

/**
 * A Key button beside Styles that opens a legend for the parcel styles,
 * right-aligned below the buttons so it never covers them.
 * @param {{ multiSelect: boolean }} options
 */
export function createParcelMapKeyPlugin({ multiSelect }) {
  const button = { slot: MAP_CONTROLS_SLOT, showLabel: true, order: MAP_KEY_BUTTON_ORDER }
  const panel = { slot: MAP_KEY_PANEL_SLOT, width: MAP_KEY_PANEL_WIDTH, dismissible: true }
  const manifest = {
    buttons: [
      {
        id: MAP_KEY_ID,
        label: MSG_KEY,
        panelId: MAP_KEY_ID,
        iconId: MAP_KEY_ID,
        mobile: button,
        tablet: button,
        desktop: button
      }
    ],
    panels: [
      {
        id: MAP_KEY_ID,
        label: MSG_KEY,
        html: buildMapKeyHtml(multiSelect),
        mobile: panel,
        tablet: panel,
        desktop: panel
      }
    ],
    icons: [{ id: MAP_KEY_ID, svgContent: MAP_KEY_ICON_SVG }]
  }
  return { id: MAP_KEY_ID, load: async () => manifest }
}
