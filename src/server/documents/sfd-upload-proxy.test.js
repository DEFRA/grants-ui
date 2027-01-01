import hapi from '@hapi/hapi'
import h2o2 from '@hapi/h2o2'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { config } from '~/src/config/config.js'
import { sfdUploadProxy } from './sfd-upload-proxy.js'

// The shared setup file stubs h2o2; this test exercises the real proxy handler.
vi.unmock('@hapi/h2o2')

const uploadId = '9fcaabe5-77ec-44db-8356-3a6e8dc51b13'

describe('sfdUploadProxy', () => {
  let upstream
  let server
  let received

  beforeEach(async () => {
    received = null
    upstream = hapi.server({ port: 0, host: '127.0.0.1' })
    upstream.route({
      method: 'POST',
      path: '/upload-and-scan/{uploadId}',
      options: { payload: { output: 'data', parse: false } },
      handler: (request, h) => {
        received = {
          uploadId: request.params.uploadId,
          contentType: request.headers['content-type'],
          body: request.payload.toString()
        }
        return h.redirect('/example-grant/upload-invoices')
      }
    })
    await upstream.start()

    vi.spyOn(config, 'get').mockImplementation((key) => {
      const values = {
        'sfdDocuments.uploadProxy.uploaderUrl': upstream.info.uri,
        'sfdDocuments.uploadProxy.maxBytes': 1024
      }
      return values[key]
    })

    server = hapi.server()
    await server.register([h2o2, sfdUploadProxy])
  })

  afterEach(async () => {
    await upstream.stop()
    vi.restoreAllMocks()
  })

  it('streams the multipart upload to CDP Uploader and passes its redirect back', async () => {
    const body = '--b\r\nContent-Disposition: form-data; name="file"; filename="a.txt"\r\n\r\nhello\r\n--b--\r\n'
    const response = await server.inject({
      method: 'POST',
      url: `/upload-and-scan/${uploadId}`,
      headers: { 'content-type': 'multipart/form-data; boundary=b' },
      payload: body
    })

    expect(response.statusCode).toBe(302)
    expect(response.headers.location).toBe('/example-grant/upload-invoices')
    expect(received).toEqual({ uploadId, contentType: 'multipart/form-data; boundary=b', body })
  })

  it('rejects an upload id that is not a UUID', async () => {
    const response = await server.inject({ method: 'POST', url: '/upload-and-scan/not-a-uuid', payload: 'x' })

    expect(response.statusCode).toBe(400)
    expect(received).toBeNull()
  })

  it('rejects payloads above the configured limit', async () => {
    const response = await server.inject({
      method: 'POST',
      url: `/upload-and-scan/${uploadId}`,
      headers: { 'content-type': 'multipart/form-data; boundary=b' },
      payload: 'x'.repeat(2048)
    })

    expect(response.statusCode).toBe(413)
  })
})
