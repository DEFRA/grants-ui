import { SystemError } from '~/src/server/common/utils/errors/SystemError.js'

/**
 * Rejects `uniqueBy` and `references` page config that could never be satisfied or would never apply.
 * @param {import('@defra/forms-model').FormDefinition} definition
 */
export function validateRepeatPageRules(definition) {
  const pages = /** @type {RulesPage[]} */ (/** @type {unknown} */ (definition.pages ?? []))
  const pageConfig = /** @type {Record<string, RulesConfig> | undefined} */ (definition.metadata?.pageConfig)

  pages.forEach((page, index) => {
    const { uniqueBy, references } = page.config ?? pageConfig?.[page.path] ?? {}
    const problem =
      (uniqueBy !== undefined && findUniqueByProblem(page, uniqueBy)) ||
      (references !== undefined && findReferencesProblem(page, references, pages.slice(0, index)))
    if (problem) {
      throw new SystemError({
        message: `Invalid repeat page rule in form "${definition.name}" on page ${page.path}: ${problem}`,
        source: 'validateRepeatPageRules',
        reason: problem,
        status: 500
      })
    }
  })
}

/**
 * @param {RulesPage} page
 * @param {RulesConfig['uniqueBy']} uniqueBy
 * @returns {string | undefined}
 */
function findUniqueByProblem(page, uniqueBy) {
  const fields = uniqueBy?.fields
  if (!Array.isArray(fields) || !fields.length) {
    return 'uniqueBy.fields must list at least one field'
  }
  return findRuleProblem(page, 'uniqueBy', fields, uniqueBy?.message)
}

/**
 * @param {RulesPage} page
 * @param {RulesConfig['references']} references
 * @param {RulesPage[]} earlierPages
 * @returns {string | undefined}
 */
function findReferencesProblem(page, references, earlierPages) {
  const fields = references?.fields
  if (!fields || typeof fields !== 'object' || Array.isArray(fields) || !Object.keys(fields).length) {
    return 'references.fields must map at least one field on this page to a field in the referenced list'
  }

  const ruleProblem = findRuleProblem(page, 'references', Object.keys(fields), references.message)
  if (ruleProblem) {
    return ruleProblem
  }

  const { repeat } = references
  const referencedPage = earlierPages.find((earlierPage) => repeat && earlierPage.repeat?.options?.name === repeat)
  if (!referencedPage) {
    return `references.repeat "${repeat}" is not the repeat name of an earlier page`
  }

  const unknown = Object.entries(fields).find(([, referencedField]) => !hasComponent(referencedPage, referencedField))
  return (
    unknown &&
    `references.fields maps "${unknown[0]}" to "${unknown[1]}", which is not a component on ${referencedPage.path}`
  )
}

/**
 * @param {RulesPage} page
 * @param {string} rule
 * @param {string[]} fields
 * @param {string | undefined} message
 * @returns {string | undefined}
 */
function findRuleProblem(page, rule, fields, message) {
  if (!page.repeat) {
    return `${rule} can only be used on a repeat page`
  }
  const unknown = fields.find((field) => !hasComponent(page, field))
  if (unknown !== undefined) {
    return `${rule}.fields names "${unknown}", which is not a component on this page`
  }
  return message ? undefined : `${rule}.message is missing`
}

/**
 * @param {RulesPage} page
 * @param {string} name
 */
function hasComponent(page, name) {
  return Boolean(page.components?.some((component) => component.name === name))
}

/**
 * @typedef {object} RulesConfig
 * @property {Partial<RepeatRule> | null} [uniqueBy]
 * @property {Partial<ReferencesRule> | null} [references]
 */

/**
 * @typedef {object} RulesPage
 * @property {string} path
 * @property {RulesConfig} [config]
 * @property {{ options?: { name?: string } }} [repeat]
 * @property {{ name?: string }[]} [components]
 */

/** @import { ReferencesRule, RepeatRule } from '../helpers/repeat-page-rules.js' */
