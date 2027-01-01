import { beforeEach, describe, expect, it, vi } from 'vitest'
import { config } from '~/src/config/config.js'
import { getSfdCognitoToken } from '~/src/server/common/helpers/auth/sfd-cognito-token.js'
import { SfdDocumentsServiceError } from '~/src/server/common/utils/errors/SfdDocumentsServiceError.js'
import {
  getSfdDocumentsBySbi,
  getSfdDownloadUrl,
  getSfdUploadStatus,
  initiateSfdUpload
} from './sfd-documents.service.js'

vi.mock('~/src/server/common/helpers/auth/sfd-cognito-token.js', () => ({
  getSfdCognitoToken: vi.fn()
}))

const apiUrl = 'http://sfd-object-processor:3004'
const uploadId = '9fcaabe5-77ec-44db-8356-3a6e8dc51b13'

/**
 * @param {number} status
 * @param {unknown} body
 */
const jsonResponse = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  statusText: String(status),
  json: vi.fn().mockResolvedValue(body)
})

describe('SFD documents service', () => {
  const fetchMock = vi.fn()

  beforeEach(() => {
    vi.clearAllMocks()
    global.fetch = fetchMock
    vi.mocked(getSfdCognitoToken).mockResolvedValue(undefined)
    vi.spyOn(config, 'get').mockImplementation((key) => {
      const values = {
        'sfdDocuments.apiUrl': apiUrl,
        'sfdDocuments.requestTimeoutMs': 1000,
        'tracing.header': 'x-cdp-request-id'
      }
      return values[key]
    })
  })

  describe('initiateSfdUpload', () => {
    const payload = { redirect: '/example/upload', metadata: { sbi: 106284736 } }

    it('posts the redirect and metadata and returns the upload session', async () => {
      const data = { uploadId, uploadUrl: `http://localhost:7337/upload-and-scan/${uploadId}`, statusUrl: '/s' }
      fetchMock.mockResolvedValueOnce(jsonResponse(200, { data }))

      await expect(initiateSfdUpload(payload)).resolves.toEqual(data)
      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(fetchMock).toHaveBeenCalledWith(`${apiUrl}/api/v1/uploader/initiate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      })
    })

    it('sends the Cognito bearer token when auth is enabled', async () => {
      vi.mocked(getSfdCognitoToken).mockResolvedValue('cognito-token')
      fetchMock.mockResolvedValueOnce(jsonResponse(200, { data: { uploadId, uploadUrl: '/u', statusUrl: '/s' } }))

      await initiateSfdUpload(payload)

      expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer cognito-token')
    })

    it('does not retry a failed initiate', async () => {
      fetchMock.mockResolvedValue(jsonResponse(502, { message: 'Upstream service request failed' }))

      await expect(initiateSfdUpload(payload)).rejects.toBeInstanceOf(SfdDocumentsServiceError)
      expect(fetchMock).toHaveBeenCalledTimes(1)
    })

    it('rejects a response without an upload id', async () => {
      fetchMock.mockResolvedValueOnce(jsonResponse(200, { data: {} }))

      await expect(initiateSfdUpload(payload)).rejects.toThrow('missing uploadId')
    })

    it('wraps network errors', async () => {
      fetchMock.mockRejectedValueOnce(new Error('ECONNREFUSED'))

      await expect(initiateSfdUpload(payload)).rejects.toMatchObject({
        details: expect.objectContaining({
          reason: 'sfd_object_processor_request_failure',
          service: 'fcp-sfd-object-processor'
        })
      })
    })
  })

  describe('getSfdUploadStatus', () => {
    it('returns the status data', async () => {
      const data = { uploadStatus: 'success', stage: 'accepted', errors: null, metadata: {}, form: {} }
      fetchMock.mockResolvedValueOnce(jsonResponse(200, { data }))

      await expect(getSfdUploadStatus(uploadId)).resolves.toEqual(data)
      expect(fetchMock.mock.calls[0][0]).toBe(`${apiUrl}/api/v1/uploader/status/${uploadId}`)
    })

    it('returns null for an unknown upload', async () => {
      fetchMock.mockResolvedValueOnce(jsonResponse(404, { message: 'Upload not found' }))

      await expect(getSfdUploadStatus(uploadId)).resolves.toBeNull()
    })
  })

  describe('getSfdDownloadUrl', () => {
    it('returns the pre-signed URL', async () => {
      fetchMock.mockResolvedValueOnce(jsonResponse(200, { data: { url: 'https://s3/presigned' } }))

      await expect(getSfdDownloadUrl(uploadId)).resolves.toBe('https://s3/presigned')
      expect(fetchMock.mock.calls[0][0]).toBe(`${apiUrl}/api/v1/blob/${uploadId}`)
    })

    it('returns null when the file is unknown', async () => {
      fetchMock.mockResolvedValueOnce(jsonResponse(404, {}))

      await expect(getSfdDownloadUrl(uploadId)).resolves.toBeNull()
    })
  })

  describe('getSfdDocumentsBySbi', () => {
    it('returns the documents for the SBI', async () => {
      const data = [{ metadata: { sbi: 106284736 }, file: { fileId: uploadId } }]
      fetchMock.mockResolvedValueOnce(jsonResponse(200, { data }))

      await expect(getSfdDocumentsBySbi(106284736)).resolves.toEqual(data)
      expect(fetchMock.mock.calls[0][0]).toBe(`${apiUrl}/api/v1/metadata/sbi/106284736`)
    })

    it('returns an empty list when nothing is held', async () => {
      fetchMock.mockResolvedValueOnce(jsonResponse(404, {}))

      await expect(getSfdDocumentsBySbi('106284736')).resolves.toEqual([])
    })
  })
})
