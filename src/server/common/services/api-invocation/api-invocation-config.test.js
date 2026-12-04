import { describe, expect, it } from 'vitest'
import { mappedStatePaths, validateApiInvocationConfig } from './api-invocation-config.js'
import { SystemError } from '~/src/server/common/utils/errors/SystemError.js'
import { scoreApiInvocation, scoreDerivedState } from './__fixtures__/water-management.js'

const validate = (config, derivedState = scoreDerivedState()) =>
  validateApiInvocationConfig(config, derivedState, '/score-results')

/**
 * @param {(config: any, derivedState: any) => void} mutate
 */
const rejection = (mutate) => {
  const config = scoreApiInvocation()
  const derivedState = scoreDerivedState()
  mutate(config, derivedState)
  try {
    validate(config, derivedState)
  } catch (error) {
    return error
  }
  throw new Error('Expected the config to be rejected')
}

describe('validateApiInvocationConfig', () => {
  it('accepts the water-management config and returns a frozen copy', () => {
    const config = scoreApiInvocation()
    const validated = validate(config)
    expect(validated).toEqual(config)
    expect(validated).not.toBe(config)
    expect(Object.isFrozen(validated)).toBe(true)
    expect(Object.isFrozen(validated.query)).toBe(true)
    expect(Object.isFrozen(validated.auth)).toBe(true)
  })

  it('accepts a POST body with api-key auth and a baseUrlEnv service', () => {
    const config = {
      method: 'POST',
      service: { baseUrlEnv: 'FOO_API_URL' },
      path: '/calculate',
      auth: {
        strategy: 'api-key',
        clientIdEnv: 'API_CREDENTIALS_FOO_CLIENT_ID',
        clientSecretEnv: 'API_CREDENTIALS_FOO_CLIENT_SECRET'
      },
      body: { amount: 'additionalAnswers.totalEstimatedCost' },
      response: { result: 'data.result' }
    }
    const derivedState = {
      stateKeys: ['result'],
      calculationInputs: ['additionalAnswers.totalEstimatedCost'],
      requiresAcknowledgement: false
    }
    expect(validateApiInvocationConfig(config, derivedState)).toEqual(config)
  })

  it.each(['data.items[0].value', 'items[0][1]', 'data.items.0.value', 'score'])(
    'accepts the supported response field path %s',
    (fieldPath) => {
      const config = scoreApiInvocation()
      config.response.totalScore = fieldPath
      expect(validate(config).response.totalScore).toBe(fieldPath)
    }
  )

  it('accepts none auth with any service', () => {
    expect(() =>
      validate({ ...scoreApiInvocation(), service: { baseUrlEnv: 'SCORING_SERVICE_URL' }, auth: { strategy: 'none' } })
    ).not.toThrow()
  })

  it('throws a SystemError naming the page and the failing field', () => {
    const error = rejection((config) => {
      config.method = 'PUT'
    })
    expect(error).toBeInstanceOf(SystemError)
    expect(error.message).toContain('Invalid apiInvocation config for /score-results')
    expect(error.message).toContain('"method"')
    expect(error.details).toMatchObject({
      source: 'validateApiInvocationConfig',
      reason: 'api_invocation_config_invalid',
      status: 500
    })
  })

  it('rejects a missing apiInvocation block', () => {
    expect(() => validate(undefined)).toThrow(/^Invalid apiInvocation config for \/score-results: /)
  })

  it('maps the state paths of both query and body, once each', () => {
    const apiInvocation = {
      ...scoreApiInvocation(),
      method: 'POST',
      query: { county: 'location.county' },
      body: { amount: 'totalEstimatedCost', area: 'location.county' }
    }
    expect(mappedStatePaths(apiInvocation)).toEqual(['location.county', 'totalEstimatedCost'])
  })

  it.each([
    ['method other than GET or POST', (c) => (c.method = 'DELETE')],
    ['missing method', (c) => delete c.method],
    [
      'body with GET',
      (c) => {
        c.body = { a: 'sectorsIrrigated' }
      }
    ],
    ['service with neither cdpService nor baseUrlEnv', (c) => (c.service = {})],
    ['missing service', (c) => delete c.service],
    ['cdpService that is not a DNS label', (c) => (c.service.cdpService = 'evil.example.com')],
    ['cdpService with upper case', (c) => (c.service.cdpService = 'Grants-Scoring')],
    ['cdpService starting with a hyphen', (c) => (c.service.cdpService = '-scoring')],
    [
      'baseUrlEnv without the _SERVICE_URL / _API_URL suffix',
      (c) => (c.service.baseUrlEnv = 'SESSION_COOKIE_PASSWORD')
    ],
    ['baseUrlEnv in lower case', (c) => (c.service.baseUrlEnv = 'scoring_service_url')],
    ['path without a leading slash', (c) => (c.path = 'scoring/water-management')],
    ['path with a scheme and host', (c) => (c.path = 'https://evil.example/scoring')],
    ['protocol-relative path', (c) => (c.path = '//evil.example/scoring')],
    ['path using a backslash to change host', (c) => (c.path = '/\\evil.example/scoring')],
    ['path with a fragment', (c) => (c.path = '/scoring#results')],
    ['unknown auth strategy', (c) => (c.auth = { strategy: 'bearer' })],
    ['aws-sts without audience', (c) => delete c.auth.audience],
    ['aws-sts audience that is not a plain identifier', (c) => (c.auth.audience = 'api://grants scoring')],
    ['aws-sts without cdpService', (c) => (c.service = { baseUrlEnv: 'SCORING_SERVICE_URL' })],
    [
      'api-key env var outside the API_CREDENTIALS_ prefix',
      (c) =>
        (c.auth = {
          strategy: 'api-key',
          clientIdEnv: 'API_CREDENTIALS_FOO_CLIENT_ID',
          clientSecretEnv: 'SESSION_COOKIE_PASSWORD'
        })
    ],
    [
      'api-key without clientSecretEnv',
      (c) => (c.auth = { strategy: 'api-key', clientIdEnv: 'API_CREDENTIALS_FOO_CLIENT_ID' })
    ],
    ['credentials on a non api-key strategy', (c) => (c.auth.clientIdEnv = 'API_CREDENTIALS_FOO_CLIENT_ID')],
    ['query state path with a dangerous segment', (c) => (c.query.easting = 'projectLocated.__proto__')],
    ['query state path with brackets', (c) => (c.query.easting = 'items[0].easting')],
    ['query parameter named __proto__', (c) => (c.query = JSON.parse('{"__proto__": "sectorsIrrigated"}'))],
    ['empty query mapping', (c) => (c.query = {})],
    ['response field path with a dangerous segment', (c) => (c.response.totalScore = 'constructor.prototype')],
    ['response field path with a non-numeric index', (c) => (c.response.totalScore = 'score[abc]')],
    ['response field path with text after an index', (c) => (c.response.totalScore = 'items[0]suffix')],
    ['response field path with an unclosed bracket', (c) => (c.response.totalScore = 'items[0')],
    ['response field path with a stray closing bracket', (c) => (c.response.totalScore = 'items]')],
    ['response field path with a negative index', (c) => (c.response.totalScore = 'items[-1]')],
    ['response field path starting with an index', (c) => (c.response.totalScore = '[0].score')],
    ['response field path with an empty segment', (c) => (c.response.totalScore = 'data..score')],
    ['response field path with a key starting with a hyphen', (c) => (c.response.totalScore = 'data.-1')],
    ['response field path indexing a dangerous key', (c) => (c.response.totalScore = '__proto__[0]')],
    ['missing response', (c) => delete c.response],
    [
      'response keys missing a state key',
      (c) => {
        delete c.response.totalScore
      }
    ],
    ['response keys with an extra key', (c) => (c.response.extraScore = 'extraScore')],
    [
      'missing calculationInputs with no query to default them from',
      (c, d) => {
        delete c.query
        delete d.calculationInputs
      }
    ],
    [
      'calculationInputs not listing a mapped state path',
      (c, d) => {
        d.calculationInputs = Object.values(c.query).filter((path) => path !== 'haveAbstractionLicence')
      }
    ]
  ])('rejects %s', (_name, mutate) => {
    const error = rejection(mutate)
    expect(error).toBeInstanceOf(SystemError)
    expect(error.message).toMatch(/^Invalid apiInvocation config for \/score-results: /)
  })

  it('names the unlisted state path when calculationInputs is incomplete', () => {
    const error = rejection((c, d) => {
      d.calculationInputs = Object.values(c.query).filter((path) => path !== 'haveAbstractionLicence')
    })
    expect(error.message).toContain('derivedState.calculationInputs must include haveAbstractionLicence')
  })

  it('names the aws-sts service rule', () => {
    const error = rejection((c) => {
      c.service = { baseUrlEnv: 'SCORING_SERVICE_URL' }
    })
    expect(error.message).toContain('aws-sts authentication requires service.cdpService')
  })

  it('names the response key rule', () => {
    const error = rejection((c) => {
      c.response.extraScore = 'extraScore'
    })
    expect(error.message).toContain('response keys must exactly equal derivedState.stateKeys')
  })
})
