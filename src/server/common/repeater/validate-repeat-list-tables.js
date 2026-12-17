import { SystemError } from '~/src/server/common/utils/errors/SystemError.js'
import { getRepeatItemPageDefs } from './multi-page-repeat.js'
import { getQuestionNames } from './validate-multi-page-repeaters.js'

/**
 * Checks `config.list` on repeat pages, after page config is hoisted. See docs/FEATURES.md.
 * @param {{ pages?: any[], metadata?: Record<string, any> }} definition
 */
export function validateRepeatListTables(definition) {
  const pages = definition.pages ?? []

  for (const page of pages) {
    const list = definition.metadata?.pageConfig?.[page.path]?.list
    if (!list) {
      continue
    }
    if (page.controller !== 'RepeatPageController') {
      throw invalidList(page.path, 'config.list can only be used on a RepeatPageController page')
    }
    if (!Array.isArray(list.columns) || !list.columns.length) {
      throw invalidList(page.path, 'config.list.columns must have at least one column')
    }

    const questionNames = [page, ...getRepeatItemPageDefs({ ...definition, pages }, page.path)].flatMap(
      getQuestionNames
    )
    for (const column of list.columns) {
      validateColumn(page.path, column, questionNames)
    }
  }
}

/**
 * @param {string} path
 * @param {{ title?: string, component?: string }} column
 * @param {string[]} questionNames
 */
function validateColumn(path, { title, component }, questionNames) {
  if (!title || !component) {
    throw invalidList(path, 'each column needs a title and a component')
  }
  if (!questionNames.some((name) => component === name || component.startsWith(`${name}__`))) {
    throw invalidList(path, `column component ${component} is not a question on the repeat page or its item pages`)
  }
}

/**
 * @param {string} path
 * @param {string} reason
 */
function invalidList(path, reason) {
  return new SystemError({
    message: `Invalid repeater list on page ${path}`,
    source: 'validateRepeatListTables',
    reason,
    status: 500
  })
}
