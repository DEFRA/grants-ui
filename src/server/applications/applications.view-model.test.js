import { expect, it, vi } from 'vitest'
import { buildApplicationsViewModel, buildSelectorRows } from './applications.view-model.js'

vi.mock('../common/helpers/feedback-survey.js', () => ({
  buildFeedbackSurveyUrl: vi.fn(() => 'https://survey.example')
}))
vi.mock('../common/helpers/application-window.js', () => ({ isApplicationWindowOpen: vi.fn(() => true) }))

const request = {
  params: { slug: 'test-grant' },
  url: new URL('https://grants.example/test-grant/applications'),
  app: {}
}
const definition = { name: 'Test grant', metadata: { allowMultipleApplications: true } }
const rules = [
  { fromGrantsStatus: 'SUBMITTED', gasStatus: 'APPLICATION_AMEND', toGrantsStatus: 'REOPENED', toPath: '/summary' },
  { fromGrantsStatus: 'default', gasStatus: 'default', toGrantsStatus: 'SUBMITTED', toPath: '/confirmation' }
]
const submitted = { applicationRef: 'REF-1', applicationStatus: 'SUBMITTED', submittedAt: '2026-03-01T12:00:00Z' }

/** The view model of the selector listing the given applications with the given GAS statuses and rules. */
const viewModelFor = (applications, gas) =>
  buildApplicationsViewModel(request, definition, buildSelectorRows(applications, gas))

it.each([
  [
    'its own rules confirm it submitted',
    { rules, ownMajor: true },
    'RECEIVED',
    'Submitted',
    '/test-grant/print-submitted-application?ref=REF-1'
  ],
  [
    'only hint rules confirm it submitted',
    { rules, ownMajor: false },
    'RECEIVED',
    'Submitted',
    '/test-grant?ref=REF-1'
  ],
  [
    'hint rules say it is returned',
    { rules, ownMajor: false },
    'APPLICATION_AMEND',
    'Submitted',
    '/test-grant?ref=REF-1'
  ],
  ['it has no rules', undefined, 'APPLICATION_AMEND', 'Submitted', '/test-grant?ref=REF-1'],
  ['GAS could not be read', { rules, ownMajor: true }, undefined, 'Submitted', '/test-grant?ref=REF-1']
])(
  'opens a submitted application as its print view only when %s',
  (_, applicationRules, gasStatus, statusText, href) => {
    const viewModel = viewModelFor([submitted], {
      gasStatuses: new Map(gasStatus ? [['REF-1', gasStatus]] : []),
      postSubmissionRules: new Map(applicationRules ? [['REF-1', applicationRules]] : [])
    })

    expect(viewModel.applications).toEqual([expect.objectContaining({ referenceNumber: 'REF-1', statusText, href })])
  }
)

it('shows no submitted date for a returned application and keeps it for a submitted one', () => {
  const viewModel = viewModelFor([submitted, { ...submitted, applicationRef: 'REF-2' }], {
    gasStatuses: new Map([
      ['REF-1', 'APPLICATION_AMEND'],
      ['REF-2', 'RECEIVED']
    ]),
    postSubmissionRules: new Map([
      ['REF-1', { rules, ownMajor: true }],
      ['REF-2', { rules, ownMajor: true }]
    ])
  })

  expect(viewModel.applications.map(({ submittedAt, actionText }) => ({ submittedAt, actionText }))).toEqual([
    { submittedAt: null, actionText: 'Continue application' },
    { submittedAt: '2026-03-01T12:00:00Z', actionText: 'View application' }
  ])
})

const withdrawalRule = {
  fromGrantsStatus: 'SUBMITTED,REOPENED',
  gasStatus: 'STATUS_APPLICATION_WITHDRAWN,APPLICATION_WITHDRAWN',
  toGrantsStatus: 'CLEARED',
  toPath: '/start'
}

it('shows a submitted application GAS has withdrawn as withdrawn, with no action, under its own rules', () => {
  const viewModel = viewModelFor([submitted], {
    gasStatuses: new Map([['REF-1', 'STATUS_APPLICATION_WITHDRAWN']]),
    postSubmissionRules: new Map([['REF-1', { rules: [withdrawalRule, ...rules], ownMajor: true }]])
  })

  expect(viewModel.applications).toEqual([
    expect.objectContaining({
      referenceNumber: 'REF-1',
      statusText: 'Withdrawn',
      statusClasses: 'govuk-tag--grey',
      actionText: null,
      href: null,
      submittedAt: '2026-03-01T12:00:00Z'
    })
  ])
})

it('leaves a withdrawal only hint rules report to the status redirect, like an unread GAS status', () => {
  const viewModel = viewModelFor([submitted], {
    gasStatuses: new Map([['REF-1', 'STATUS_APPLICATION_WITHDRAWN']]),
    postSubmissionRules: new Map([['REF-1', { rules: [withdrawalRule, ...rules], ownMajor: false }]])
  })

  expect(viewModel.applications).toEqual([
    expect.objectContaining({ statusText: 'Submitted', actionText: 'View application', href: '/test-grant?ref=REF-1' })
  ])
})

it('keeps a submitted application submitted when its rules do not clear the GAS status', () => {
  const viewModel = viewModelFor([submitted], {
    gasStatuses: new Map([['REF-1', 'APPLICATION_WITHDRAWN']]),
    postSubmissionRules: new Map([['REF-1', { rules, ownMajor: true }]])
  })

  expect(viewModel.applications).toEqual([
    expect.objectContaining({
      statusText: 'Submitted',
      actionText: 'View application',
      href: '/test-grant/print-submitted-application?ref=REF-1'
    })
  ])
})
