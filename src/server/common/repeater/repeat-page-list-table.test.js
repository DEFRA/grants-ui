// @vitest-environment node
// Imported first: it loads the engine before the controllers that extend it.
import {
  LINEAR_JOURNEY,
  TASK_LIST_JOURNEY,
  BUSINESS_1,
  BUSINESS_2,
  completeBusiness,
  createCardListJourney,
  createRepeaterJourney,
  cropsAnswers,
  detailsAnswers,
  detailsOnlyBusiness,
  landAnswers
} from './multi-page-repeat.test-helpers.js'
import { evaluateTemplate } from '@defra/forms-engine-plugin/engine/helpers.js'

vi.unmock('@defra/forms-model')
vi.mock('@defra/forms-engine-plugin/controllers/QuestionPageController.js', () =>
  vi.importActual('@defra/forms-engine-plugin/engine/pageControllers/QuestionPageController.js')
)
vi.mock('@defra/forms-engine-plugin/controllers/SummaryPageController.js', () =>
  vi.importActual('@defra/forms-engine-plugin/engine/pageControllers/SummaryPageController.js')
)

const LIST = '/grant/other-businesses/summary'
const LIST_FROM_CHECK_ANSWERS = `${LIST}?returnUrl=%2Fgrant%2Fsummary`
const post = (payload) => ({ method: 'post', payload })
const continueFromList = post({ action: 'continue' })
const linkClasses = 'govuk-link--no-visited-state'

const columns = [
  { title: 'Business name', component: 'businessName' },
  { title: 'Postcode', component: 'businessPostcode' }
]
const fullList = {
  title: 'Other businesses you are sharing water with',
  intro: '<p class="govuk-body">Add each business sharing water with {{ projectName }}.</p>',
  addText: 'Add a business',
  continueText: 'Save and continue',
  columns
}

const withList = (list) => (definition) => {
  definition.pages.find(({ path }) => path === '/other-businesses').config = { list }
}
const singlePage = (list) => (definition) => {
  definition.pages = definition.pages.filter(({ controller }) => controller !== 'RepeatItemPageController')
  if (list) {
    withList(list)(definition)
  }
}
const cellTexts = (viewModel) => viewModel.listTable.rows.map(({ cells }) => cells.map(({ text }) => text))

describe('list table for a single-page repeater', () => {
  it('shows the configured heading, intro, add label, columns and a row for each item', async () => {
    const journey = createRepeaterJourney(LINEAR_JOURNEY, singlePage(fullList))
    journey.setBusinesses([
      detailsOnlyBusiness(BUSINESS_1),
      { ...detailsOnlyBusiness(BUSINESS_2), businessName: 'West Farm Ltd', businessPostcode: 'WF1 2BB' }
    ])

    const { viewName, viewModel } = await journey.dispatch(LIST)

    expect(viewName).toBe('repeat-list-table')
    expect(viewModel.pageTitle).toBe('Other businesses you are sharing water with')
    expect(viewModel.listTable).toMatchObject({
      intro: '<p class="govuk-body">Add each business sharing water with Test project.</p>',
      addText: 'Add a business',
      continueText: 'Save and continue',
      caption: 'You have added 2 businesses',
      headings: ['Business name', 'Postcode']
    })
    expect(cellTexts(viewModel)).toEqual([
      ['East Farm Ltd', 'LS8 1AA'],
      ['West Farm Ltd', 'WF1 2BB']
    ])
    expect(viewModel.listTable.rows[1]).toMatchObject({
      id: 'item-2',
      incomplete: false,
      actions: [
        {
          text: 'Change',
          href: `/grant/other-businesses/${BUSINESS_2}?returnUrl=%2Fgrant%2Fother-businesses%2Fsummary`,
          visuallyHiddenText: 'Business 2',
          classes: linkClasses
        },
        {
          text: 'Remove',
          href: `/grant/other-businesses/${BUSINESS_2}/confirm-delete`,
          visuallyHiddenText: 'Business 2',
          classes: linkClasses
        }
      ]
    })
  })

  it('keeps the standard heading and add label, and offers Remove for the only item', async () => {
    const journey = createRepeaterJourney(LINEAR_JOURNEY, singlePage({ columns }))
    journey.setBusinesses([detailsOnlyBusiness(BUSINESS_1)])

    const { viewModel } = await journey.dispatch(LIST)

    expect(viewModel.pageTitle).toBe('You have added 1 business')
    expect(viewModel.listTable.intro).toBeUndefined()
    expect(viewModel.listTable.addText).toBeUndefined()
    expect(viewModel.listTable.caption).toBeUndefined()
    expect(viewModel.listTable.emptyText).toBe('You have not added any businesses')
    expect(viewModel.listTable.rows[0].actions.map(({ text }) => text)).toEqual(['Change', 'Remove'])
  })

  it('escapes an answer used in the intro, keeping the configured markup', async () => {
    const journey = createRepeaterJourney(
      LINEAR_JOURNEY,
      singlePage({ ...fullList, intro: '<p class="govuk-body">{{ otherBusinesses[0].businessName }}</p>' })
    )
    journey.setBusinesses([{ ...detailsOnlyBusiness(BUSINESS_1), businessName: '<b>East</b> Farm' }])

    const { viewModel } = await journey.dispatch(LIST)

    expect(viewModel.listTable.intro).toBe('<p class="govuk-body">&lt;b&gt;East&lt;/b&gt; Farm</p>')
  })

  it('returns to the list after an item is changed', async () => {
    const journey = createRepeaterJourney(LINEAR_JOURNEY, singlePage(fullList))
    journey.setBusinesses([detailsOnlyBusiness(BUSINESS_1)])
    const list = await journey.dispatch(LIST)

    const saved = await journey.dispatch(
      list.viewModel.listTable.rows[0].actions[0].href,
      post({ ...detailsAnswers, businessPostcode: 'WF1 2BB' })
    )

    expect(saved.location).toBe(LIST)
    expect(cellTexts((await journey.dispatch(LIST)).viewModel)).toEqual([['East Farm Ltd', 'WF1 2BB']])
  })

  it('shows the limit error on the table when adding past the maximum', async () => {
    const journey = createRepeaterJourney(LINEAR_JOURNEY, singlePage(fullList))
    journey.setBusinesses([1, 2, 3, 4].map((number) => detailsOnlyBusiness(`${number}${BUSINESS_1.slice(1)}`)))

    const result = await journey.dispatch(LIST, post({ action: 'add-another' }))

    expect(result.viewName).toBe('repeat-list-table')
    expect(result.viewModel.errors.map(({ text }) => text)).toEqual(['You can only add up to 4 businesses'])
    expect(result.viewModel.listTable.rows).toHaveLength(4)
  })

  it('shows one part of a compound question as saved, and Not provided when it is blank', async () => {
    const postcodeColumn = { title: 'Site postcode', component: 'siteAddress__postcode' }
    const journey = createRepeaterJourney(LINEAR_JOURNEY, (definition) => {
      singlePage({ columns: [...columns, postcodeColumn] })(definition)
      definition.pages
        .find(({ path }) => path === '/other-businesses')
        .components.push({
          type: 'UkAddressField',
          name: 'siteAddress',
          title: 'Where the water will be used',
          id: '9c1e5c0f-4f0e-4f0b-9d2e-6f2f1c0f7a11',
          options: { required: false }
        })
    })
    const address = (parts) => ({
      siteAddress__uprn: null,
      siteAddress__addressLine1: null,
      siteAddress__addressLine2: null,
      siteAddress__town: null,
      siteAddress__county: null,
      siteAddress__postcode: null,
      ...parts
    })
    journey.setBusinesses([
      {
        ...detailsOnlyBusiness(BUSINESS_1),
        ...address({
          siteAddress__addressLine1: '1 Farm Lane',
          siteAddress__town: 'York',
          siteAddress__postcode: 'YO1 1AA'
        })
      },
      { ...detailsOnlyBusiness(BUSINESS_2), ...address() }
    ])

    const { viewModel } = await journey.dispatch(LIST)

    expect(cellTexts(viewModel)).toEqual([
      ['East Farm Ltd', 'LS8 1AA', 'YO1 1AA'],
      ['East Farm Ltd', 'LS8 1AA', 'Not provided']
    ])
  })

  it('leaves a repeat page without config.list on the standard list', async () => {
    const journey = createCardListJourney(singlePage())
    journey.setBusinesses([detailsOnlyBusiness(BUSINESS_1)])

    const { viewName, viewModel } = await journey.dispatch(LIST)

    expect(viewName).toBe('repeat-list-summary')
    expect(viewModel.listTable).toBeUndefined()
    expect(viewModel.pageTitle).toBe('You have added 1 business')
    expect(viewModel.checkAnswers[0].summaryList.rows).toEqual([
      {
        key: { text: 'Business 1' },
        value: { text: 'East Farm Ltd' },
        actions: {
          items: [
            {
              href: `/grant/other-businesses/${BUSINESS_1}?returnUrl=%2Fgrant%2Fother-businesses%2Fsummary`,
              text: 'Change',
              classes: linkClasses,
              visuallyHiddenText: 'item 1'
            }
          ]
        }
      }
    ])
  })
})

describe('list table for a multi-page repeater', () => {
  it.each([LINEAR_JOURNEY, TASK_LIST_JOURNEY])('shows the table on %s', async (example) => {
    const journey = createRepeaterJourney(example)
    journey.setBusinesses([completeBusiness(BUSINESS_1)])

    const { viewName, viewModel } = await journey.dispatch(LIST)

    expect(viewName).toBe('repeat-list-table')
    expect(viewModel.pageTitle).toBe('Other businesses you are sharing water with')
    expect(viewModel.listTable.headings).toEqual(['Business name', 'Postcode'])
    expect(cellTexts(viewModel)).toEqual([['East Farm Ltd', 'LS8 1AA']])
  })

  it('shows an answer from an item page, formatted as on Check answers', async () => {
    const landColumn = { title: 'Land to be irrigated', component: 'irrigatedArea' }
    const journey = createRepeaterJourney(LINEAR_JOURNEY, withList({ columns: [...columns, landColumn] }))
    journey.setBusinesses([{ ...completeBusiness(BUSINESS_1), irrigatedArea: 2000 }])

    const { viewModel } = await journey.dispatch(LIST)

    expect(cellTexts(viewModel)).toEqual([['East Farm Ltd', 'LS8 1AA', '2,000ha']])
  })

  it('walks every step in order when an item is changed, then returns to the list', async () => {
    const journey = createRepeaterJourney(TASK_LIST_JOURNEY)
    journey.setBusinesses([completeBusiness(BUSINESS_1)])
    const list = await journey.dispatch(LIST)
    expect(list.viewModel.backLink).toEqual({ href: '/grant/tasks', text: 'Back to task list' })
    const fromList = '?returnUrl=%2Fgrant%2Fother-businesses%2Fsummary'

    const details = await journey.dispatch(list.viewModel.listTable.rows[0].actions[0].href, post(detailsAnswers))
    expect(details.location).toBe(`/grant/business-crops/${BUSINESS_1}${fromList}`)
    const crops = await journey.dispatch(
      details.location,
      post({ ...cropsAnswers, cropsIrrigated: ['SOFT_AND_CANE_FRUIT'] })
    )
    expect(crops.location).toBe(`/grant/business-irrigated-land/${BUSINESS_1}${fromList}`)
    const land = await journey.dispatch(crops.location, post(landAnswers))
    expect(land.location).toBe(LIST)

    expect(journey.state().otherBusinesses).toEqual([
      { ...completeBusiness(BUSINESS_1), cropsIrrigated: ['SOFT_AND_CANE_FRUIT'] }
    ])
    expect((await journey.dispatch(LIST, continueFromList)).location).toBe('/grant/tasks')
  })

  it('links Back on a step to the previous step while an item is being changed', async () => {
    const journey = createRepeaterJourney(TASK_LIST_JOURNEY)
    journey.setBusinesses([completeBusiness(BUSINESS_1)])
    const fromList = '?returnUrl=%2Fgrant%2Fother-businesses%2Fsummary'

    const land = await journey.dispatch(`/grant/business-irrigated-land/${BUSINESS_1}${fromList}`)
    expect(land.viewModel.backLink.href).toBe(`/grant/business-crops/${BUSINESS_1}${fromList}`)
    const crops = await journey.dispatch(land.viewModel.backLink.href)
    expect(crops.viewModel.backLink.href).toBe(`/grant/other-businesses/${BUSINESS_1}${fromList}`)
    const details = await journey.dispatch(crops.viewModel.backLink.href)
    expect(details.viewModel.backLink.href).toBe(LIST)
  })

  it('tags an unfinished item in its row and stops Continue with a link to that row', async () => {
    const journey = createRepeaterJourney(TASK_LIST_JOURNEY)
    journey.setBusinesses([completeBusiness(BUSINESS_1), detailsOnlyBusiness(BUSINESS_2)])

    const list = await journey.dispatch(LIST)
    expect(list.viewModel.listTable.rows.map(({ id, incomplete }) => [id, incomplete])).toEqual([
      ['item-1', false],
      ['item-2', true]
    ])

    const blocked = await journey.dispatch(LIST, continueFromList)
    expect(blocked.viewName).toBe('repeat-list-table')
    expect(blocked.viewModel.errors).toEqual([
      expect.objectContaining({ text: 'Complete or remove business 2', href: '#item-2' })
    ])
    expect(blocked.viewModel.listTable.rows).toHaveLength(2)
  })

  it('offers to complete or remove the only item when it stops Continue', async () => {
    const journey = createRepeaterJourney(LINEAR_JOURNEY)
    journey.setBusinesses([detailsOnlyBusiness(BUSINESS_1)])

    const blocked = await journey.dispatch(LIST, continueFromList)

    expect(blocked.viewModel.errors).toEqual([
      expect.objectContaining({ text: 'Complete or remove business 1', href: '#item-1' })
    ])
  })

  it.each([LINEAR_JOURNEY, TASK_LIST_JOURNEY])('links Back on a new item to the list on %s', async (example) => {
    const journey = createRepeaterJourney(example)
    const added = await journey.dispatch(LIST, post({ action: 'add-another' }))

    const addForm = await journey.dispatch(added.location)

    expect(addForm.viewModel.backLink).toEqual({ text: 'Back', href: LIST })
  })

  it('returns to Check answers through the list after an item is changed', async () => {
    const journey = createRepeaterJourney(LINEAR_JOURNEY, withList(fullList))
    journey.setBusinesses([completeBusiness(BUSINESS_1)])
    const list = await journey.dispatch(LIST_FROM_CHECK_ANSWERS)

    const details = await journey.dispatch(list.viewModel.listTable.rows[0].actions[0].href, post(detailsAnswers))
    const crops = await journey.dispatch(details.location, post(cropsAnswers))
    const land = await journey.dispatch(crops.location, post(landAnswers))

    expect(land.location).toBe(LIST_FROM_CHECK_ANSWERS)
    expect((await journey.dispatch(land.location, continueFromList)).location).toBe('/grant/summary')
  })
})

describe('remove page for a list shown as a table', () => {
  const twoBusinesses = [
    { ...completeBusiness(BUSINESS_1), businessName: 'East Farm Ltd' },
    { ...completeBusiness(BUSINESS_2), businessName: '<b>West</b> & Sons' }
  ]
  const openRemovePage = async (journey, itemId) => journey.dispatch(`/grant/other-businesses/${itemId}/confirm-delete`)

  it.each([
    [LINEAR_JOURNEY, undefined, 'Business 1'],
    [TASK_LIST_JOURNEY, 'Other businesses', undefined]
  ])('names the item and returns to the list on %s', async (example, sectionTitle, itemTitle) => {
    const journey = createRepeaterJourney(example)
    journey.setBusinesses(twoBusinesses)

    const { viewName, viewModel } = await openRemovePage(journey, BUSINESS_1)

    expect(viewName).toBe('item-delete')
    expect(evaluateTemplate(viewModel.pageTitle, viewModel.context)).toBe('Remove East Farm Ltd?')
    expect(viewModel).toMatchObject({
      sectionTitle,
      itemTitle,
      confirmation: { html: 'East Farm Ltd will be removed from your application and cannot be undone.' },
      buttonConfirm: { text: 'Remove and continue' },
      buttonCancel: { text: 'Cancel' },
      backLink: { text: 'Back', href: LIST }
    })
  })

  it('escapes the item name', async () => {
    const journey = createRepeaterJourney(LINEAR_JOURNEY)
    journey.setBusinesses(twoBusinesses)

    const { viewModel } = await openRemovePage(journey, BUSINESS_2)

    expect(evaluateTemplate(viewModel.pageTitle, viewModel.context)).toBe('Remove &lt;b&gt;West&lt;/b&gt; &amp; Sons?')
    expect(viewModel.confirmation.html).toMatch(/^&lt;b&gt;West&lt;\/b&gt; &amp; Sons will be removed/)
  })

  it('names an item with no answer in the first column after its item title, which can hold quotes', async () => {
    const journey = createRepeaterJourney(LINEAR_JOURNEY, (definition) => {
      definition.pages.find(({ path }) => path === '/other-businesses').repeat.options.title = '"Shared" business'
    })
    journey.setBusinesses([{ ...completeBusiness(BUSINESS_1), businessName: '' }, completeBusiness(BUSINESS_2)])

    const { viewModel } = await openRemovePage(journey, BUSINESS_1)

    expect(evaluateTemplate(viewModel.pageTitle, viewModel.context)).toBe('Remove &#34;Shared&#34; business 1?')
    expect(viewModel.confirmation.html).toMatch(/^&#34;Shared&#34; business 1 will be removed/)
  })

  it('keeps the engine remove page for a repeat page without config.list', async () => {
    const journey = createCardListJourney()
    journey.setBusinesses(twoBusinesses)

    const { viewModel } = await openRemovePage(journey, BUSINESS_1)

    expect(viewModel).toMatchObject({
      pageTitle: 'Are you sure you want to remove this business?',
      itemTitle: 'Business 1',
      buttonConfirm: { text: 'Remove' }
    })
    expect(viewModel.confirmation).toBeUndefined()
  })
})
