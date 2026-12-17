import { beforeEach, describe, expect, it, vi } from 'vitest'
import { config } from '~/src/config/config.js'
import { getSfdCognitoToken } from '~/src/server/common/helpers/auth/sfd-cognito-token.js'
import { SfdDocumentsServiceError } from '~/src/server/common/utils/errors/SfdDocumentsServiceError.js'
import {
  getSfdDownloadUrl,
  getSfdUploadStatus,
  initiateSfdUpload,
  removeSfdDocument,
  submitSfdDocuments
} from './sfd-documents.service.js'

vi.mock('~/src/server/common/helpers/auth/sfd-cognito-token.js', () => ({
  getSfdCognitoToken: vi.fn()
}))

const apiUrl = 'http://sfd-object-processor-v2:3005'
const sbi = 106284736
const submissionId = '550e8400-e29b-41d4-a716-446655440000'
const uploadId = '9fcaabe5-77ec-44db-8356-3a6e8dc51b13'
const fileId = '123e4567-e89b-42d3-a456-426655440001'
const filePath = `${apiUrl}/api/v2/sbi/${sbi}/submissions/${submissionId}/files/${fileId}`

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
    const payload = {
      submissionId,
      sbi,
      crn: 1102838829,
      frn: 1102658375,
      reference: 'EGWA-1234-ABCD',
      service: /** @type {const} */ ('grants-ui'),
      uosr: `${sbi}_${submissionId}`,
      type: 'GS_Water_Management_Claim_Evidence',
      redirect: '/example/upload'
    }
    const data = {
      uploadId,
      uploadUrl: `http://localhost:7337/upload-and-scan/${uploadId}`,
      statusUrl: `/api/v2/sbi/${sbi}/submissions/${submissionId}/uploads/${uploadId}/status`
    }

    it('posts the flat v2 body and returns the upload session', async () => {
      fetchMock.mockResolvedValueOnce(jsonResponse(200, { data }))

      await expect(initiateSfdUpload(payload)).resolves.toEqual(data)
      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(fetchMock).toHaveBeenCalledWith(`${apiUrl}/api/v2/uploader/initiate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      })
    })

    it('sends the Cognito bearer token when auth is enabled', async () => {
      vi.mocked(getSfdCognitoToken).mockResolvedValue('cognito-token')
      fetchMock.mockResolvedValueOnce(jsonResponse(200, { data }))

      await initiateSfdUpload(payload)

      expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer cognito-token')
    })

    it('does not retry a failed initiate, since every attempt creates an upload session', async () => {
      fetchMock.mockResolvedValue(jsonResponse(502, { message: 'Upstream service request failed' }))

      await expect(initiateSfdUpload(payload)).rejects.toBeInstanceOf(SfdDocumentsServiceError)
      expect(fetchMock).toHaveBeenCalledTimes(1)
    })

    it('rejects a response without a status URL', async () => {
      fetchMock.mockResolvedValueOnce(jsonResponse(200, { data: { uploadId, uploadUrl: '/u' } }))

      await expect(initiateSfdUpload(payload)).rejects.toThrow('missing uploadId, uploadUrl or statusUrl')
    })

    it('reports the upstream status of a refused initiate', async () => {
      fetchMock.mockResolvedValueOnce(
        jsonResponse(409, { statusCode: 409, message: 'submissionId cannot be used for this request' })
      )

      await expect(initiateSfdUpload(payload)).rejects.toMatchObject({
        details: expect.objectContaining({ upstreamStatus: 409, reason: 'sfd_object_processor_request_failure' })
      })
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
    const statusUrl = `/api/v2/sbi/${sbi}/submissions/${submissionId}/uploads/${uploadId}/status`

    it('calls the status URL returned by initiate', async () => {
      const data = { uploadStatus: 'held', stage: 'held', errors: null, metadata: {}, form: {} }
      fetchMock.mockResolvedValueOnce(jsonResponse(200, { data }))

      await expect(getSfdUploadStatus(statusUrl)).resolves.toEqual(data)
      expect(fetchMock.mock.calls[0][0]).toBe(`${apiUrl}${statusUrl}`)
    })

    it('returns null when SFD has no such upload under the application', async () => {
      fetchMock.mockResolvedValueOnce(jsonResponse(404, { message: 'uploadId was not found' }))

      await expect(getSfdUploadStatus(statusUrl)).resolves.toBeNull()
    })
  })

  describe('getSfdDownloadUrl', () => {
    it('reads the file under its SBI and submission', async () => {
      fetchMock.mockResolvedValueOnce(jsonResponse(200, { data: { url: 'https://s3/presigned' } }))

      await expect(getSfdDownloadUrl({ sbi, submissionId, fileId })).resolves.toBe('https://s3/presigned')
      expect(fetchMock.mock.calls[0][0]).toBe(`${filePath}/blob`)
    })

    it('returns null when SFD will not serve the file', async () => {
      fetchMock.mockResolvedValueOnce(jsonResponse(404, { message: 'fileId was not found' }))

      await expect(getSfdDownloadUrl({ sbi, submissionId, fileId })).resolves.toBeNull()
    })
  })

  describe('removeSfdDocument', () => {
    it('deletes the file under its SBI and submission', async () => {
      fetchMock.mockResolvedValueOnce(jsonResponse(200, { data: { submissionId, fileId, deleted: true } }))

      await expect(removeSfdDocument({ sbi, submissionId, fileId })).resolves.toBeUndefined()
      expect(fetchMock.mock.calls[0][0]).toBe(filePath)
      expect(fetchMock.mock.calls[0][1].method).toBe('DELETE')
    })

    it.each([404, 409])('throws on %i without retrying', async (status) => {
      fetchMock.mockResolvedValue(jsonResponse(status, { statusCode: status, message: 'refused' }))

      await expect(removeSfdDocument({ sbi, submissionId, fileId })).rejects.toMatchObject({
        details: expect.objectContaining({ upstreamStatus: status })
      })
      expect(fetchMock).toHaveBeenCalledTimes(1)
    })
  })

  describe('submitSfdDocuments', () => {
    it('posts the submission id and submitter CRN under the SBI', async () => {
      const data = { submissionId, alreadySubmitted: false, filesReleased: [{ fileId, fileName: 'invoice.pdf' }] }
      fetchMock.mockResolvedValueOnce(jsonResponse(200, { data }))

      await expect(submitSfdDocuments({ sbi, submissionId, crn: 1102838829 })).resolves.toEqual(data)
      expect(fetchMock).toHaveBeenCalledWith(`${apiUrl}/api/v2/sbi/${sbi}/submissions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ submissionId, crn: 1102838829 })
      })
    })

    it('reports the contract error code of a refused submission', async () => {
      fetchMock.mockResolvedValueOnce(
        jsonResponse(409, {
          statusCode: 409,
          message: 'All uploads must be complete before submission',
          code: 'UPLOADS_INCOMPLETE'
        })
      )

      await expect(submitSfdDocuments({ sbi, submissionId, crn: 1102838829 })).rejects.toMatchObject({
        details: expect.objectContaining({ upstreamStatus: 409, upstreamCode: 'UPLOADS_INCOMPLETE' })
      })
    })
  })
})
