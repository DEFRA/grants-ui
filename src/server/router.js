import inert from '@hapi/inert'
import { listApplications } from './applications/index.js'
import { config } from '~/src/config/config.js'
import { auth } from '~/src/server/auth/index.js'
import { serveStaticFiles } from '~/src/server/common/helpers/serve-static-files.js'
import { health } from '~/src/server/health/index.js'
import { home } from '~/src/server/home/index.js'
import { agreements } from '~/src/server/agreements/index.js'
import { devTools } from '~/src/server/dev-tools/index.js'
import { isDevToolsEnabled } from '~/src/server/common/helpers/dev-tools-enabled.js'
import { journeyRunnerPlugin } from '~/src/server/dev-tools/journey-runner/journey-runner-plugin.js'
import { clearApplicationState } from './dev-tools/clear-application-state.js'
import { cookies } from '~/src/server/cookies/index.js'
import { applicationDeleted } from './application-deleted/index.js'
import { applicationWindowClosed } from './application-window-closed/index.js'
import { mapPlugin } from '~/src/server/common/map/map.plugin.js'
import { landGrantsActionsPlugin } from '~/src/server/land-grants/land-grants-actions.plugin.js'
import { sfdUploadProxy } from '~/src/server/documents/sfd-upload-proxy.js'

const cdpEnvironment = config.get('cdpEnvironment')

/**
 * @satisfies {ServerRegisterPluginObject<void>}
 */
export const router = {
  plugin: {
    name: 'router',
    async register(server) {
      await server.register([inert])

      // Health-check
      await server.register([health])

      // Auth routes
      await server.register([auth])

      // Application specific routes, add your own routes here
      await server.register([home, agreements, cookies, applicationDeleted, applicationWindowClosed, listApplications])

      await server.register([mapPlugin, landGrantsActionsPlugin])

      // SFD document upload proof of concept: local stand-in for CDP's /upload-and-scan routing
      if (config.get('sfdDocuments.uploadProxy.enabled') && cdpEnvironment === 'local') {
        await server.register([sfdUploadProxy])
      }

      // Development tools (only available in development mode)
      if (isDevToolsEnabled()) {
        await server.register([devTools, journeyRunnerPlugin])
      }

      if (cdpEnvironment !== 'prod') {
        await server.register([clearApplicationState])
      }

      // Static assets
      await server.register([serveStaticFiles])
    }
  }
}

/**
 * @import { ServerRegisterPluginObject } from '@hapi/hapi'
 */
