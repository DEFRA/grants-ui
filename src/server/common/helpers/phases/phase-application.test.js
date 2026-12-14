import { describe, expect, it } from 'vitest'
import { recallPhaseApplication, rememberPhaseApplication, resolvePhaseApplication } from './phase-application.js'

/** A request with a session that behaves like yar's. */
function createRequest() {
  const session = new Map()
  return { yar: { get: (key) => session.get(key), set: (key, value) => session.set(key, value) } }
}

describe('resolvePhaseApplication', () => {
  it('reads the phase code and the original application reference a phase application carries', () => {
    expect(resolvePhaseApplication({ phaseCode: 'claim', originalApplicationRef: 'APP-1', state: {} })).toEqual({
      phaseCode: 'claim',
      originalApplicationRef: 'APP-1'
    })
  })

  it.each([
    ['no document', undefined],
    ['a default-phase application as GET /applications lists it', { phaseCode: null, originalApplicationRef: null }],
    ['a document without phase fields', { state: {} }],
    ['a phase without the application it continues', { phaseCode: 'claim' }]
  ])('is null for %s', (_label, document) => {
    expect(resolvePhaseApplication(document)).toBeNull()
  })
})

describe('rememberPhaseApplication', () => {
  it('lets a later request of the same session recall the phase application each reference names', () => {
    const request = createRequest()

    rememberPhaseApplication(request, 'CLM-1', { phaseCode: 'claim', originalApplicationRef: 'APP-1' })
    rememberPhaseApplication(request, 'REV-1', { phaseCode: 'review', originalApplicationRef: 'APP-2' })

    expect(recallPhaseApplication(request, 'CLM-1')).toEqual({ phaseCode: 'claim', originalApplicationRef: 'APP-1' })
    expect(recallPhaseApplication(request, 'REV-1')).toEqual({ phaseCode: 'review', originalApplicationRef: 'APP-2' })
  })

  it('recalls nothing for a reference it was never given', () => {
    const request = createRequest()
    rememberPhaseApplication(request, 'CLM-1', { phaseCode: 'claim', originalApplicationRef: 'APP-1' })

    expect(recallPhaseApplication(request, 'APP-1')).toBeNull()
  })

  it('recalls nothing without a session', () => {
    expect(recallPhaseApplication({}, 'CLM-1')).toBeNull()
  })
})
