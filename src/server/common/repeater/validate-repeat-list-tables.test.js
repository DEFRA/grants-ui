import { validateRepeatListTables } from './validate-repeat-list-tables.js'
import { configureFormDefinition, hoistPageConfig } from '../forms/services/form.js'
import { SystemError } from '../utils/errors/SystemError.js'

const question = (name, type = 'TextField') => ({ type, name, title: name })

const repeater = (list) => ({
  pages: [
    { path: '/start', components: [question('applicant')] },
    {
      path: '/businesses',
      controller: 'RepeatPageController',
      repeat: { options: { name: 'businesses', title: 'Business' }, schema: { min: 1, max: 5 } },
      config: { list },
      components: [question('businessName'), question('businessAddress', 'UkAddressField')]
    },
    {
      path: '/business-crops',
      controller: 'RepeatItemPageController',
      config: { repeatPage: '/businesses' },
      components: [question('businessCrops')]
    }
  ]
})

const column = (component, title = 'Column') => ({ title, component })
const validate = (list, change = () => {}) => {
  const definition = repeater(list)
  change(definition.pages)
  return () => validateRepeatListTables(hoistPageConfig(definition))
}

describe('repeater list table configuration', () => {
  it.each([
    ['a question on the repeat page', 'businessName'],
    ['a question on an item page', 'businessCrops'],
    ['one part of a compound question', 'businessAddress__postcode']
  ])('accepts a column for %s', (_label, component) => {
    expect(validate({ columns: [column(component)] })).not.toThrow()
  })

  it('accepts every list option', () => {
    const list = {
      title: 'Businesses',
      intro: '<p>Add each business.</p>',
      addText: 'Add a business',
      continueText: 'Save and continue',
      emptyText: 'No businesses',
      columns: [column('businessName')]
    }

    expect(validate(list)).not.toThrow()
  })

  it('accepts a definition with no list config', () => {
    expect(() => validateRepeatListTables({ pages: [{ path: '/start', components: [] }] })).not.toThrow()
    expect(() => validateRepeatListTables({})).not.toThrow()
  })

  it.each([
    ['config.list.columns must have at least one column', {}],
    ['config.list.columns must have at least one column', { columns: [] }],
    ['each column needs a title and a component', { columns: [{ component: 'businessName' }] }],
    ['each column needs a title and a component', { columns: [{ title: 'Business name' }] }],
    ['config.list.emptyMessage is not supported', { columns: [column('businessName')], emptyMessage: 'None' }],
    [
      'config.list.columns[].heading is not supported',
      { columns: [{ ...column('businessName'), heading: 'Business name' }] }
    ],
    [
      'column component applicant is not a question on the repeat page or its item pages',
      { columns: [column('applicant')] }
    ],
    [
      'column component businessAddress__nonsense is not a question on the repeat page or its item pages',
      { columns: [column('businessAddress__nonsense')] }
    ],
    [
      'column component businessName__postcode is not a question on the repeat page or its item pages',
      { columns: [column('businessName__postcode')] }
    ],
    ['column component 5 is not a question on the repeat page or its item pages', { columns: [column(5)] }]
  ])('rejects a list where %s', (reason, list) => {
    expect(validate(list)).toThrow(SystemError)
    expect(validate(list)).toThrow(expect.objectContaining({ details: expect.objectContaining({ reason }) }))
  })

  it('leaves config.list alone on a page that is not a repeat page', () => {
    const moveListToStart = (pages) => {
      pages[0].config = pages[1].config
      delete pages[1].config
    }

    expect(validate({ columns: [] }, moveListToStart)).not.toThrow()
  })

  it('checks a definition when the forms service configures it', () => {
    const definition = hoistPageConfig(repeater({ columns: [] }))

    expect(() => configureFormDefinition(definition)).toThrow(
      expect.objectContaining({ message: 'Invalid repeater list on page /businesses' })
    )
  })
})
