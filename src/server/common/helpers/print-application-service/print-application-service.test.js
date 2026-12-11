import {
  buildPrintViewModel,
  enrichDefinitionWithListItems,
  processConfigurablePrintContent
} from './print-application-service.js'
import { ComponentsRegistry } from '../../../confirmation/services/components.registry.js'
import { MOCK_DISPLAY_ONLY_COMPONENTS, MOCK_FORM_ENTRIES } from '~/src/__test-fixtures__/mock-forms-cache.js'
import { MOCK_PAYMENT } from '~/src/__test-fixtures__/mock-payment.js'

vi.mock('../../../confirmation/services/components.registry.js', () => ({
  ComponentsRegistry: {
    replaceComponents: vi.fn((html) => html)
  }
}))

describe('print-application-service', () => {
  describe('buildPrintViewModel', () => {
    const baseParams = {
      definition: {
        pages: [
          {
            title: 'Your details',
            components: [
              { type: 'TextField', name: 'fullName', title: 'Full name' },
              { type: 'EmailAddressField', name: 'email', title: 'Email address' }
            ]
          },
          {
            title: 'About your project',
            components: [
              { type: 'YesNoField', name: 'hasPlanning', title: 'Do you have planning permission?' },
              { type: 'NumberField', name: 'projectCost', title: 'Total project cost' }
            ]
          }
        ]
      },
      answers: {
        fullName: 'Jane Smith',
        email: 'jane@example.com',
        hasPlanning: true,
        projectCost: 50000
      },
      savedState: {},
      referenceNumber: 'REF-123',
      submittedAt: '15 January 2025 at 10:30am',
      slug: MOCK_FORM_ENTRIES.exampleGrant.slug,
      sessionData: {
        contactName: 'Jane Smith',
        businessName: 'Smith Farms',
        sbi: '123456789'
      },
      form: MOCK_FORM_ENTRIES.exampleGrant
    }

    test('should build correct view model from base params', () => {
      const result = buildPrintViewModel(baseParams)

      expect(result.pageTitle).toBe(`${MOCK_FORM_ENTRIES.exampleGrant.title} application`)
      expect(result.serviceName).toBe(MOCK_FORM_ENTRIES.exampleGrant.title)
      expect(result.serviceUrl).toBe(`/${MOCK_FORM_ENTRIES.exampleGrant.slug}`)
      expect(result.referenceNumber).toBe('REF-123')
      expect(result.submittedAt).toBe('15 January 2025 at 10:30am')
      expect(result.breadcrumbs).toEqual([])

      expect(result.applicantDetails).toEqual({
        contactName: 'Jane Smith',
        businessName: 'Smith Farms',
        sbi: '123456789'
      })

      expect(result.sections).toHaveLength(2)
      expect(result.sections[0].title).toBe('Your details')
      expect(result.sections[0].questions).toEqual([
        { label: 'Full name', answer: 'Jane Smith' },
        { label: 'Email address', answer: 'jane@example.com' }
      ])
      expect(result.sections[1].title).toBe('About your project')
      expect(result.sections[1].questions).toEqual([
        { label: 'Do you have planning permission?', answer: 'Yes' },
        { label: 'Total project cost', answer: '50000' }
      ])

      expect(result.landAndActionsSummary).toBeNull()
    })

    test('should default referenceNumber to "Not available" when not provided', () => {
      const result = buildPrintViewModel({
        ...baseParams,
        referenceNumber: undefined
      })

      expect(result.referenceNumber).toBe('Not available')
    })

    test('should expose the provided page so the template can resolve the configured width', () => {
      const page = { path: '/print-submitted-application', def: { metadata: { pageConfig: {} } } }

      const result = buildPrintViewModel({ ...baseParams, page })

      expect(result.page).toBe(page)
    })

    test('should default page to undefined when not provided', () => {
      const result = buildPrintViewModel(baseParams)

      expect(result.page).toBeUndefined()
    })

    test('should exclude pages where no questions have answers', () => {
      const result = buildPrintViewModel({
        ...baseParams,
        answers: { fullName: 'Jane Smith' }
      })

      expect(result.sections).toHaveLength(1)
      expect(result.sections[0].title).toBe('Your details')
    })

    test('should exclude display-only components', () => {
      const displayOnlyAnswers = Object.fromEntries(MOCK_DISPLAY_ONLY_COMPONENTS.map((c) => [c.name, 'some content']))

      const result = buildPrintViewModel({
        ...baseParams,
        definition: {
          pages: [
            {
              title: 'Info page',
              components: [
                ...MOCK_DISPLAY_ONLY_COMPONENTS,
                { type: 'TextField', name: 'realField', title: 'Real field' }
              ]
            }
          ]
        },
        answers: { ...displayOnlyAnswers, realField: 'actual answer' }
      })

      expect(result.sections).toHaveLength(1)
      expect(result.sections[0].questions).toEqual([{ label: 'Real field', answer: 'actual answer' }])
    })

    test('uses the first question title as the section heading for an untitled page', () => {
      const result = buildPrintViewModel({
        ...baseParams,
        definition: {
          pages: [
            {
              title: '',
              components: [
                { type: 'Markdown', name: 'info', title: 'Guidance' },
                { type: 'TextField', name: 'realField', title: 'Real field' }
              ]
            }
          ]
        },
        answers: { realField: 'actual answer' }
      })

      expect(result.sections[0].title).toBe('Real field')
    })

    test('should exclude components with $$-prefixed names', () => {
      const result = buildPrintViewModel({
        ...baseParams,
        definition: {
          pages: [
            {
              title: 'Page 1',
              components: [
                { type: 'TextField', name: '$$internal', title: 'Internal' },
                { type: 'TextField', name: 'visible', title: 'Visible field' }
              ]
            }
          ]
        },
        answers: { $$internal: 'hidden', visible: 'shown' }
      })

      expect(result.sections[0].questions).toEqual([{ label: 'Visible field', answer: 'shown' }])
    })

    test('should skip null or undefined answers while preserving falsy answers', () => {
      const result = buildPrintViewModel({
        ...baseParams,
        definition: {
          pages: [
            {
              title: 'Page 1',
              components: [
                { type: 'TextField', name: 'answered', title: 'Answered' },
                { type: 'TextField', name: 'unanswered', title: 'Unanswered' },
                { type: 'TextField', name: 'nullAnswer', title: 'Null' },
                { type: 'TextField', name: 'falseAnswer', title: 'False' },
                { type: 'NumberField', name: 'zeroAnswer', title: 'Zero' },
                { type: 'TextField', name: 'emptyAnswer', title: 'Empty' }
              ]
            }
          ]
        },
        answers: {
          answered: 'yes',
          unanswered: undefined,
          nullAnswer: null,
          falseAnswer: false,
          zeroAnswer: 0,
          emptyAnswer: ''
        }
      })

      expect(result.sections[0].questions).toEqual([
        { label: 'Answered', answer: 'yes' },
        { label: 'False', answer: 'false' },
        { label: 'Zero', answer: '0' },
        { label: 'Empty', answer: '' }
      ])
    })

    test('should prefer shortDescription over title for question labels', () => {
      const result = buildPrintViewModel({
        ...baseParams,
        definition: {
          pages: [
            {
              title: 'Page 1',
              components: [
                {
                  type: 'NumberField',
                  name: 'amount',
                  title: 'Enter amount that may divert the journey',
                  shortDescription: 'Routing amount'
                },
                { type: 'TextField', name: 'noShortDesc', title: 'Title only' }
              ]
            }
          ]
        },
        answers: { amount: 50000, noShortDesc: 'value' }
      })

      expect(result.sections[0].questions).toEqual([
        { label: 'Routing amount', answer: '50000' },
        { label: 'Title only', answer: 'value' }
      ])
    })

    test('should handle definition with no pages', () => {
      const result = buildPrintViewModel({
        ...baseParams,
        definition: {},
        answers: {}
      })

      expect(result.sections).toEqual([])
    })

    test('should omit all saved form answers when relevant state is empty', () => {
      const result = buildPrintViewModel({ ...baseParams, answers: {}, savedState: baseParams.answers })

      expect(result.sections).toEqual([])
      expect(result.referenceNumber).toBe('REF-123')
      expect(result.submittedAt).toBe(baseParams.submittedAt)
    })

    test('should handle pages with no components', () => {
      const result = buildPrintViewModel({
        ...baseParams,
        definition: { pages: [{ title: 'Empty page' }] },
        answers: {}
      })

      expect(result.sections).toEqual([])
    })

    describe('declarations', () => {
      const definition = {
        pages: [
          {
            title: 'Estimated cost',
            components: [
              {
                type: 'DeclarationField',
                name: 'understandNoGuarantee',
                title: 'Understand no guaranteed success',
                options: { declarationConfirmationLabel: 'I understand there is no guarantee' }
              }
            ]
          }
        ]
      }
      test('shows the confirmation label instead of the saved boolean', () => {
        const result = buildPrintViewModel({ ...baseParams, definition, answers: { understandNoGuarantee: true } })

        expect(result.sections[0].questions).toEqual([
          { label: 'Understand no guaranteed success', answer: 'I understand there is no guarantee' }
        ])
      })
    })

    describe('saved additional answers', () => {
      const definition = {
        sections: [{ id: 'costs', title: 'Project costs' }],
        pages: [
          { path: '/tasks', title: 'Tasks', controller: 'TaskListPageController' },
          { path: '/score-results', title: 'Score results', section: 'costs' },
          { path: '/total-estimated-cost', title: 'Total estimated cost', section: 'costs' },
          { path: '/summary', title: 'Check answers', controller: 'CheckResponsesPageController' }
        ],
        metadata: {
          pageConfig: {
            '/summary': {
              additionalSections: [
                { page: '/score-results', items: [{ title: 'Score', stateValue: 'additionalAnswers.totalScore' }] },
                {
                  page: '/total-estimated-cost',
                  items: [{ title: 'Total estimated cost (£)', stateValue: 'additionalAnswers.totalEstimatedCost' }]
                }
              ]
            }
          }
        }
      }
      const savedState = { additionalAnswers: { totalScore: 0, totalEstimatedCost: 125000 } }

      test('places water-management derived answers in their owning task even without question components', () => {
        const result = buildPrintViewModel({ ...baseParams, definition, savedState, answers: {} })

        expect(result.sections).toEqual([
          {
            title: 'Project costs',
            showLandAndActions: false,
            questions: [
              { label: 'Score', answer: '0' },
              { label: 'Total estimated cost (£)', answer: '125000' }
            ]
          }
        ])
        expect(savedState).toEqual({ additionalAnswers: { totalScore: 0, totalEstimatedCost: 125000 } })
      })

      test('includes additional answers for journeys without a task list', () => {
        const result = buildPrintViewModel({
          ...baseParams,
          definition: { ...definition, pages: definition.pages.slice(1) },
          savedState
        })

        expect(result.sections).toEqual([
          { title: 'Score results', questions: [{ label: 'Score', answer: '0' }] },
          { title: 'Total estimated cost', questions: [{ label: 'Total estimated cost (£)', answer: '125000' }] }
        ])
      })

      test('excludes saved results belonging to pages outside the relevant journey', () => {
        const result = buildPrintViewModel({
          ...baseParams,
          definition,
          savedState,
          relevantPages: [{ path: '/score-results' }]
        })

        expect(result.sections[0].questions).toEqual([{ label: 'Score', answer: '0' }])
      })

      test('renders titled sections, preserves false, and uses the Check answers fallback for missing values', () => {
        const titledDefinition = structuredClone(definition)
        titledDefinition.metadata.pageConfig['/summary'].additionalSections = [
          {
            title: 'Calculated results',
            items: [
              { title: 'Eligible', stateValue: 'additionalAnswers.eligible' },
              { title: 'Missing', stateValue: 'additionalAnswers.missing' },
              { title: 'Empty', stateValue: 'additionalAnswers.empty' }
            ]
          }
        ]
        const result = buildPrintViewModel({
          ...baseParams,
          definition: titledDefinition,
          savedState: { additionalAnswers: { eligible: false, empty: null } }
        })

        expect(result.sections).toEqual([
          {
            title: 'Calculated results',
            questions: [
              { label: 'Eligible', answer: 'false' },
              { label: 'Missing', answer: 'Not provided' },
              { label: 'Empty', answer: 'Not provided' }
            ]
          }
        ])
      })

      test('formats a saved payment total in an additional section', () => {
        const paymentDefinition = structuredClone(definition)
        paymentDefinition.metadata.pageConfig['/summary'].additionalSections = [
          { title: 'Payment', items: [{ title: 'Annual payment', stateValue: 'totalPayment' }] }
        ]
        const result = buildPrintViewModel({
          ...baseParams,
          definition: paymentDefinition,
          savedState: { totalPayment: '£1,500.00' }
        })

        expect(result.sections).toEqual([
          { title: 'Payment', questions: [{ label: 'Annual payment', answer: '£1,500' }] }
        ])
      })

      test('renders a value only once when multiple Check answers pages configure it', () => {
        const repeatedDefinition = structuredClone(definition)
        repeatedDefinition.pages.push({
          path: '/other-summary',
          title: 'Other check answers',
          controller: 'CheckResponsesPageController'
        })
        repeatedDefinition.metadata.pageConfig['/other-summary'] = repeatedDefinition.metadata.pageConfig['/summary']

        const result = buildPrintViewModel({ ...baseParams, definition: repeatedDefinition, savedState })

        expect(result.sections.flatMap((section) => section.questions)).toHaveLength(2)
      })

      test('ignores untitled sections with unknown owners and the total already shown on payment cards', () => {
        const invalidDefinition = structuredClone(definition)
        invalidDefinition.metadata.pageConfig['/summary'].additionalSections = [
          { page: '/unknown', items: [{ title: 'Unknown', stateValue: 'additionalAnswers.totalScore' }] },
          { title: 'Payment', items: [{ title: 'Annual payment', stateValue: 'totalPayment' }] }
        ]
        const result = buildPrintViewModel({
          ...baseParams,
          definition: invalidDefinition,
          savedState: { ...savedState, totalPayment: '£1,500', payment: MOCK_PAYMENT }
        })

        expect(result.sections).toEqual([])
        expect(result.landAndActionsSummary).not.toBeNull()
      })
    })

    const datePartsDefinition = {
      pages: [{ title: 'Dates', components: [{ type: 'DatePartsField', name: 'startDate', title: 'Start date' }] }]
    }

    test.each([
      {
        type: 'DatePartsField',
        name: 'startDate',
        title: 'Start date',
        answers: { startDate__day: 15, startDate__month: 1, startDate__year: 2025 },
        expected: '15 January 2025'
      },
      {
        type: 'MonthYearField',
        name: 'targetMonth',
        title: 'Target month',
        answers: { targetMonth__month: 6, targetMonth__year: 2025 },
        expected: 'June 2025'
      },
      {
        type: 'UkAddressField',
        name: 'businessAddress',
        title: 'Business address',
        answers: {
          businessAddress__addressLine1: '10 Downing Street',
          businessAddress__addressLine2: '',
          businessAddress__town: 'London',
          businessAddress__county: '',
          businessAddress__postcode: 'SW1A 2AA'
        },
        expected: '10 Downing Street, London, SW1A 2AA'
      },
      {
        type: 'EastingNorthingField',
        name: 'siteLocation',
        title: 'Site location',
        answers: { siteLocation__easting: 530000, siteLocation__northing: 180000 },
        expected: '530000, 180000'
      },
      {
        type: 'LatLongField',
        name: 'siteCoordinates',
        title: 'Site coordinates',
        answers: { siteCoordinates__latitude: 51.51945, siteCoordinates__longitude: -0.127758 },
        expected: '51.51945, -0.127758'
      },
      {
        type: 'GeospatialField',
        name: 'features',
        title: 'Mapped locations',
        answers: { features: [{ id: 'a' }, { id: 'b' }] },
        expected: '2 features'
      }
    ])('should resolve and format $type answers', ({ type, name, title, answers, expected }) => {
      const result = buildPrintViewModel({
        ...baseParams,
        definition: { pages: [{ title: 'Page', components: [{ type, name, title }] }] },
        answers
      })

      expect(result.sections).toHaveLength(1)
      expect(result.sections[0].questions).toEqual([{ label: title, answer: expected }])
    })

    test('should exclude composite fields when no flat __ keys are present', () => {
      const result = buildPrintViewModel({
        ...baseParams,
        definition: datePartsDefinition,
        answers: {}
      })

      expect(result.sections).toEqual([])
    })

    test('should prefer direct answer key over flat __ keys for composite fields', () => {
      const result = buildPrintViewModel({
        ...baseParams,
        definition: datePartsDefinition,
        answers: {
          startDate: { day: 1, month: 3, year: 2026 }
        }
      })

      expect(result.sections[0].questions).toEqual([{ label: 'Start date', answer: '1 March 2026' }])
    })

    test.each([
      {
        desc: 'passes through configurablePrintContent',
        field: 'configurablePrintContent',
        input: { html: '<p>Custom print content</p>' },
        expected: { html: '<p>Custom print content</p>' }
      },
      {
        desc: 'passes through applicantDetailsSections',
        field: 'applicantDetailsSections',
        input: {
          person: { rows: [{ key: { text: 'First name' }, value: { text: 'Jane' } }] },
          business: { rows: [{ key: { text: 'Business name' }, value: { text: 'Smith Farms' } }] },
          contact: { rows: [{ key: { text: 'Email address' }, value: { text: 'jane@example.com' } }] }
        },
        expected: {
          person: { rows: [{ key: { text: 'First name' }, value: { text: 'Jane' } }] },
          business: { rows: [{ key: { text: 'Business name' }, value: { text: 'Smith Farms' } }] },
          contact: { rows: [{ key: { text: 'Email address' }, value: { text: 'jane@example.com' } }] }
        }
      },
      {
        desc: 'defaults configurablePrintContent to undefined',
        field: 'configurablePrintContent',
        input: undefined,
        expected: undefined
      },
      {
        desc: 'defaults applicantDetailsSections to undefined',
        field: 'applicantDetailsSections',
        input: undefined,
        expected: undefined
      }
    ])('should resolve $field — $desc', ({ field, input, expected }) => {
      const result = buildPrintViewModel({ ...baseParams, ...(input === undefined ? {} : { [field]: input }) })
      expect(result[field]).toEqual(expected)
    })

    test('should return shared parcel and payment cards when saved state contains payment data', () => {
      const result = buildPrintViewModel({
        ...baseParams,
        savedState: {
          payment: MOCK_PAYMENT
        }
      })

      expect(result.landAndActionsSummary.applicationYearlyPayment).toBe('£1,500')
      expect(result.landAndActionsSummary.parcels).toHaveLength(2)
      expect(result.landAndActionsSummary.parcels[0].reference).toBe('AB1234 0001')
      expect(result.landAndActionsSummary.parcels[0].yearlyPayment).toBe('£1,300')
    })

    test('should render an annual payment of zero', () => {
      const result = buildPrintViewModel({
        ...baseParams,
        savedState: { payment: { annualTotalPence: 0, parcelItems: {}, agreementLevelItems: {} } }
      })

      expect(result.landAndActionsSummary.applicationYearlyPayment).toBe('£0')
    })

    test.each([null, -1, 1.5, '100'])('should reject a malformed annual total of %s', (annualTotalPence) => {
      expect(() =>
        buildPrintViewModel({
          ...baseParams,
          savedState: { payment: { annualTotalPence, parcelItems: {}, agreementLevelItems: {} } }
        })
      ).toThrow('payment.annualTotalPence must be a non-negative integer')
    })

    test.each([
      {
        includeApplicationInTitle: true,
        expectedPageTitle: `${MOCK_FORM_ENTRIES.exampleGrant.title} application`
      },
      {
        includeApplicationInTitle: undefined,
        expectedPageTitle: `${MOCK_FORM_ENTRIES.exampleGrant.title} application`
      },
      {
        includeApplicationInTitle: null,
        expectedPageTitle: `${MOCK_FORM_ENTRIES.exampleGrant.title} application`
      },
      {
        includeApplicationInTitle: 0,
        expectedPageTitle: `${MOCK_FORM_ENTRIES.exampleGrant.title} application`
      },
      {
        includeApplicationInTitle: false,
        expectedPageTitle: MOCK_FORM_ENTRIES.exampleGrant.title
      }
    ])(
      'sets page title to $expectedPageTitle when includeApplicationInTitle is $includeApplicationInTitle',
      ({ includeApplicationInTitle, expectedPageTitle }) => {
        const result = buildPrintViewModel({
          ...baseParams,
          definition: {
            ...baseParams.definition,
            metadata: {
              printPage: {
                includeApplicationInTitle
              }
            }
          }
        })

        expect(result.pageTitle).toBe(expectedPageTitle)
      }
    )
  })

  describe('enrichDefinitionWithListItems', () => {
    test('should resolve list UUID references to items on components', () => {
      const definition = {
        pages: [
          {
            components: [
              { name: 'radios', type: 'RadiosField', list: 'list-uuid-1' },
              { name: 'text', type: 'TextField' }
            ]
          }
        ],
        lists: [
          {
            id: 'list-uuid-1',
            items: [
              { text: 'Option A', value: 'a' },
              { text: 'Option B', value: 'b' }
            ]
          }
        ]
      }

      enrichDefinitionWithListItems(definition)

      expect(definition.pages[0].components[0].items).toEqual([
        { text: 'Option A', value: 'a' },
        { text: 'Option B', value: 'b' }
      ])
      expect(definition.pages[0].components[1].items).toBeUndefined()
    })

    test('should overwrite existing items when list UUID is present', () => {
      const existingItems = [{ text: 'Existing', value: 'existing' }]
      const definition = {
        pages: [
          {
            components: [{ name: 'radios', type: 'RadiosField', list: 'list-uuid-1', items: existingItems }]
          }
        ],
        lists: [{ id: 'list-uuid-1', items: [{ text: 'New', value: 'new' }] }]
      }

      enrichDefinitionWithListItems(definition)

      expect(definition.pages[0].components[0].items).toEqual([{ text: 'New', value: 'new' }])
    })

    test('should handle definition with no lists', () => {
      const definition = {
        pages: [{ components: [{ name: 'field', type: 'RadiosField', list: 'missing-uuid' }] }]
      }

      enrichDefinitionWithListItems(definition)

      expect(definition.pages[0].components[0].items).toBeUndefined()
    })

    test('should handle empty definition', () => {
      const definition = {}
      const result = enrichDefinitionWithListItems(definition)
      expect(result).toBe(definition)
    })

    test('should resolve list with no items to an empty array', () => {
      const definition = {
        pages: [
          {
            components: [{ name: 'radios', type: 'RadiosField', list: 'list-uuid-1' }]
          }
        ],
        lists: [{ id: 'list-uuid-1' }]
      }

      enrichDefinitionWithListItems(definition)

      expect(definition.pages[0].components[0].items).toEqual([])
    })

    test('should handle pages with no components property', () => {
      const definition = {
        pages: [{ title: 'Empty page' }],
        lists: [{ id: 'list-uuid-1', items: [{ text: 'A', value: 'a' }] }]
      }

      const result = enrichDefinitionWithListItems(definition)

      expect(result).toBe(definition)
    })

    test('should ignore non-string list references', () => {
      const definition = {
        pages: [{ components: [{ name: 'field', type: 'RadiosField', list: { nested: true } }] }],
        lists: [{ id: 'some-id', items: [{ text: 'A', value: 'a' }] }]
      }

      enrichDefinitionWithListItems(definition)

      expect(definition.pages[0].components[0].items).toBeUndefined()
    })
  })

  describe('processConfigurablePrintContent', () => {
    beforeEach(() => {
      vi.mocked(ComponentsRegistry.replaceComponents).mockImplementation((html) => html)
    })

    test.each([
      ['undefined', undefined],
      ['has no html', {}]
    ])('should return undefined when configurablePrintContent is %s', (_desc, input) => {
      expect(processConfigurablePrintContent(input, 'test-form')).toBeUndefined()
    })

    test('should replace {{SLUG}} tokens in html', () => {
      const result = processConfigurablePrintContent({ html: '<a href="/{{SLUG}}/help">Help</a>' }, 'my-form')

      expect(result).toEqual({ html: '<a href="/my-form/help">Help</a>' })
    })

    test('should call ComponentsRegistry.replaceComponents', () => {
      ComponentsRegistry.replaceComponents.mockReturnValue('<p>replaced</p>')

      const result = processConfigurablePrintContent({ html: '<p>{{COMPONENT}}</p>' }, 'slug')

      expect(ComponentsRegistry.replaceComponents).toHaveBeenCalledWith('<p>{{COMPONENT}}</p>')
      expect(result).toEqual({ html: '<p>replaced</p>' })
    })
  })
})
