const testDataMessage = 'Test data only – changes here are not real.'

/** @type {Record<string, string>} */
const messages = {
  local: `Local environment on a developer's computer. ${testDataMessage}`,
  dev: `Development environment. ${testDataMessage}`,
  test: `Test environment. ${testDataMessage}`,
  'perf-test': `Performance testing environment. ${testDataMessage}`,
  'ext-test': 'Training and pre-live testing. This is not the live service – nothing here affects real applications.'
}

/** @param {string} [environment] */
export function buildEnvironmentBannerConfig(environment) {
  if (!environment || !Object.hasOwn(messages, environment)) {
    return null
  }

  return { environment, label: environment.toUpperCase(), message: messages[environment] }
}
