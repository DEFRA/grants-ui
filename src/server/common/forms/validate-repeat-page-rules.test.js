import { SystemError } from '../utils/errors/SystemError.js'
import { configureFormDefinition, hoistPageConfig } from './services/form.js'

const makeDefinition = (actionsConfig, { reversed = false } = {}) => {
  const pages = [
    {
      path: '/land-parcels',
      repeat: { options: { name: 'parcels' } },
      components: [{ name: 'parcelId' }, { name: 'sheetId' }]
    },
    {
      path: '/actions',
      repeat: { options: { name: 'actions' } },
      components: [{ name: 'actionCode' }, { name: 'actionParcelId' }, { name: 'actionSheetId' }],
      config: actionsConfig
    },
    { path: '/other', components: [{ name: 'otherAnswer' }] }
  ]
  return { name: 'Test grant', pages: reversed ? pages.reverse() : pages }
}

const uniqueBy = { fields: ['actionCode', 'actionParcelId'], message: 'Already added' }
const references = {
  repeat: 'parcels',
  fields: { actionParcelId: 'parcelId', actionSheetId: 'sheetId' },
  message: 'Select a parcel you have added'
}
const configError = (path, problem) =>
  expect.objectContaining({
    message: `Invalid repeat page rule in form "Test grant" on page ${path}: ${problem}`,
    details: expect.objectContaining({ status: 500, source: 'validateRepeatPageRules', reason: problem })
  })
const catchError = (configure) => {
  try {
    configure()
  } catch (error) {
    return error
  }
  return undefined
}

describe.each([false, true])('repeat page rules with hoisted page config: %s', (hoisted) => {
  const load = (definition) => configureFormDefinition(hoisted ? hoistPageConfig(definition) : definition)

  it.each([[undefined], [{}], [{ uniqueBy }], [{ references }], [{ uniqueBy, references }]])('accepts %j', (config) => {
    expect(() => load(makeDefinition(config))).not.toThrow()
  })

  it.each([
    [
      'an unknown uniqueBy field',
      { uniqueBy: { ...uniqueBy, fields: ['actionCode', 'parcelId'] } },
      'uniqueBy.fields names "parcelId", which is not a component on this page'
    ],
    [
      'empty uniqueBy fields',
      { uniqueBy: { ...uniqueBy, fields: [] } },
      'uniqueBy.fields must list at least one field'
    ],
    ['an empty uniqueBy', { uniqueBy: null }, 'uniqueBy.fields must list at least one field'],
    ['no uniqueBy message', { uniqueBy: { fields: ['actionCode'] } }, 'uniqueBy.message is missing'],
    [
      'an unknown references field',
      { references: { ...references, fields: { actionParcel: 'parcelId' } } },
      'references.fields names "actionParcel", which is not a component on this page'
    ],
    [
      'an unknown referenced field',
      { references: { ...references, fields: { actionParcelId: 'parcelId', actionSheetId: 'sheet' } } },
      'references.fields maps "actionSheetId" to "sheet", which is not a component on /land-parcels'
    ],
    [
      'an unknown repeat',
      { references: { ...references, repeat: 'parcel' } },
      'references.repeat "parcel" is not the repeat name of an earlier page'
    ],
    [
      'no repeat',
      { references: { ...references, repeat: undefined } },
      'references.repeat "undefined" is not the repeat name of an earlier page'
    ],
    [
      'a reference to its own list',
      { references: { ...references, repeat: 'actions' } },
      'references.repeat "actions" is not the repeat name of an earlier page'
    ],
    [
      'references fields given as a list',
      { references: { ...references, fields: ['actionParcelId'] } },
      'references.fields must map at least one field on this page to a field in the referenced list'
    ],
    ['no references message', { references: { ...references, message: '' } }, 'references.message is missing']
  ])('rejects %s', (_label, config, problem) => {
    const error = catchError(() => load(makeDefinition(config)))

    expect(error).toBeInstanceOf(SystemError)
    expect(error).toEqual(configError('/actions', problem))
  })

  it('rejects a reference to a later page', () => {
    expect(catchError(() => load(makeDefinition({ references }, { reversed: true })))).toEqual(
      configError('/actions', 'references.repeat "parcels" is not the repeat name of an earlier page')
    )
  })

  it('rejects a rule on a page that does not repeat', () => {
    const definition = makeDefinition()
    definition.pages[2].config = { uniqueBy: { fields: ['otherAnswer'], message: 'Already added' } }

    expect(catchError(() => load(definition))).toEqual(
      configError('/other', 'uniqueBy can only be used on a repeat page')
    )
  })
})
