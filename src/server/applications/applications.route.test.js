import { describe, it, expect, vi, beforeEach } from 'vitest'
import { listApplicationsRoute, startApplicationRoute } from './applications.route.js'
import {
  fetchLatestDefinitionFromApi,
  listApplicationsFromApi
} from '../common/helpers/state/fetch-saved-state-helper.js'
import { getRoutingDefinition } from '../common/helpers/definition/routing-definition.js'
import { getFormsCacheService } from '../common/helpers/forms-cache/forms-cache.js'
import { setReferenceNumber } from '../common/helpers/state/get-cache-key-helper.js'
import { isApplicationWindowOpen } from '../common/helpers/application-window.js'
import { readGasStatuses } from './services/gas-status.service.js'
import agreements from '~/src/config/agreements.js'
import { loadSharedRedirectRules } from '../common/forms/services/form.js'

vi.mock('../common/helpers/state/fetch-saved-state-helper.js', () => ({
  listApplicationsFromApi: vi.fn(),
  fetchLatestDefinitionFromApi: vi.fn()
}))
vi.mock('../common/helpers/logging/log.js', async () => {
  const { mockLogHelper } = await import('~/src/__mocks__')
  return mockLogHelper()
})
vi.mock('./services/gas-status.service.js', () => ({ readGasStatuses: vi.fn() }))
vi.mock('../common/forms/services/form.js', () => ({
  loadSharedRedirectRules: vi.fn(),
  mergeGrantRedirectRules: vi.fn((grantRules, sharedRules) => ({ ...sharedRules, ...grantRules }))
}))
vi.mock('../common/helpers/auth/get-auth-identifiers.js', () => ({
  getAuthenticatedCrn: vi.fn(() => 'crn-1'),
  getAuthenticatedSbi: vi.fn(() => 'sbi-1')
}))
vi.mock('../common/helpers/state/state-with-definition-context.js', () => ({
  resolveVersion: vi.fn(() => '1.0.0')
}))
vi.mock('../common/helpers/definition/routing-definition.js', () => ({ getRoutingDefinition: vi.fn() }))
vi.mock('../common/helpers/forms-cache/forms-cache.js', () => ({ getFormsCacheService: vi.fn() }))
vi.mock('../common/helpers/state/get-cache-key-helper.js', () => ({
  setReferenceNumber: vi.fn()
}))
vi.mock('../common/helpers/application-window.js', () => ({ isApplicationWindowOpen: vi.fn() }))
const definition = {
  name: 'Test grant',
  metadata: { allowMultipleApplications: true },
  startPage: '/start',
  pages: []
}
const sharedRedirectRules = {
  postSubmission: [
    {
      fromGrantsStatus: 'SUBMITTED,REOPENED',
      gasStatus: 'APPLICATION_WITHDRAWN',
      toGrantsStatus: 'CLEARED',
      toPath: '/start'
    },
    { fromGrantsStatus: 'SUBMITTED', gasStatus: 'APPLICATION_AMEND', toGrantsStatus: 'REOPENED', toPath: '/summary' },
    {
      fromGrantsStatus: 'SUBMITTED',
      gasStatus: 'OFFER_SENT,OFFER_WITHDRAWN,OFFER_ACCEPTED',
      toGrantsStatus: 'SUBMITTED',
      toPath: agreements.get('baseUrl')
    },
    { fromGrantsStatus: 'default', gasStatus: 'default', toGrantsStatus: 'SUBMITTED', toPath: '/confirmation' }
  ]
}
let request
let h
let cache
beforeEach(() => {
  vi.clearAllMocks()
  request = { params: { slug: 'test-grant' }, app: {}, yar: { clear: vi.fn() }, server: {} }
  h = {
    view: vi.fn().mockReturnThis(),
    header: vi.fn().mockReturnThis(),
    redirect: vi.fn().mockReturnThis(),
    code: vi.fn().mockReturnThis()
  }
  cache = { setState: vi.fn() }
  getFormsCacheService.mockReturnValue(cache)
  getRoutingDefinition.mockResolvedValue({ definition: { major: 1, definition } })
  listApplicationsFromApi.mockResolvedValue([])
  fetchLatestDefinitionFromApi.mockResolvedValue(null)
  readGasStatuses.mockResolvedValue(new Map())
  loadSharedRedirectRules.mockResolvedValue(sharedRedirectRules)
  isApplicationWindowOpen.mockReturnValue(true)
})
it('lists the current business and grant with grant-root links and meaningful statuses', async () => {
  const applications = [
    { applicationRef: 'REF-1', applicationStatus: null },
    { applicationRef: 'REF-2', applicationStatus: 'SUBMITTED', pinnedMajor: 1, submittedAt: '2026-03-01T12:00:00Z' },
    { applicationRef: 'REF-3', applicationStatus: 'REOPENED', submittedAt: '2026-02-01T12:00:00Z' }
  ]
  listApplicationsFromApi.mockResolvedValue(applications)
  await listApplicationsRoute.handler(request, h)
  expect(listApplicationsFromApi).toHaveBeenCalledWith({ crn: 'crn-1', sbi: 'sbi-1', grantCode: 'test-grant' })
  // only the submitted application is checked against GAS
  expect(readGasStatuses).toHaveBeenCalledWith(request, 'test-grant', [applications[1]])
  expect(h.header).toHaveBeenCalledWith('Cache-Control', 'no-store')
  expect(h.view).toHaveBeenCalledWith(
    'applications',
    expect.objectContaining({
      schemeName: 'Test grant',
      canStartApplication: true,
      applications: [
        expect.objectContaining({
          referenceNumber: 'REF-1',
          statusText: 'Draft',
          actionText: 'Continue application',
          href: '/test-grant?ref=REF-1'
        }),
        expect.objectContaining({
          statusText: 'Submitted',
          actionText: 'View application',
          submittedAt: '2026-03-01T12:00:00Z',
          href: '/test-grant?ref=REF-2'
        }),
        expect.objectContaining({
          statusText: 'Returned for amendments',
          actionText: 'Continue application',
          submittedAt: null,
          href: '/test-grant?ref=REF-3'
        })
      ]
    })
  )
})

it('shows a submitted application GAS has returned for amendments as returned, without writing anything', async () => {
  listApplicationsFromApi.mockResolvedValue([
    { applicationRef: 'REF-1', applicationStatus: 'SUBMITTED', pinnedMajor: 1, submittedAt: '2026-03-01T12:00:00Z' }
  ])
  readGasStatuses.mockResolvedValue(new Map([['REF-1', 'APPLICATION_AMEND']]))
  await listApplicationsRoute.handler(request, h)
  expect(h.view).toHaveBeenCalledWith(
    'applications',
    expect.objectContaining({
      applications: [
        expect.objectContaining({
          referenceNumber: 'REF-1',
          statusText: 'Returned for amendments',
          actionText: 'Continue application',
          submittedAt: null,
          href: '/test-grant?ref=REF-1'
        })
      ]
    })
  )
  expect(cache.setState).not.toHaveBeenCalled()
  expect(listApplicationsFromApi).toHaveBeenCalledTimes(1)
})

it.each([
  ['RECEIVED', '/test-grant/print-submitted-application?ref=REF-1'],
  ['OFFER_SENT', '/test-grant?ref=REF-1']
])(
  'keeps a submitted application as Submitted when GAS answers %s and links it to %s: only a confirmed submission opens as its print view',
  async (gasStatus, href) => {
    listApplicationsFromApi.mockResolvedValue([
      { applicationRef: 'REF-1', applicationStatus: 'SUBMITTED', pinnedMajor: 1, submittedAt: '2026-03-01T12:00:00Z' }
    ])
    readGasStatuses.mockResolvedValue(new Map([['REF-1', gasStatus]]))
    await listApplicationsRoute.handler(request, h)
    expect(h.view).toHaveBeenCalledWith(
      'applications',
      expect.objectContaining({
        applications: [
          expect.objectContaining({
            statusText: 'Submitted',
            actionText: 'View application',
            submittedAt: '2026-03-01T12:00:00Z',
            href
          })
        ]
      })
    )
  }
)

it("reads the GAS answer through the grant's own post-submission rules when it overrides the shared ones", async () => {
  getRoutingDefinition.mockResolvedValue({
    definition: {
      major: 1,
      definition: {
        ...definition,
        metadata: {
          ...definition.metadata,
          grantRedirectRules: {
            postSubmission: [
              { fromGrantsStatus: 'SUBMITTED', gasStatus: 'SENT_BACK', toGrantsStatus: 'REOPENED', toPath: '/tasks' }
            ]
          }
        }
      }
    }
  })
  listApplicationsFromApi.mockResolvedValue([
    { applicationRef: 'REF-1', applicationStatus: 'SUBMITTED', pinnedMajor: 1 },
    { applicationRef: 'REF-2', applicationStatus: 'SUBMITTED', pinnedMajor: 1 }
  ])
  readGasStatuses.mockResolvedValue(
    new Map([
      ['REF-1', 'SENT_BACK'],
      ['REF-2', 'APPLICATION_AMEND']
    ])
  )
  await listApplicationsRoute.handler(request, h)
  expect(h.view).toHaveBeenCalledWith(
    'applications',
    expect.objectContaining({
      applications: [
        expect.objectContaining({ referenceNumber: 'REF-1', statusText: 'Returned for amendments' }),
        expect.objectContaining({ referenceNumber: 'REF-2', statusText: 'Submitted' })
      ]
    })
  )
})
it("reads each submitted application's GAS answer under the rules of its own grant major, read once per other major", async () => {
  const sentBackReopens = {
    fromGrantsStatus: 'SUBMITTED',
    gasStatus: 'SENT_BACK',
    toGrantsStatus: 'REOPENED',
    toPath: '/tasks'
  }
  getRoutingDefinition.mockResolvedValue({
    definition: {
      major: 2,
      definition: {
        ...definition,
        metadata: { ...definition.metadata, grantRedirectRules: { postSubmission: [sentBackReopens] } }
      }
    }
  })
  // Major 1 never overrode the shared rules: SENT_BACK is not a return there, APPLICATION_AMEND is.
  fetchLatestDefinitionFromApi.mockResolvedValue({ major: 1, definition: { metadata: {} } })
  listApplicationsFromApi.mockResolvedValue([
    { applicationRef: 'REF-1', applicationStatus: 'SUBMITTED', pinnedMajor: 1, grantVersion: '1.4.2' },
    { applicationRef: 'REF-2', applicationStatus: 'SUBMITTED', pinnedMajor: 1, grantVersion: '1.3.0' },
    { applicationRef: 'REF-3', applicationStatus: 'SUBMITTED', pinnedMajor: 2, grantVersion: '2.0.0' }
  ])
  readGasStatuses.mockResolvedValue(
    new Map([
      ['REF-1', 'SENT_BACK'],
      ['REF-2', 'APPLICATION_AMEND'],
      ['REF-3', 'SENT_BACK']
    ])
  )
  await listApplicationsRoute.handler(request, h)
  expect(fetchLatestDefinitionFromApi).toHaveBeenCalledTimes(1)
  expect(fetchLatestDefinitionFromApi).toHaveBeenCalledWith('test-grant', { major: 1 })
  expect(h.view).toHaveBeenCalledWith(
    'applications',
    expect.objectContaining({
      applications: [
        expect.objectContaining({
          referenceNumber: 'REF-1',
          statusText: 'Submitted',
          href: '/test-grant/print-submitted-application?ref=REF-1'
        }),
        expect.objectContaining({
          referenceNumber: 'REF-2',
          statusText: 'Returned for amendments',
          href: '/test-grant?ref=REF-2'
        }),
        expect.objectContaining({
          referenceNumber: 'REF-3',
          statusText: 'Returned for amendments',
          href: '/test-grant?ref=REF-3'
        })
      ]
    })
  )
})

it.each([
  ['the definition of its major cannot be read', { pinnedMajor: 0 }],
  ['the backend lists it without a pinned major', {}]
])('shows a submitted application by its stored status, linked to the grant root, when %s', async (_, pinning) => {
  fetchLatestDefinitionFromApi.mockRejectedValue(new Error('backend down'))
  listApplicationsFromApi.mockResolvedValue([
    { applicationRef: 'REF-1', applicationStatus: 'SUBMITTED', submittedAt: '2026-03-01T12:00:00Z', ...pinning },
    { applicationRef: 'REF-2', applicationStatus: 'SUBMITTED', submittedAt: '2026-03-01T12:00:00Z', ...pinning }
  ])
  readGasStatuses.mockResolvedValue(
    new Map([
      ['REF-1', 'APPLICATION_AMEND'],
      ['REF-2', 'RECEIVED']
    ])
  )
  await listApplicationsRoute.handler(request, h)
  expect(readGasStatuses.mock.calls[0][2]).toHaveLength(2)
  expect(h.view).toHaveBeenCalledWith(
    'applications',
    expect.objectContaining({
      // Only the selector's own rules are at hand, which may not be the application's: no verdict, the redirect decides.
      applications: [
        expect.objectContaining({
          referenceNumber: 'REF-1',
          statusText: 'Submitted',
          actionText: 'View application',
          href: '/test-grant?ref=REF-1'
        }),
        expect.objectContaining({
          referenceNumber: 'REF-2',
          statusText: 'Submitted',
          actionText: 'View application',
          href: '/test-grant?ref=REF-2'
        })
      ]
    })
  )
})

it('creates a fresh reference without copying the existing application or clearing authentication', async () => {
  await startApplicationRoute.handler(request, h)
  const state = cache.setState.mock.calls[0][1]
  expect(cache.setState.mock.calls[0][2]).toEqual({ failOnError: true, allowMultipleApplications: true })
  expect(Object.keys(state)).toEqual(['$$__referenceNumber'])
  expect(state.$$__referenceNumber).toBeTruthy()
  expect(setReferenceNumber).toHaveBeenCalledWith(request, state.$$__referenceNumber)
  expect(h.redirect).toHaveBeenCalledWith(`/test-grant?ref=${encodeURIComponent(state.$$__referenceNumber)}`)
  expect(h.code).toHaveBeenCalledWith(303)
  expect(request.yar.clear).not.toHaveBeenCalledWith('sbi')
})
it('does not select a reference when persistence fails', async () => {
  cache.setState.mockRejectedValue(new Error('Backend unavailable'))
  await expect(startApplicationRoute.handler(request, h)).rejects.toThrow('Backend unavailable')
  expect(setReferenceNumber).toHaveBeenCalledExactlyOnceWith(request)
  expect(h.redirect).not.toHaveBeenCalled()
})
it('blocks selector and creation for single-application grants', async () => {
  getRoutingDefinition.mockResolvedValue({ definition: { definition: { metadata: {} } } })
  for (const route of [listApplicationsRoute, startApplicationRoute]) {
    await expect(route.handler(request, h)).rejects.toMatchObject({ details: { status: 404 } })
  }
  expect(cache.setState).not.toHaveBeenCalled()
  expect(listApplicationsFromApi).not.toHaveBeenCalled()
})
it('blocks creation when the application window is closed', async () => {
  isApplicationWindowOpen.mockReturnValue(false)
  await startApplicationRoute.handler(request, h)
  expect(cache.setState).not.toHaveBeenCalled()
  expect(h.redirect).toHaveBeenCalledWith('/test-grant/application-window-closed')
})

it('uses the scheme short name and configured support email on the selector', async () => {
  getRoutingDefinition.mockResolvedValue({
    definition: {
      definition: {
        ...definition,
        metadata: { ...definition.metadata, shortName: 'Water Management grant', supportEmail: 'support@example.test' }
      }
    }
  })
  await listApplicationsRoute.handler(request, h)
  expect(h.view).toHaveBeenCalledWith(
    'applications',
    expect.objectContaining({
      pageTitle: 'Manage your Water Management grant applications',
      serviceName: 'Water Management grant',
      supportEmail: 'support@example.test'
    })
  )
})

it.each(['CLAIM_STARTED', 'CLAIM_SUBMITTED'])(
  'shows %s as Submitted with a claim link to the grant root',
  async (applicationStatus) => {
    listApplicationsFromApi.mockResolvedValue([{ applicationRef: 'REF-1', applicationStatus }])
    await listApplicationsRoute.handler(request, h)
    expect(h.view).toHaveBeenCalledWith(
      'applications',
      expect.objectContaining({
        applications: [
          expect.objectContaining({ statusText: 'Submitted', actionText: 'View claim', href: '/test-grant?ref=REF-1' })
        ]
      })
    )
  }
)
it('keeps selector creation available without granular role checks', async () => {
  getRoutingDefinition.mockResolvedValue({
    definition: {
      definition: {
        ...definition,
        metadata: { ...definition.metadata, permissions: { enforce: true, resource: 'csApplications' } }
      }
    }
  })
  request.can = vi.fn(() => false)
  await listApplicationsRoute.handler(request, h)
  expect(h.view).toHaveBeenCalledWith('applications', expect.objectContaining({ canStartApplication: true }))
  await startApplicationRoute.handler(request, h)
  expect(cache.setState).toHaveBeenCalledTimes(1)
  expect(request.can).not.toHaveBeenCalled()
})

it('does not manufacture form state or a form model when displaying the selector', async () => {
  await listApplicationsRoute.handler(request, h)
  expect(request.app.model).toBeUndefined()
  expect(request.app.stateWithDefinition).toBeUndefined()
  expect(isApplicationWindowOpen).toHaveBeenCalledWith(request, definition)
})

it('does not create links for application records with missing references', async () => {
  listApplicationsFromApi.mockResolvedValue([
    { applicationRef: undefined },
    { applicationRef: null },
    { applicationRef: '' },
    { applicationRef: 'REF-VALID' }
  ])
  await listApplicationsRoute.handler(request, h)
  expect(h.view).toHaveBeenCalledWith(
    'applications',
    expect.objectContaining({
      applications: [expect.objectContaining({ href: '/test-grant?ref=REF-VALID' })]
    })
  )
})

it('lists a submitted application GAS has withdrawn as withdrawn with no action, next to a draft, without writing anything', async () => {
  listApplicationsFromApi.mockResolvedValue([
    { applicationRef: 'REF-1', applicationStatus: null },
    { applicationRef: 'REF-2', applicationStatus: 'SUBMITTED', pinnedMajor: 1, submittedAt: '2026-03-01T12:00:00Z' }
  ])
  readGasStatuses.mockResolvedValue(new Map([['REF-2', 'APPLICATION_WITHDRAWN']]))
  await listApplicationsRoute.handler(request, h)
  expect(h.view).toHaveBeenCalledWith(
    'applications',
    expect.objectContaining({
      canStartApplication: true,
      applications: [
        expect.objectContaining({ referenceNumber: 'REF-1', statusText: 'Draft', href: '/test-grant?ref=REF-1' }),
        expect.objectContaining({
          referenceNumber: 'REF-2',
          statusText: 'Withdrawn',
          statusClasses: 'govuk-tag--grey',
          actionText: null,
          href: null,
          submittedAt: '2026-03-01T12:00:00Z'
        })
      ]
    })
  )
  expect(cache.setState).not.toHaveBeenCalled()
})

describe('phases', () => {
  const startsClaim = { fromGrantsStatus: 'SUBMITTED', gasStatus: 'AGREEMENT_ACCEPTED', toPhase: 'claim' }
  const claimDefinition = {
    phaseCode: 'claim',
    major: 1,
    definition: { name: 'Test grant claim', metadata: { shortName: 'Claim' } }
  }
  const submitted = {
    applicationRef: 'REF-1',
    applicationStatus: 'SUBMITTED',
    pinnedMajor: 1,
    submittedAt: '2026-03-01T12:00:00Z'
  }
  const claim = (applicationRef, applicationStatus, submittedAt = null) => ({
    applicationRef,
    applicationStatus,
    submittedAt,
    pinnedMajor: 3,
    phaseCode: 'claim',
    originalApplicationRef: 'REF-1'
  })
  const phaseDefinitionReads = () => fetchLatestDefinitionFromApi.mock.calls.filter(([, options]) => options?.phaseCode)
  const rows = () => h.view.mock.calls[0][1].applications

  beforeEach(() => {
    getRoutingDefinition.mockResolvedValue({
      definition: {
        major: 1,
        definition: {
          ...definition,
          metadata: {
            ...definition.metadata,
            grantRedirectRules: { postSubmission: [startsClaim, ...sharedRedirectRules.postSubmission] }
          }
        }
      }
    })
    fetchLatestDefinitionFromApi.mockImplementation(async (_grantCode, { phaseCode } = {}) =>
      phaseCode === 'claim' ? claimDefinition : null
    )
  })

  it('lists default-phase applications only, and asks GAS and the post-submission rules about them only', async () => {
    const phaseApplication = claim('CLM-1', 'SUBMITTED', '2026-05-01T12:00:00Z')
    listApplicationsFromApi.mockResolvedValue([submitted, phaseApplication])
    readGasStatuses.mockResolvedValue(new Map([['REF-1', 'RECEIVED']]))

    await listApplicationsRoute.handler(request, h)

    expect(rows()).toEqual([expect.objectContaining({ referenceNumber: 'REF-1' })])
    expect(readGasStatuses).toHaveBeenCalledWith(request, 'test-grant', [submitted])
    // the phase application's major 3 would be read for its rules if it were sent to the rules reader
    expect(fetchLatestDefinitionFromApi).not.toHaveBeenCalledWith('test-grant', { major: 3 })
  })

  it('continues the phase application in progress, named by its phase definition', async () => {
    listApplicationsFromApi.mockResolvedValue([submitted, claim('CLM-1', null)])
    readGasStatuses.mockResolvedValue(new Map([['REF-1', 'AGREEMENT_ACCEPTED']]))

    await listApplicationsRoute.handler(request, h)

    expect(rows()).toEqual([
      expect.objectContaining({
        referenceNumber: 'REF-1',
        statusText: 'Submitted',
        submittedAt: '2026-03-01T12:00:00Z',
        actionText: 'Continue Claim',
        href: '/test-grant?ref=CLM-1',
        startPhaseAction: null
      })
    ])
    expect(phaseDefinitionReads()).toEqual([['test-grant', { phaseCode: 'claim' }]])
  })

  it('offers to start the phase its post-submission rule calls for, as a form, without writing anything', async () => {
    listApplicationsFromApi.mockResolvedValue([submitted])
    readGasStatuses.mockResolvedValue(new Map([['REF-1', 'AGREEMENT_ACCEPTED']]))

    await listApplicationsRoute.handler(request, h)

    expect(rows()).toEqual([
      expect.objectContaining({
        referenceNumber: 'REF-1',
        statusText: 'Submitted',
        actionText: 'Start Claim',
        href: null,
        startPhaseAction: '/test-grant/applications/REF-1/phase'
      })
    ])
    expect(cache.setState).not.toHaveBeenCalled()
  })

  it('views the phase application submitted most recently once no phase is in progress or to start', async () => {
    listApplicationsFromApi.mockResolvedValue([
      claim('CLM-2', 'SUBMITTED', '2026-06-01T12:00:00Z'),
      submitted,
      claim('CLM-1', 'SUBMITTED', '2026-05-01T12:00:00Z')
    ])
    readGasStatuses.mockResolvedValue(new Map([['REF-1', 'RECEIVED']]))

    await listApplicationsRoute.handler(request, h)

    expect(rows()).toEqual([
      expect.objectContaining({ referenceNumber: 'REF-1', actionText: 'View Claim', href: '/test-grant?ref=CLM-2' })
    ])
  })

  it.each([
    ['APPLICATION_WITHDRAWN', { statusText: 'Withdrawn', actionText: null, href: null }],
    [
      'APPLICATION_AMEND',
      { statusText: 'Returned for amendments', actionText: 'Continue application', href: '/test-grant?ref=REF-1' }
    ]
  ])('ignores the phases of an application GAS answers %s for', async (gasStatus, row) => {
    listApplicationsFromApi.mockResolvedValue([submitted, claim('CLM-1', null)])
    readGasStatuses.mockResolvedValue(new Map([['REF-1', gasStatus]]))

    await listApplicationsRoute.handler(request, h)

    expect(rows()).toEqual([expect.objectContaining({ referenceNumber: 'REF-1', startPhaseAction: null, ...row })])
    expect(phaseDefinitionReads()).toEqual([])
  })

  it('gives a reopened application none of the phase applications started from its previous reference', async () => {
    const reopened = { applicationRef: 'REF-2', applicationStatus: 'REOPENED', previousReferenceNumber: 'REF-1' }
    listApplicationsFromApi.mockResolvedValue([reopened, claim('CLM-1', null), claim('CLM-2', 'SUBMITTED')])

    await listApplicationsRoute.handler(request, h)

    expect(rows()).toEqual([
      expect.objectContaining({
        referenceNumber: 'REF-2',
        statusText: 'Returned for amendments',
        actionText: 'Continue application',
        href: '/test-grant?ref=REF-2',
        startPhaseAction: null
      })
    ])
    expect(phaseDefinitionReads()).toEqual([])
  })

  it.each([
    ['cannot be read', () => fetchLatestDefinitionFromApi.mockRejectedValue(new Error('backend down'))],
    ['does not exist', () => fetchLatestDefinitionFromApi.mockResolvedValue(null)]
  ])('names a phase whose definition %s by its phase code', async (_, definitionRead) => {
    definitionRead()
    listApplicationsFromApi.mockResolvedValue([submitted])
    readGasStatuses.mockResolvedValue(new Map([['REF-1', 'AGREEMENT_ACCEPTED']]))

    await listApplicationsRoute.handler(request, h)

    expect(rows()).toEqual([expect.objectContaining({ actionText: 'Start claim' })])
  })
})
