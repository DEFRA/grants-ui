import { describe, expect, it } from 'vitest'
import { choosePhaseDestination, isDefaultPhaseApplication, listPhaseApplications } from './phase-destination.js'

const submittedApplication = { applicationRef: 'APP-1', applicationStatus: 'SUBMITTED', phaseCode: null }
const phaseApplication = (applicationRef, applicationStatus, submittedAt = null) => ({
  applicationRef,
  applicationStatus,
  submittedAt,
  phaseCode: 'claim',
  originalApplicationRef: 'APP-1'
})
const draftClaim = phaseApplication('CLM-DRAFT', null)
const startClaimRule = { fromGrantsStatus: 'SUBMITTED', gasStatus: 'STATUS_AWAITING_CLAIM', toPhase: 'claim' }
const confirmationRule = { fromGrantsStatus: 'SUBMITTED', toGrantsStatus: 'SUBMITTED', toPath: '/confirmation' }

describe('choosePhaseDestination', () => {
  it.each([
    ['withdrawn', { toGrantsStatus: 'CLEARED', toPath: '/start' }],
    ['returned for amendments', { toGrantsStatus: 'REOPENED', toPath: '/summary' }]
  ])('keeps a default-phase application GAS has %s in its own phase, whatever its phases hold', (_label, rule) => {
    const phaseApplications = [draftClaim, phaseApplication('CLM-OLD', 'SUBMITTED', '2026-01-01T00:00:00.000Z')]

    expect(choosePhaseDestination(submittedApplication, phaseApplications, rule)).toEqual({ kind: 'default' })
  })

  it.each([
    ['a draft', null],
    ['one returned for amendments', 'REOPENED']
  ])('continues %s phase application before starting another phase', (_label, status) => {
    const inProgress = phaseApplication('CLM-NOW', status)

    expect(choosePhaseDestination(submittedApplication, [inProgress], startClaimRule)).toEqual({
      kind: 'continue',
      application: inProgress
    })
  })

  it('starts the phase the matched rule names when no phase application is in progress', () => {
    const phaseApplications = [phaseApplication('CLM-OLD', 'SUBMITTED', '2026-01-01T00:00:00.000Z')]

    expect(choosePhaseDestination(submittedApplication, phaseApplications, startClaimRule)).toEqual({
      kind: 'start',
      phaseCode: 'claim'
    })
  })

  it('views the most recently submitted phase application when no rule starts a phase', () => {
    const latest = phaseApplication('CLM-2', 'SUBMITTED', '2026-03-01T00:00:00.000Z')
    const phaseApplications = [
      phaseApplication('CLM-1', 'SUBMITTED', '2026-01-01T00:00:00.000Z'),
      latest,
      phaseApplication('CLM-GONE', 'CLEARED', '2026-04-01T00:00:00.000Z')
    ]

    expect(choosePhaseDestination(submittedApplication, phaseApplications, confirmationRule)).toEqual({
      kind: 'view',
      application: latest
    })
  })

  it('keeps the default phase when no phase application is in progress or submitted and no rule starts one', () => {
    const phaseApplications = [phaseApplication('CLM-GONE', 'CLEARED'), phaseApplication('CLM-PURGED', 'PURGED')]

    expect(choosePhaseDestination(submittedApplication, phaseApplications, undefined)).toEqual({ kind: 'default' })
  })
})

describe('listPhaseApplications', () => {
  it('lists the phase applications started from the default-phase application, and no other', () => {
    const otherDefault = { ...phaseApplication('CLM-X', null), originalApplicationRef: 'APP-2' }

    expect(listPhaseApplications([submittedApplication, draftClaim, otherDefault], 'APP-1')).toEqual([draftClaim])
  })

  it('gives a default-phase application returned for amendments none of the phase applications of its old reference', () => {
    const reopened = { applicationRef: 'APP-NEW', previousReferenceNumber: 'APP-1', applicationStatus: 'REOPENED' }

    expect(listPhaseApplications([reopened, draftClaim], 'APP-NEW')).toEqual([])
  })
})

describe('isDefaultPhaseApplication', () => {
  it.each([
    [{ applicationRef: 'APP-1' }, true],
    [{ applicationRef: 'APP-1', phaseCode: null }, true],
    [draftClaim, false]
  ])('tells a default-phase application from a phase application: %j', (application, expected) => {
    expect(isDefaultPhaseApplication(application)).toBe(expected)
  })
})
