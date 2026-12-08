import { prepareNunjucksEnvironment } from '@defra/forms-engine-plugin'
import * as filters from './filters/filters.js'
import * as globals from './globals.js'

/** @param {import('nunjucks').Environment} environment */
export function prepareGrantsEnvironment(environment, baseUrl = 'http://localhost') {
  prepareNunjucksEnvironment(environment, {
    baseUrl,
    nunjucks: { baseLayoutPath: 'layouts/dxt-form.njk', paths: [] },
    viewContext: undefined
  })

  for (const [name, global] of Object.entries(globals)) {
    environment.addGlobal(name, global)
  }
  for (const [name, filter] of Object.entries(filters)) {
    environment.addFilter(name, filter)
  }
}
