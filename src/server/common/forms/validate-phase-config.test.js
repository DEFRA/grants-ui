import { validatePhaseConfig } from './validate-phase-config.js'
import { SystemError } from '../utils/errors/SystemError.js'

const toPhaseRule = { fromGrantsStatus: 'SUBMITTED', gasStatus: 'STATUS_AWAITING_CLAIM', toPhase: 'claim' }

/** A default-phase definition whose post-submission rules are the given ones. */
const defaultPhaseDefinition = (rule, metadata = { allowMultipleApplications: true }) => ({
  pages: [],
  metadata: { ...metadata, grantRedirectRules: { postSubmission: [rule] } }
})

/** A phase definition initialised by the given mappings. */
const phaseDefinition = (mappings) => ({
  pages: [],
  metadata: { allowMultipleApplications: true, phaseInitialisation: { mappings } }
})

const mapping = (from, to) => ({ from: { phase: 'default', ...from }, to })

describe('phase configuration', () => {
  it('accepts a default-phase rule that starts a phase', () => {
    expect(() => validatePhaseConfig(defaultPhaseDefinition(toPhaseRule), null)).not.toThrow()
  })

  it('accepts definitions without any phase configuration', () => {
    expect(() => validatePhaseConfig({ pages: [], metadata: { grantRedirectRules: null } }, null)).not.toThrow()
    expect(() => validatePhaseConfig({ pages: [] }, 'claim')).not.toThrow()
  })

  it.each([
    ['in a phase definition', defaultPhaseDefinition(toPhaseRule), 'claim'],
    ['alongside toPath', defaultPhaseDefinition({ ...toPhaseRule, toPath: '/claim' }), null],
    ['with a status change', defaultPhaseDefinition({ ...toPhaseRule, toGrantsStatus: 'SUBMITTED' }), null],
    ['from any status but SUBMITTED', defaultPhaseDefinition({ ...toPhaseRule, fromGrantsStatus: 'default' }), null],
    ['naming the default phase', defaultPhaseDefinition({ ...toPhaseRule, toPhase: 'default' }), null],
    ['naming no phase', defaultPhaseDefinition({ ...toPhaseRule, toPhase: '' }), null],
    [
      'naming a phase that is not a single path segment',
      defaultPhaseDefinition({ ...toPhaseRule, toPhase: 'a/b' }),
      null
    ],
    ['for a grant without multiple applications', defaultPhaseDefinition(toPhaseRule, {}), null]
  ])('rejects a toPhase rule %s as a configuration error', (_label, definition, phase) => {
    expect(() => validatePhaseConfig(definition, phase)).toThrow(SystemError)
  })

  it('accepts mappings from any phase, between answers and additional answers', () => {
    const definition = phaseDefinition([
      mapping({ answer: 'businessName' }, { answer: 'businessName' }),
      mapping({ additionalAnswer: 'applicant.business' }, { additionalAnswer: 'applicant.business' }),
      { from: { phase: 'claim', answer: 'claimedHectares' }, to: { additionalAnswer: 'previousClaim.hectares' } }
    ])

    expect(() => validatePhaseConfig(definition, 'claim-2')).not.toThrow()
  })

  it.each([
    ['in the default phase', phaseDefinition([]), null],
    ['without a list of mappings', { pages: [], metadata: { phaseInitialisation: {} } }, 'claim'],
    [
      'with a mapping naming no source phase',
      phaseDefinition([{ from: { answer: 'a' }, to: { answer: 'a' } }]),
      'claim'
    ],
    [
      'with a source of both kinds',
      phaseDefinition([mapping({ answer: 'a', additionalAnswer: 'a' }, { answer: 'a' })]),
      'claim'
    ],
    ['with a target of neither kind', phaseDefinition([mapping({ answer: 'a' }, {})]), 'claim'],
    ['with an empty path segment', phaseDefinition([mapping({ answer: 'a..b' }, { answer: 'a' })]), 'claim'],
    [
      'with a prototype path',
      phaseDefinition([mapping({ answer: 'a' }, { additionalAnswer: '__proto__.polluted' })]),
      'claim'
    ],
    [
      'writing the reference number',
      phaseDefinition([mapping({ answer: 'a' }, { answer: '$$__referenceNumber' })]),
      'claim'
    ],
    [
      'writing the application status',
      phaseDefinition([mapping({ answer: 'a' }, { answer: 'applicationStatus' })]),
      'claim'
    ],
    [
      'writing additional answers as an answer',
      phaseDefinition([mapping({ answer: 'a' }, { answer: 'additionalAnswers.x' })]),
      'claim'
    ]
  ])('rejects phase initialisation %s as a configuration error', (_label, definition, phase) => {
    expect(() => validatePhaseConfig(definition, phase)).toThrow(SystemError)
  })
})
