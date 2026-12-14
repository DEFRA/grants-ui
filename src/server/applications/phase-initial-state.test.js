import { describe, expect, it } from 'vitest'
import { buildPhaseInitialState, listSourcePhases } from './phase-initial-state.js'
import { DEFAULT_PHASE } from '../common/helpers/phases/phase-application.js'

const REF = 'NEW-123'

describe('buildPhaseInitialState', () => {
  it('starts from the reference number alone when nothing is mapped', () => {
    expect(buildPhaseInitialState([], new Map(), REF)).toEqual({ $$__referenceNumber: REF })
  })

  it('copies a default-phase answer into an answer', () => {
    const sources = new Map([[DEFAULT_PHASE, { farmName: 'Acme' }]])
    const mappings = [{ from: { phase: DEFAULT_PHASE, answer: 'farmName' }, to: { answer: 'businessName' } }]

    expect(buildPhaseInitialState(mappings, sources, REF)).toEqual({ $$__referenceNumber: REF, businessName: 'Acme' })
  })

  it('copies an answer into an additional answer and an additional answer into an answer', () => {
    const sources = new Map([
      [DEFAULT_PHASE, { farmName: 'Acme', additionalAnswers: { score: { band: 'high' } } }],
      ['claim', { amount: 10 }]
    ])
    const mappings = [
      { from: { phase: DEFAULT_PHASE, additionalAnswer: 'score.band' }, to: { answer: 'scoreBand' } },
      { from: { phase: 'claim', answer: 'amount' }, to: { additionalAnswer: 'previous.amount' } }
    ]

    expect(buildPhaseInitialState(mappings, sources, REF)).toEqual({
      $$__referenceNumber: REF,
      scoreBand: 'high',
      additionalAnswers: { previous: { amount: 10 } }
    })
  })

  it('reads and writes nested paths', () => {
    const sources = new Map([[DEFAULT_PHASE, { address: { line1: '1 Lane', postcode: 'AB1' } }]])
    const mappings = [
      { from: { phase: DEFAULT_PHASE, answer: 'address.line1' }, to: { answer: 'site.address.line1' } },
      { from: { phase: DEFAULT_PHASE, answer: 'address.postcode' }, to: { answer: 'site.address.postcode' } }
    ]

    expect(buildPhaseInitialState(mappings, sources, REF)).toEqual({
      $$__referenceNumber: REF,
      site: { address: { line1: '1 Lane', postcode: 'AB1' } }
    })
  })

  it('skips a missing source state and an undefined value', () => {
    const sources = new Map([[DEFAULT_PHASE, { farmName: 'Acme' }]])
    const mappings = [
      { from: { phase: 'claim', answer: 'amount' }, to: { answer: 'amount' } },
      { from: { phase: DEFAULT_PHASE, answer: 'missing.deep' }, to: { additionalAnswer: 'x' } }
    ]

    expect(buildPhaseInitialState(mappings, sources, REF)).toEqual({ $$__referenceNumber: REF })
  })

  it('lets a later mapping overwrite an earlier one', () => {
    const sources = new Map([
      [DEFAULT_PHASE, { name: 'first' }],
      ['claim', { name: 'second' }]
    ])
    const mappings = [
      { from: { phase: DEFAULT_PHASE, answer: 'name' }, to: { answer: 'name' } },
      { from: { phase: 'claim', answer: 'name' }, to: { answer: 'name' } }
    ]

    expect(buildPhaseInitialState(mappings, sources, REF).name).toBe('second')
  })

  it('deep-copies values and leaves its inputs untouched', () => {
    const source = { items: [{ id: 1 }] }
    const sources = new Map([[DEFAULT_PHASE, source]])
    const mappings = [{ from: { phase: DEFAULT_PHASE, answer: 'items' }, to: { answer: 'items' } }]
    const snapshot = structuredClone({ source, mappings })

    const state = buildPhaseInitialState(mappings, sources, REF)
    state.items[0].id = 2

    expect(source.items[0].id).toBe(1)
    expect({ source, mappings }).toEqual(snapshot)
  })
})

describe('listSourcePhases', () => {
  it('lists each source phase once', () => {
    const mappings = [
      { from: { phase: DEFAULT_PHASE, answer: 'a' }, to: { answer: 'a' } },
      { from: { phase: 'claim', answer: 'b' }, to: { answer: 'b' } },
      { from: { phase: DEFAULT_PHASE, answer: 'c' }, to: { answer: 'c' } }
    ]

    expect(listSourcePhases(mappings)).toEqual([DEFAULT_PHASE, 'claim'])
  })
})
