import { validateMultiPageRepeaters } from './validate-multi-page-repeaters.js'
import { configureFormDefinition, hoistPageConfig } from './services/form.js'
import { SystemError } from '../utils/errors/SystemError.js'

const question = (name) => ({ type: 'TextField', name, title: name })

const repeater = () => ({
  pages: [
    { path: '/start', components: [question('applicant')] },
    {
      path: '/vehicles',
      controller: 'RepeatPageController',
      section: 'vehicles',
      repeat: { options: { name: 'vehicles', title: 'Vehicle' }, schema: { min: 1, max: 5 } },
      components: [question('vehicleType')]
    },
    {
      path: '/vehicle-use',
      controller: 'RepeatItemPageController',
      section: 'vehicles',
      config: { repeatPage: '/vehicles' },
      components: [question('vehicleUses')]
    },
    {
      path: '/vehicle-cost',
      controller: 'RepeatItemPageController',
      section: 'vehicles',
      config: { repeatPage: '/vehicles' },
      components: [{ type: 'Html', name: 'vehicleType', content: '<p>Guidance</p>' }, question('vehicleCost')]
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
      'item pages must directly follow their repeat page /vehicles',
      (pages) => {
        pages.splice(3, 0, { path: '/between', components: [question('between')] })
      }
    ],
    [
      'item pages must directly follow their repeat page /vehicles',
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
      'component name vehicleType is used more than once across the repeat page and its item pages',
      (pages) => {
        pages[3].components[1].name = 'vehicleType'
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
      expect.objectContaining({ message: 'Invalid multi-page repeater on page /vehicle-cost' })
    )
  })
})
