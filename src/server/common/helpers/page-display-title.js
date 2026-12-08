import { DISPLAY_ONLY_TYPES } from './answer-components.js'

/**
 * Restores the v4 fallback for titles read directly from form definitions.
 * @param {{ title?: string, components?: { type: string, title?: string }[] }} page
 */
export function getPageDisplayTitle(page) {
  return page.title || page.components?.find(({ type }) => !DISPLAY_ONLY_TYPES.has(type))?.title || ''
}
