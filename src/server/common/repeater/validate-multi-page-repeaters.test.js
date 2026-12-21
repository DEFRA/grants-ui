import { validateMultiPageRepeaters } from './validate-multi-page-repeaters.js'
import { configureFormDefinition, hoistPageConfig } from '../forms/services/form.js'
import { SystemError } from '../utils/errors/SystemError.js'

const question = (name) => ({ type: 'TextField', name, title: name })

const repeater = () => ({
  pages: [
    { path: '/start', components: [question('applicant')] },
    {
      path: '/other-businesses',
      controller: 'RepeatPageController',
      section: 'other-businesses',
      repeat: { options: { name: 'otherBusinesses', title: 'Business' }, schema: { min: 1, max: 4 } },
      config: { list: { columns: [{ title: 'Business name', component: 'businessName' }] } },
      components: [question('businessName')]
    },
    {
      path: '/business-crops',
      controller: 'RepeatItemPageController',
      section: 'other-businesses',
      config: { repeatPage: '/other-businesses' },
      components: [question('cropsIrrigated')]
    },
    {
      path: '/business-irrigated-land',
      controller: 'RepeatItemPageController',
      section: 'other-businesses',
      config: { repeatPage: '/other-businesses' },
      components: [{ type: 'Html', name: 'businessName', content: '<p>Guidance</p>' }, question('irrigatedArea')]
    },
    { path: '/summary', components: [] }
  ]
})

const validate = (change) => {
  const definition = repeater()
  change(definition.pages)
  return () => validateMultiPageRepeaters(hoistPageConfig(definition))
}

describe('multi-page repeater configuration', () => {
  it('accepts item pages that directly follow their repeat page', () => {
    expect(validate(() => {})).not.toThrow()
  })

  it('accepts a repeat page without config.list when it has no item pages', () => {
    const singlePage = (pages) => {
      pages.splice(2, 2)
      delete pages[1].config
    }

    expect(validate(singlePage)).not.toThrow()
  })

  it('accepts a definition with no item pages', () => {
    expect(() => validateMultiPageRepeaters({ pages: [{ path: '/start', components: [] }] })).not.toThrow()
    expect(() => validateMultiPageRepeaters({})).not.toThrow()
  })

  it.each([
    [
      'config.repeatPage must be the path of a RepeatPageController page',
      (pages) => {
        pages[2].config.repeatPage = '/start'
      }
    ],
    [
      'config.repeatPage must be the path of a RepeatPageController page',
      (pages) => {
        pages[2].config.repeatPage = '/missing'
      }
    ],
    [
      'config.repeatPage must be the path of a RepeatPageController page',
      (pages) => {
        delete pages[3].config
      }
    ],
    [
      'pages with config.repeatPage must use RepeatItemPageController',
      (pages) => {
        delete pages[3].controller
      }
    ],
    [
      'item pages must directly follow their repeat page /other-businesses',
      (pages) => {
        pages.splice(3, 0, { path: '/between', components: [question('between')] })
      }
    ],
    [
      'item pages must directly follow their repeat page /other-businesses',
      (pages) => {
        const [itemPage] = pages.splice(3, 1)
        pages.unshift(itemPage)
      }
    ],
    [
      'item pages cannot have a condition',
      (pages) => {
        pages[3].condition = 'isTractor'
      }
    ],
    [
      'item pages must have the same section as their repeat page',
      (pages) => {
        delete pages[3].section
      }
    ],
    [
      'item pages must have at least one question',
      (pages) => {
        pages[3].components.pop()
      }
    ],
    [
      'item pages cannot have a FileUploadField component',
      (pages) => {
        pages[3].components.push({ type: 'FileUploadField', name: 'evidence', title: 'Evidence' })
      }
    ],
    [
      'item pages cannot have a PaymentField component',
      (pages) => {
        pages[2].components.push({ type: 'PaymentField', name: 'fee', title: 'Fee' })
      }
    ],
    [
      'a repeat page with item pages must have config.list',
      (pages) => {
        delete pages[1].config
      }
    ],
    [
      'component name businessName is used more than once across the repeat page and its item pages',
      (pages) => {
        pages[3].components[1].name = 'businessName'
      }
    ]
  ])('rejects a definition where %s', (reason, change) => {
    expect(validate(change)).toThrow(expect.objectContaining({ details: expect.objectContaining({ reason }) }))
    expect(validate(change)).toThrow(SystemError)
  })

  it('checks a definition when the forms service configures it', () => {
    const definition = hoistPageConfig(repeater())
    definition.pages[3].condition = 'isTractor'

    expect(() => configureFormDefinition(definition)).toThrow(
      expect.objectContaining({ message: 'Invalid multi-page repeater on page /business-irrigated-land' })
    )
  })
})
