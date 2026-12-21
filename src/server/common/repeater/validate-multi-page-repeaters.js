import { SystemError } from '~/src/server/common/utils/errors/SystemError.js'
import { DISPLAY_ONLY_TYPES } from '../helpers/answer-components.js'
import { getRepeatItemPageDefs, getRepeatPagePath } from './multi-page-repeat.js'

const REPEAT_PAGE_CONTROLLER = 'RepeatPageController'
const REPEAT_ITEM_PAGE_CONTROLLER = 'RepeatItemPageController'
const UNSUPPORTED_ITEM_PAGE_TYPES = ['FileUploadField', 'PaymentField']

/**
 * Checks the rules in docs/MULTI-PAGE-REPEATERS.md, after page config is hoisted.
 * @param {{ pages?: any[], metadata?: Record<string, any> }} definition
 */
export function validateMultiPageRepeaters(definition) {
  const pages = definition.pages ?? []

  pages.forEach((page, index) => {
    const repeatPagePath = getRepeatPagePath(definition, page.path)
    const isItemPageController = page.controller === REPEAT_ITEM_PAGE_CONTROLLER
    if (!repeatPagePath && !isItemPageController) {
      return
    }
    if (!isItemPageController) {
      throw invalidRepeater(page.path, 'pages with config.repeatPage must use RepeatItemPageController')
    }

    const repeatPage = pages.find(({ path }) => path === repeatPagePath)
    if (repeatPage?.controller !== REPEAT_PAGE_CONTROLLER) {
      throw invalidRepeater(page.path, 'config.repeatPage must be the path of a RepeatPageController page')
    }

    const previousPage = pages[index - 1]
    if (previousPage !== repeatPage && getRepeatPagePath(definition, previousPage?.path) !== repeatPagePath) {
      throw invalidRepeater(page.path, `item pages must directly follow their repeat page ${repeatPagePath}`)
    }
    validateItemPageContent(page, repeatPage)
  })

  for (const repeatPage of pages.filter(({ controller }) => controller === REPEAT_PAGE_CONTROLLER)) {
    const itemPages = getRepeatItemPageDefs({ ...definition, pages }, repeatPage.path)
    if (itemPages.length && !definition.metadata?.pageConfig?.[repeatPage.path]?.list) {
      throw invalidRepeater(repeatPage.path, 'a repeat page with item pages must have config.list')
    }
    const names = [repeatPage, ...itemPages].flatMap(getQuestionNames)
    const duplicateName = names.find((name, index) => names.indexOf(name) !== index)
    if (duplicateName) {
      throw invalidRepeater(
        repeatPage.path,
        `component name ${duplicateName} is used more than once across the repeat page and its item pages`
      )
    }
  }
}

/**
 * @param {any} page - An item page
 * @param {{ section?: string }} repeatPage
 */
function validateItemPageContent(page, repeatPage) {
  if (page.condition) {
    throw invalidRepeater(page.path, 'item pages cannot have a condition')
  }
  if (page.section !== repeatPage.section) {
    throw invalidRepeater(page.path, 'item pages must have the same section as their repeat page')
  }
  if (!getQuestionNames(page).length) {
    throw invalidRepeater(page.path, 'item pages must have at least one question')
  }
  const unsupported = page.components.find(({ type }) => UNSUPPORTED_ITEM_PAGE_TYPES.includes(type))
  if (unsupported) {
    throw invalidRepeater(page.path, `item pages cannot have a ${unsupported.type} component`)
  }
}

/**
 * @param {{ components?: { name: string, type: string }[] }} page
 */
export function getQuestionNames(page) {
  return (page.components ?? []).filter(({ type }) => !DISPLAY_ONLY_TYPES.has(type)).map(({ name }) => name)
}

/**
 * @param {string} path
 * @param {string} reason
 */
function invalidRepeater(path, reason) {
  return new SystemError({
    message: `Invalid multi-page repeater on page ${path}`,
    source: 'validateMultiPageRepeaters',
    reason,
    status: 500
  })
}
