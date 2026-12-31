import { config } from '~/src/config/config.js'
import { ROUTES } from './map-routes.js'
import {
  OS_BASEMAP_STYLE_BLACK_WHITE,
  OS_BASEMAP_STYLE_DARK,
  OS_BASEMAP_STYLE_OUTDOOR
} from '~/src/shared/os-basemap-styles.js'

const OS_MAPS_LAYER = 'Outdoor_3857'
const MAP_STYLE_SPEC_VERSION = 8
const OS_TILE_SIZE_PX = 256

// OS serves zooms 7-16 on the OpenData plan; 17-20 are Premium and 403
// otherwise. MapLibre scales the zoom 16 tiles up beyond this.
export const OS_MIN_ZOOM = 7
export const OS_MAX_ZOOM = 16

/**
 * Builds the upstream OS raster tile URL, injecting the fixed layer and the API
 * key server-side so the key never reaches the browser.
 * @param {string | number} z
 * @param {string | number} x
 * @param {string | number} y
 * @returns {string}
 */
export function buildOsTileUrl(z, x, y) {
  const baseUrl = config.get('maps.land.baseUrl')
  const apiKey = config.get('maps.land.apiKey')
  return `${baseUrl}/${OS_MAPS_LAYER}/${z}/${x}/${y}.png?key=${apiKey}`
}

/**
 * Absolute URL base for URLs the browser will fetch.
 * @param {Request} request
 */
export function publicOrigin(request) {
  let baseUrl = /** @type {string} */ (config.get('baseUrl'))

  if (!baseUrl) {
    return `${request.server.info.protocol}://${request.info.host}`
  }

  while (baseUrl.endsWith('/')) {
    baseUrl = baseUrl.slice(0, -1)
  }

  return baseUrl
}

// The OpenData plan has no dark or greyscale raster layer, so those styles
// recolour the Outdoor tiles in the browser. Every style shares one tile proxy,
// and so one set of metered, cached tile requests. Outdoor is not listed because
// it is served unpainted.
/** @type {Record<string, Record<string, number> | undefined>} */
const OS_BASEMAP_PAINT = {
  // Greyscale with the brightness range reversed: a white background turns
  // near-black and dark linework turns light.
  [OS_BASEMAP_STYLE_DARK]: {
    'raster-saturation': -1,
    'raster-brightness-min': 0.9,
    'raster-brightness-max': 0.1
  },
  // Greyscale only: the Outdoor tiles are pale, and since MapLibre pivots
  // contrast around mid-grey, adding any bleaches the linework away.
  [OS_BASEMAP_STYLE_BLACK_WHITE]: {
    'raster-saturation': -1
  }
}

/**
 * Builds a locally hosted MapLibre style for the OS Maps raster basemap: one
 * raster source pointing at our key-injecting tile proxy and one raster layer,
 * recoloured for the requested style.
 * @param {Request} request
 * @param {string} [styleId]  one of OS_BASEMAP_STYLE_IDS; defaults to Outdoor
 */
export function buildOsBasemapStyle(request, styleId = OS_BASEMAP_STYLE_OUTDOOR) {
  const origin = publicOrigin(request)
  const paint = OS_BASEMAP_PAINT[styleId]
  return {
    version: MAP_STYLE_SPEC_VERSION,
    sources: {
      'os-raster': {
        type: 'raster',
        tiles: [`${origin}${ROUTES.osTiles}`],
        tileSize: OS_TILE_SIZE_PX,
        minzoom: OS_MIN_ZOOM,
        maxzoom: OS_MAX_ZOOM,
        attribution: `© Crown copyright and database rights ${new Date().getFullYear()} OS`
      }
    },
    layers: [{ id: 'os-basemap', type: 'raster', source: 'os-raster', ...(paint ? { paint } : {}) }]
  }
}

/**
 * @import { Request } from '@hapi/hapi'
 */
