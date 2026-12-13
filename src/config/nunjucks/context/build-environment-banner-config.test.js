import { buildEnvironmentBannerConfig } from './build-environment-banner-config.js'

describe('buildEnvironmentBannerConfig', () => {
  test.each([
    ['local', "Local environment on a developer's computer. Test data only – changes here are not real."],
    ['dev', 'Development environment. Test data only – changes here are not real.'],
    ['test', 'Test environment. Test data only – changes here are not real.'],
    ['perf-test', 'Performance testing environment. Test data only – changes here are not real.'],
    [
      'ext-test',
      'Training and pre-live testing. This is not the live service – nothing here affects real applications.'
    ]
  ])('provides the fixed warning for %s', (environment, message) => {
    expect(buildEnvironmentBannerConfig(environment)).toEqual({
      environment,
      label: environment.toUpperCase(),
      message
    })
  })

  test.each(['prod', 'infra-dev', 'infra-test', 'management', '', undefined, 'unknown', 'constructor'])(
    'omits the warning for %j',
    (environment) => {
      expect(buildEnvironmentBannerConfig(environment)).toBeNull()
    }
  )
})
