import { APPLICATIONS_PATH } from '../common/constants/applications-path.js'
import { ApplicationsController } from './applications.controller.js'
import { startPhase } from './services/phase-start.service.js'

const applicationsController = new ApplicationsController()

/** @satisfies {ServerRoute} */
export const listApplicationsRoute = {
  method: 'GET',
  path: `/{slug}${APPLICATIONS_PATH}`,
  options: { app: { definitionOnly: true } },
  handler: applicationsController.list
}

/** @satisfies {ServerRoute} */
export const startApplicationRoute = {
  method: 'POST',
  path: `/{slug}${APPLICATIONS_PATH}`,
  options: { app: { definitionOnly: true } },
  handler: applicationsController.start
}

/** @satisfies {ServerRoute} */
export const startPhaseRoute = {
  method: 'POST',
  path: `/{slug}${APPLICATIONS_PATH}/{referenceNumber}/phase`,
  options: { app: { definitionOnly: true } },
  handler: startPhase
}

/** @import { ServerRoute } from '@hapi/hapi' */
