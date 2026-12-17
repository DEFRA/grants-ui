import Joi from 'joi'
import { isSafeStatePath } from '~/src/server/common/helpers/state/with-derived-state.js'
import { findPageByPath } from '~/src/server/common/helpers/additional-answers.js'
import { SystemError } from '~/src/server/common/utils/errors/SystemError.js'

/**
 * @typedef {{ field: string, title?: string, changePage?: string }} FieldItem - Editable form answer
 * @typedef {{ title: string, key: string, format?: string }} ListField
 * @typedef {{ stateValue: string, title: string, format?: string, fields?: ListField[] }} StateValueItem - Read-only value, or a read-only list when `fields` is set
 * @typedef {{ repeater: string, title?: string }} RepeaterItem - Editable form repeater
 * @typedef {FieldItem | StateValueItem | RepeaterItem} PreviousAnswerItem
 * @typedef {{ title?: string, items: PreviousAnswerItem[] }} PreviousAnswerSection
 * @typedef {{ stateKey: string, heading?: string, text?: string, label: string, errorMessage: string }} Declaration - Must be ticked to continue; ticking saves `true` to `stateKey`
 * @typedef {{ title: string, text: string } | { title: string, stateValue: string, format?: string }} SummaryItem
 * @typedef {{ title: string, items: SummaryItem[] }} CheckAnswersSummary - Shown on check answers in place of the reviewed answers
 */

const pagePathSchema = Joi.string().pattern(/^\//)
const statePathSchema = Joi.string().custom((path, helpers) =>
  isSafeStatePath(path) ? path : helpers.error('any.invalid')
)

const itemSchema = Joi.alternatives().try(
  Joi.object({ field: Joi.string().required(), title: Joi.string(), changePage: pagePathSchema }),
  Joi.object({
    stateValue: statePathSchema.required(),
    title: Joi.string().required(),
    format: Joi.string(),
    fields: Joi.array()
      .items(Joi.object({ title: Joi.string().required(), key: statePathSchema.required(), format: Joi.string() }))
      .min(1)
  }),
  Joi.object({ repeater: pagePathSchema.required(), title: Joi.string() })
)

const declarationSchema = Joi.object({
  stateKey: Joi.string()
    .pattern(/^[A-Za-z]\w*$/)
    .required(),
  heading: Joi.string(),
  text: Joi.string(),
  label: Joi.string().required(),
  errorMessage: Joi.string().required()
})

const checkAnswersSummarySchema = Joi.object({
  title: Joi.string().required(),
  items: Joi.array()
    .items(
      Joi.alternatives().try(
        Joi.object({ title: Joi.string().required(), text: Joi.string().required() }),
        Joi.object({ title: Joi.string().required(), stateValue: statePathSchema.required(), format: Joi.string() })
      )
    )
    .min(1)
    .required()
})

const configSchema = Joi.object({
  previousAnswers: Joi.array()
    .items(Joi.object({ title: Joi.string(), items: Joi.array().items(itemSchema).min(1).required() }))
    .min(1)
    .required(),
  derivedStatePages: Joi.array().items(pagePathSchema).default([]),
  declaration: declarationSchema,
  checkAnswersSummary: checkAnswersSummarySchema
}).unknown(true)

/**
 * @param {string} pagePath
 * @param {string} problem
 */
function configError(pagePath, problem) {
  return new SystemError({
    message: `Invalid check previous answers config for ${pagePath}: ${problem}`,
    source: 'CheckPreviousAnswersPageController',
    reason: 'previous_answers_config_invalid',
    status: 500
  })
}

/**
 * @param {any[]} pageDefs
 * @param {string} name
 */
function findComponentPage(pageDefs, name) {
  return pageDefs.find((pageDef) => pageDef.components?.some((/** @type {any} */ component) => component.name === name))
}

/**
 * Validates the page config at form load and resolves the page each change link edits.
 * @param {any} model
 * @param {string} pagePath
 * @returns {{ previousAnswers: PreviousAnswerSection[], derivedStatePages: string[], changePaths: Map<PreviousAnswerItem, string>, declaration?: Declaration, checkAnswersSummary?: CheckAnswersSummary }}
 */
export function validatePreviousAnswersConfig(model, pagePath) {
  const { error, value } = configSchema.validate(model?.def?.metadata?.pageConfig?.[pagePath], { abortEarly: false })
  if (error) {
    throw configError(pagePath, error.details.map((detail) => detail.message).join('; '))
  }

  const pageDefs = model.def.pages
  const requirePage = (/** @type {string} */ path) => {
    const pageDef = /** @type {any} */ (findPageByPath(pageDefs, path))
    if (!pageDef) {
      throw configError(pagePath, `${path} is not a page in this form`)
    }
    return pageDef
  }

  const changePaths = new Map()
  for (const item of value.previousAnswers.flatMap((/** @type {PreviousAnswerSection} */ section) => section.items)) {
    const changePath = resolveChangePath(item, pageDefs, requirePage, pagePath)
    if (changePath) {
      changePaths.set(item, changePath)
    }
  }
  value.derivedStatePages.forEach(requirePage)
  if (value.declaration && findComponentPage(pageDefs, value.declaration.stateKey)) {
    throw configError(pagePath, `declaration stateKey ${value.declaration.stateKey} is a component name`)
  }

  return {
    previousAnswers: value.previousAnswers,
    derivedStatePages: value.derivedStatePages,
    changePaths,
    declaration: value.declaration,
    checkAnswersSummary: value.checkAnswersSummary
  }
}

/**
 * The page that edits an item: its `changePage`, the page owning its field, or its repeater page.
 * @param {PreviousAnswerItem} item
 * @param {any[]} pageDefs
 * @param {(path: string) => any} requirePage - Finds a page or throws a config error
 * @param {string} pagePath - The check previous answers page, for error messages
 * @returns {string | undefined} Undefined for read-only items
 */
function resolveChangePath(item, pageDefs, requirePage, pagePath) {
  if ('field' in item) {
    const owner = findComponentPage(pageDefs, item.field)
    if (!owner) {
      throw configError(pagePath, `field ${item.field} is not a component in this form`)
    }
    return requirePage(item.changePage ?? owner.path).path
  }
  if ('repeater' in item) {
    const pageDef = requirePage(item.repeater)
    if (pageDef.controller !== 'RepeatPageController') {
      throw configError(pagePath, `repeater ${item.repeater} is not a RepeatPageController page`)
    }
    return pageDef.path
  }
  return undefined
}
