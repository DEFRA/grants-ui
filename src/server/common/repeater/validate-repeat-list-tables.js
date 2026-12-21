import { SystemError } from '~/src/server/common/utils/errors/SystemError.js'
import { COMPOSITE_FIELD_PARTS } from '../helpers/print-application-service/print-application-service.js'
import { getRepeatItemPageDefs } from './multi-page-repeat.js'
import { getQuestionNames } from './validate-multi-page-repeaters.js'

const LIST_KEYS = new Set([
  'title',
  'intro',
  'addText',
  'continueText',
  'emptyText',
  'maxText',
  'minFromState',
  'maxFromState',
  'rangeFromState',
  'columns'
])
const STATE_LIMIT_KEYS = ['minFromState', 'maxFromState']
const COLUMN_KEYS = new Set(['title', 'component'])

/**
 * Checks `config.list` on repeat pages, after page config is hoisted. See docs/FEATURES.md.
 * @param {{ pages?: any[], metadata?: Record<string, any> }} definition
 */
export function validateRepeatListTables(definition) {
  const pages = definition.pages ?? []

  for (const page of pages) {
    const list = definition.metadata?.pageConfig?.[page.path]?.list
    if (page.controller !== 'RepeatPageController' || !list) {
      continue
    }
    if (!Array.isArray(list.columns) || !list.columns.length) {
      throw invalidList(page.path, 'config.list.columns must have at least one column')
    }
    const unknownKey = Object.keys(list).find((key) => !LIST_KEYS.has(key))
    if (unknownKey) {
      throw invalidList(page.path, `config.list.${unknownKey} is not supported`)
    }
    validateLimits(page.path, list)

    const repeaterPages = [page, ...getRepeatItemPageDefs({ ...definition, pages }, page.path)]
    const columnNames = [...repeaterPages.flatMap(getQuestionNames), ...repeaterPages.flatMap(getCompoundPartNames)]
    for (const column of list.columns) {
      validateColumn(page.path, column, columnNames)
    }
  }
}

/**
 * @param {string} path
 * @param {Record<string, any>} list
 */
function validateLimits(path, list) {
  const invalidLimitKey = STATE_LIMIT_KEYS.find((key) => key in list && typeof list[key] !== 'string')
  if (invalidLimitKey) {
    throw invalidList(path, `config.list.${invalidLimitKey} must be the name of a state variable`)
  }
  if ('rangeFromState' in list) {
    validateRangeFromState(path, list.rangeFromState)
  }
}

/**
 * @param {string} path
 * @param {{ name?: unknown, ranges?: Record<string, { min?: any, max?: any }> }} [rangeFromState]
 */
function validateRangeFromState(path, rangeFromState) {
  const { name, ranges = {} } = rangeFromState ?? {}
  if (typeof name !== 'string' || !Object.keys(ranges).length) {
    throw invalidList(path, 'config.list.rangeFromState needs the name of a state variable and at least one range')
  }

  for (const [answer, range] of Object.entries(ranges)) {
    const { min, max, ...otherKeys } = range ?? {}
    const limits = [min, max].filter((limit) => limit !== undefined)
    if (!limits.length || !limits.every(Number.isInteger) || Object.keys(otherKeys).length || min > max) {
      throw invalidList(
        path,
        `config.list.rangeFromState.ranges.${answer} needs a whole-number min, max or both, with min not above max`
      )
    }
  }
}

/**
 * @param {{ components?: { name: string, type: string }[] }} page
 */
function getCompoundPartNames({ components = [] }) {
  return components.flatMap(({ name, type }) => (COMPOSITE_FIELD_PARTS[type] ?? []).map((part) => `${name}__${part}`))
}

/**
 * @param {string} path
 * @param {{ title?: string, component?: string }} column
 * @param {string[]} columnNames
 */
function validateColumn(path, column, columnNames) {
  const { title, component } = column
  if (!title || !component) {
    throw invalidList(path, 'each column needs a title and a component')
  }
  const unknownKey = Object.keys(column).find((key) => !COLUMN_KEYS.has(key))
  if (unknownKey) {
    throw invalidList(path, `config.list.columns[].${unknownKey} is not supported`)
  }
  if (!columnNames.includes(component)) {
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
