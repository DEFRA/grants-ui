import { t as translate } from '@defra/forms-engine-plugin/engine/i18n/index.js'

export { default as assign } from 'lodash/assign.js'
export { gridColumnClass } from '~/src/config/nunjucks/grid-column.js'
export { pageHideBackLink, pageRpaDetails } from '~/src/config/nunjucks/page-config.js'
export { componentMapOptions } from '~/src/config/nunjucks/component-map-options.js'

/**
 * English fallback for engine templates rendered outside the forms engine.
 * @param {string} key
 * @param {Record<string, unknown>} [options]
 */
export function t(key, options) {
  return translate(key, 'en-GB', options)
}
