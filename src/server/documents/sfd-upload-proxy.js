import Joi from 'joi'
import { config } from '~/src/config/config.js'

/**
 * Local development only. In CDP environments the platform routes `/upload-and-scan/*` on
 * the service's own domain to CDP Uploader, so the browser posts the multipart form to the
 * Grants UI domain and CDP Uploader's relative redirect comes back to Grants UI. Locally
 * nothing does that routing, so this proxies the upload stream to CDP Uploader.
 * @satisfies {ServerRegisterPluginObject<void>}
 */
export const sfdUploadProxy = {
  plugin: {
    name: 'sfd-upload-proxy',
    register(server) {
      const uploaderUrl = config.get('sfdDocuments.uploadProxy.uploaderUrl')

      server.route({
        method: 'POST',
        path: '/upload-and-scan/{uploadId}',
        options: {
          // CDP Uploader does not understand crumb, and the form posts straight to it in CDP.
          plugins: { crumb: false },
          validate: {
            params: Joi.object({ uploadId: Joi.string().guid().required() })
          },
          payload: {
            output: 'stream',
            parse: false,
            maxBytes: config.get('sfdDocuments.uploadProxy.maxBytes')
          }
        },
        handler: {
          proxy: {
            mapUri: (request) => ({
              uri: `${uploaderUrl}/upload-and-scan/${encodeURIComponent(request.params.uploadId)}`
            }),
            passThrough: true,
            redirects: false
          }
        }
      })
    }
  }
}

/**
 * @import { ServerRegisterPluginObject } from '@hapi/hapi'
 */
