import { beforeEach, describe, expect, it, vi } from 'vitest'
import { generateUniqueReference } from '@defra/forms-engine-plugin/engine/referenceNumbers.js'
import { startPhase } from './phase-start.service.js'
import { loadDefinition } from '../applications.controller.js'
import {
  fetchLatestDefinitionFromApi,
  fetchStateWithDefinitionFromApi,
  listApplicationsFromApi
} from '../../common/helpers/state/fetch-saved-state-helper.js'
import { readGasApplicationStatus } from '../../common/request-pipeline/redirects/forms-status-redirect.js'
import { readPostSubmissionRules } from './post-submission-rules.service.js'
import { getFormsCacheService } from '../../common/helpers/forms-cache/forms-cache.js'
import { log, LogCodes } from '../../common/helpers/logging/log.js'
import { PermissionError } from '../../common/utils/errors/PermissionError.js'
import { SystemError } from '../../common/utils/errors/SystemError.js'
import { recallPhaseApplication } from '../../common/helpers/phases/phase-application.js'
import { getPhaseApplication, getReferenceNumber } from '../../common/helpers/state/get-cache-key-helper.js'

vi.mock('../applications.controller.js', () => ({ loadDefinition: vi.fn() }))
vi.mock('../../common/helpers/state/fetch-saved-state-helper.js', () => ({
  fetchLatestDefinitionFromApi: vi.fn(),
  fetchStateWithDefinitionFromApi: vi.fn(),
  listApplicationsFromApi: vi.fn()
}))
vi.mock('../../common/request-pipeline/redirects/forms-status-redirect.js', async (importOriginal) => ({
  ...(await importOriginal()),
  readGasApplicationStatus: vi.fn()
}))
vi.mock('./post-submission-rules.service.js', () => ({ readPostSubmissionRules: vi.fn() }))
vi.mock('../../common/helpers/forms-cache/forms-cache.js', () => ({ getFormsCacheService: vi.fn() }))
vi.mock('../../common/helpers/logging/log.js', async (importOriginal) => ({
  ...(await importOriginal()),
  log: vi.fn()
}))
vi.mock('../../common/helpers/auth/get-auth-identifiers.js', () => ({
  getAuthenticatedCrn: vi.fn(() => 'crn-1'),
  getAuthenticatedSbi: vi.fn(() => 'sbi-1')
}))
vi.mock('../../common/helpers/grant-code.js', () => ({ getGrantCode: vi.fn(() => 'grant-a') }))
vi.mock('../../common/helpers/lock/lock-token.js', () => ({ mintLockToken: vi.fn(() => 'lock-token') }))
vi.mock('@defra/forms-engine-plugin/engine/referenceNumbers.js', () => ({ generateUniqueReference: vi.fn() }))

const DEFAULT_REF = 'APP-1'
const NEW_REF = 'CLM-NEW'
const startClaimRule = { fromGrantsStatus: 'SUBMITTED', gasStatus: 'AWAITING_CLAIM', toPhase: 'claim' }
const confirmationRule = { fromGrantsStatus: 'SUBMITTED', gasStatus: 'RECEIVED', toPath: '/confirmation' }

const defaultApplication = {
  applicationRef: DEFAULT_REF,
  applicationStatus: 'SUBMITTED',
  phaseCode: null,
  originalApplicationRef: null
}
const claim = (applicationRef, applicationStatus, submittedAt, originalApplicationRef = DEFAULT_REF) => ({
  applicationRef,
  applicationStatus,
  submittedAt,
  phaseCode: 'claim',
  originalApplicationRef
})

const claimDefinition = (metadata = {}) => ({
  phaseCode: 'claim',
  major: 2,
  minor: 3,
  patch: 4,
  definition: {
    startPage: '/start',
    pages: [{ path: '/start' }],
    metadata: {
      referenceNumberPrefix: 'CLM',
      permissions: { resource: 'csClaims', pageAccess: { default: 'amend' } },
      phaseInitialisation: {
        mappings: [
          { from: { phase: 'default', answer: 'farmName' }, to: { answer: 'farmName' } },
          { from: { phase: 'claim', answer: 'amount' }, to: { additionalAnswer: 'previousClaim.amount' } }
        ]
      },
      ...metadata
    }
  }
})

describe('startPhase', () => {
  const setState = vi.fn()
  let h
  let request

  const response = (location) => ({ location, code: vi.fn().mockReturnThis() })

  beforeEach(() => {
    vi.clearAllMocks()
    h = { redirect: vi.fn(response) }
    const session = new Map()
    request = {
      params: { slug: 'grant-a', referenceNumber: DEFAULT_REF },
      path: `/grant-a/applications/${DEFAULT_REF}/phase`,
      app: {},
      server: {},
      auth: { credentials: { contactId: 42, crn: 'crn-1' } },
      yar: { clear: vi.fn(), get: (key) => session.get(key), set: (key, value) => session.set(key, value) },
      can: vi.fn(() => true),
      sendAuditEventInBackground: vi.fn()
    }
    loadDefinition.mockResolvedValue({ major: 1, definition: { metadata: { allowMultipleApplications: true } } })
    listApplicationsFromApi.mockResolvedValue([defaultApplication])
    readGasApplicationStatus.mockResolvedValue('AWAITING_CLAIM')
    readPostSubmissionRules.mockResolvedValue(
      new Map([[DEFAULT_REF, { rules: [confirmationRule, startClaimRule], ownMajor: true }]])
    )
    fetchLatestDefinitionFromApi.mockResolvedValue(claimDefinition())
    fetchStateWithDefinitionFromApi.mockResolvedValue(null)
    getFormsCacheService.mockReturnValue({ setState })
    setState.mockResolvedValue(undefined)
    generateUniqueReference.mockReturnValue(NEW_REF)
  })

  const expectRedirect = (location) => {
    const [result] = h.redirect.mock.results
    expect(h.redirect).toHaveBeenCalledWith(location)
    expect(result.value.code).toHaveBeenCalledWith(303)
  }

  describe('reference not a default-phase application of the business', () => {
    it.each([
      ['unknown', 'APP-404', [defaultApplication]],
      ['malformed', 'APP 1/..', [defaultApplication]],
      ['a phase application', 'CLM-1', [defaultApplication, claim('CLM-1', 'SUBMITTED')]]
    ])('404s and audits an %s reference', async (_, referenceNumber, applications) => {
      request.params.referenceNumber = referenceNumber
      listApplicationsFromApi.mockResolvedValue(applications)

      const error = await startPhase(request, h).catch((e) => e)

      expect(error).toBeInstanceOf(PermissionError)
      expect(error.details.status).toBe(404)
      expect(request.sendAuditEventInBackground).toHaveBeenCalledWith({
        action: 'unauthorised',
        status: 'denied',
        details: { reason: 'unknown-reference', grant: 'grant-a', referenceNumber: referenceNumber.toUpperCase() }
      })
      expect(setState).not.toHaveBeenCalled()
    })
  })

  describe('stale selector', () => {
    it.each([
      ['GAS does not answer', () => readGasApplicationStatus.mockResolvedValue(undefined)],
      [
        'the rules are not its own major',
        () =>
          readPostSubmissionRules.mockResolvedValue(
            new Map([[DEFAULT_REF, { rules: [startClaimRule], ownMajor: false }]])
          )
      ],
      ['the matched rule starts no phase', () => readGasApplicationStatus.mockResolvedValue('RECEIVED')],
      [
        'the application is not submitted',
        () => listApplicationsFromApi.mockResolvedValue([{ ...defaultApplication, applicationStatus: 'IN_PROGRESS' }])
      ]
    ])('returns to the selector, creating nothing, when %s', async (_, arrange) => {
      arrange()

      await startPhase(request, h)

      expectRedirect('/grant-a/applications')
      expect(setState).not.toHaveBeenCalled()
      expect(fetchLatestDefinitionFromApi).not.toHaveBeenCalled()
    })
  })

  it('continues the phase application already in progress, creating nothing', async () => {
    listApplicationsFromApi.mockResolvedValue([defaultApplication, claim('CLM-DRAFT', 'IN_PROGRESS')])

    await startPhase(request, h)

    expectRedirect('/grant-a?ref=CLM-DRAFT')
    expect(setState).not.toHaveBeenCalled()
  })

  it('starts the phase application with mapped state under the phase version', async () => {
    listApplicationsFromApi.mockResolvedValue([
      defaultApplication,
      claim('CLM-OLD', 'SUBMITTED', '2026-01-01T00:00:00.000Z'),
      claim('CLM-LAST', 'SUBMITTED', '2026-06-01T00:00:00.000Z'),
      claim('CLM-OTHER', 'SUBMITTED', '2026-09-01T00:00:00.000Z', 'APP-OTHER')
    ])
    // A previous claim exists, but the rule still starts a new one only when the destination is 'start'.
    readPostSubmissionRules.mockResolvedValue(new Map([[DEFAULT_REF, { rules: [startClaimRule], ownMajor: true }]]))
    // Each phase keeps its own state: the default phase's has no phase code, a claim's is read in the claim phase.
    fetchStateWithDefinitionFromApi.mockImplementation(async (key, _request, { phaseCode }) => {
      if (phaseCode === undefined) {
        return { state: key === `sbi-1:grant-a:${DEFAULT_REF}` ? { state: { farmName: 'Acme' } } : null }
      }
      return { state: phaseCode === 'claim' ? { state: { amount: key.endsWith('CLM-LAST') ? 2 : 1 } } : null }
    })
    let grantVersionAtSave
    setState.mockImplementation(async (req) => {
      grantVersionAtSave = req.app.grantVersion
    })

    await startPhase(request, h)

    const claimPhaseApplication = { phaseCode: 'claim', originalApplicationRef: DEFAULT_REF }
    expect(fetchLatestDefinitionFromApi).toHaveBeenCalledWith('grant-a', { phaseCode: 'claim' })
    expect(fetchStateWithDefinitionFromApi).toHaveBeenCalledWith(`sbi-1:grant-a:${DEFAULT_REF}`, request, {
      lockToken: 'lock-token',
      includeDefinition: false
    })
    expect(fetchStateWithDefinitionFromApi).toHaveBeenCalledWith('sbi-1:grant-a:CLM-LAST', request, {
      lockToken: 'lock-token',
      includeDefinition: false,
      phaseCode: 'claim'
    })
    expect(generateUniqueReference).toHaveBeenCalledWith('CLM')
    expect(setState).toHaveBeenCalledWith(
      request,
      { $$__referenceNumber: NEW_REF, farmName: 'Acme', additionalAnswers: { previousClaim: { amount: 2 } } },
      { failOnError: true, allowMultipleApplications: true, phaseApplication: claimPhaseApplication }
    )
    expect(grantVersionAtSave).toBe('2.3.4')
    expect(request.can).toHaveBeenCalledWith('amend', 'csClaims')
    expect(log).toHaveBeenCalledWith(
      LogCodes.APPLICATIONS.PHASE_STARTED,
      { grantCode: 'grant-a', ...claimPhaseApplication, referenceNumber: NEW_REF },
      request
    )
    expect(request.yar.clear).toHaveBeenCalledWith('visitedSubSections')
    expectRedirect(`/grant-a?ref=${NEW_REF}`)
    // This response, and the request its redirect leads to, open the new application in its phase.
    expect(getReferenceNumber(request)).toBe(NEW_REF)
    expect(getPhaseApplication(request)).toEqual(claimPhaseApplication)
    expect(recallPhaseApplication(request, NEW_REF)).toEqual(claimPhaseApplication)
  })

  it('fails with a SystemError when the backend has no definition for the phase', async () => {
    fetchLatestDefinitionFromApi.mockResolvedValue(null)

    await expect(startPhase(request, h)).rejects.toBeInstanceOf(SystemError)
    expect(setState).not.toHaveBeenCalled()
  })

  it('refuses with a 403, creating nothing, when the user lacks the start page permission', async () => {
    fetchLatestDefinitionFromApi.mockResolvedValue(
      claimDefinition({
        permissions: {
          resource: 'csApplications',
          pageAccess: { default: 'view', rules: [{ paths: ['start'], permission: 'submit', resource: 'csClaims' }] }
        }
      })
    )
    request.can.mockReturnValue(false)

    const error = await startPhase(request, h).catch((e) => e)

    expect(error).toBeInstanceOf(PermissionError)
    expect(error.details.status).toBe(403)
    expect(request.can).toHaveBeenCalledWith('submit', 'csClaims')
    expect(setState).not.toHaveBeenCalled()
  })

  it('does not check permissions when the phase turns enforcement off', async () => {
    fetchLatestDefinitionFromApi.mockResolvedValue(claimDefinition({ permissions: { enforce: false } }))
    request.can.mockReturnValue(false)

    await startPhase(request, h)

    expect(setState).toHaveBeenCalled()
  })

  it('continues the phase application another tab started when the save is refused', async () => {
    setState.mockRejectedValue(new Error('conflict'))
    listApplicationsFromApi
      .mockResolvedValueOnce([defaultApplication])
      .mockResolvedValueOnce([defaultApplication, claim('CLM-RACE', 'IN_PROGRESS')])

    await startPhase(request, h)

    expectRedirect('/grant-a?ref=CLM-RACE')
    expect(log).not.toHaveBeenCalledWith(LogCodes.APPLICATIONS.PHASE_STARTED, expect.anything(), request)
  })

  it('propagates a failed save when no phase application was started meanwhile', async () => {
    const failure = new Error('backend down')
    setState.mockRejectedValue(failure)

    await expect(startPhase(request, h)).rejects.toBe(failure)
    expect(h.redirect).not.toHaveBeenCalled()
  })
})
