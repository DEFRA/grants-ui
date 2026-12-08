import { DISPLAY_ONLY_TYPES } from './answer-components.js'

/** @param {{ title?: string, components?: { type: string, title?: string }[] }} page */
export function getPageDisplayTitle(page) {
  return (
    page.title ||
    page.components?.find(({ type }) => type !== 'TrackingField' && !DISPLAY_ONLY_TYPES.has(type))?.title ||
    ''
  )
}
