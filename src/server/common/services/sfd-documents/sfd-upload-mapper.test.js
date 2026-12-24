import { describe, expect, it } from 'vitest'
import {
  buildSfdDocumentReferences,
  buildSfdUploadMetadata,
  EngineUploadStatus,
  getFilesFromSfdForm,
  mapSfdStatusToEngineStatus,
  PROCESSOR_REJECTED_MESSAGE,
  toRelativeUploadUrl,
  UNKNOWN_REJECTED_MESSAGE
} from './sfd-upload-mapper.js'
import { SfdDocumentsServiceError } from '~/src/server/common/utils/errors/SfdDocumentsServiceError.js'

const retrievalKey = 'grants@example.com'
const fileId = '9fcaabe5-77ec-44db-8356-3a6e8dc51b13'

const completeFile = {
  fileId,
  filename: 'invoice.pdf',
  contentType: 'application/pdf',
  detectedContentType: 'application/pdf',
  contentLength: 11264,
  fileStatus: 'complete',
  checksumSha256: 'bng5jOVC6TxEgwTUlX4DikFtDEYEc8vQTsOP0ZAv21c=',
  s3Key: 'scanned/abc',
  s3Bucket: 'bucket'
}

const metadata = {
  sbi: 106284736,
  crn: 1102838829,
  frn: 1102658375,
  submissionId: 'EGWA-1234-ABCD',
  type: 'GS_Water_Management_Claim_Evidence',
  reference: 'EGWA-1234-ABCD',
  service: 'fcp-sfd-frontend',
  uosr: '106284736_EGWA-1234-ABCD'
}

describe('buildSfdUploadMetadata', () => {
  const valid = {
    sbi: '106284736',
    crn: '1102838829',
    frn: '1102658375',
    submissionId: 'EGWA-1234-ABCD',
    documentType: 'GS_Water_Management_Claim_Evidence',
    reference: 'Invoices',
    serviceName: 'fcp-sfd-frontend'
  }

  it('builds the eight mandatory fields with numeric identifiers', () => {
    expect(buildSfdUploadMetadata(valid)).toEqual({
      sbi: 106284736,
      crn: 1102838829,
      frn: 1102658375,
      submissionId: 'EGWA-1234-ABCD',
      type: 'GS_Water_Management_Claim_Evidence',
      reference: 'Invoices',
      service: 'fcp-sfd-frontend',
      uosr: '106284736_EGWA-1234-ABCD'
    })
  })

  it('defaults the reference to the submission id', () => {
    expect(buildSfdUploadMetadata({ ...valid, reference: undefined }).reference).toBe('EGWA-1234-ABCD')
  })

  it.each([
    ['sbi', { sbi: '12345' }],
    ['crn', { crn: 'abc' }],
    ['frn', { frn: undefined }],
    ['submissionId', { submissionId: undefined }],
    ['documentType', { documentType: '' }]
  ])('rejects an invalid %s', (_name, override) => {
    expect(() => buildSfdUploadMetadata({ ...valid, ...override })).toThrow(SfdDocumentsServiceError)
  })
})

describe('toRelativeUploadUrl', () => {
  it('keeps only the path of the absolute CDP Uploader URL', () => {
    expect(toRelativeUploadUrl(`http://localhost:7337/upload-and-scan/${fileId}`)).toBe(`/upload-and-scan/${fileId}`)
  })

  it('leaves a relative URL unchanged', () => {
    expect(toRelativeUploadUrl(`/upload-and-scan/${fileId}?a=1`)).toBe(`/upload-and-scan/${fileId}?a=1`)
  })
})

describe('getFilesFromSfdForm', () => {
  it('collects single and multiple file values and ignores text fields', () => {
    const other = { ...completeFile, fileId: 'b2c3' }
    expect(getFilesFromSfdForm({ file: [completeFile, other], note: 'text', single: completeFile })).toEqual([
      completeFile,
      other,
      completeFile
    ])
  })

  it('handles a missing form', () => {
    expect(getFilesFromSfdForm(undefined)).toEqual([])
  })
})

describe('mapSfdStatusToEngineStatus', () => {
  it('maps pending with no files to initiated', () => {
    const result = mapSfdStatusToEngineStatus(
      { uploadStatus: 'pending', stage: 'scanning', errors: null, metadata, form: {} },
      retrievalKey
    )
    expect(result.uploadStatus).toBe(EngineUploadStatus.initiated)
  })

  it('maps pending with files to pending', () => {
    const result = mapSfdStatusToEngineStatus(
      {
        uploadStatus: 'pending',
        stage: 'awaiting-callback',
        errors: null,
        metadata,
        form: { file: { fileId, filename: 'a.pdf', contentType: 'application/pdf' } }
      },
      retrievalKey
    )
    expect(result).toEqual({
      uploadStatus: 'pending',
      metadata: { retrievalKey },
      form: { file: [{ fileId, filename: 'a.pdf', contentLength: 0, fileStatus: 'pending' }] }
    })
  })

  it('maps success to a ready engine status', () => {
    const result = mapSfdStatusToEngineStatus(
      { uploadStatus: 'success', stage: 'accepted', errors: null, metadata, form: { file: completeFile } },
      retrievalKey
    )
    expect(result).toEqual({
      uploadStatus: 'ready',
      metadata: { retrievalKey },
      form: { file: [{ fileId, filename: 'invoice.pdf', contentLength: 11264, fileStatus: 'complete' }] },
      numberOfRejectedFiles: 0
    })
  })

  it('keeps the scanner error message for files rejected by the scanner', () => {
    const rejected = {
      fileId,
      filename: 'virus.pdf',
      contentType: 'application/pdf',
      fileStatus: 'rejected',
      hasError: true,
      errorMessage: 'The selected file contains a virus'
    }
    const result = mapSfdStatusToEngineStatus(
      { uploadStatus: 'failure', stage: 'rejected-by-scanner', errors: null, metadata, form: { file: rejected } },
      retrievalKey
    )
    expect(result.form.file[0]).toEqual({
      fileId,
      filename: 'virus.pdf',
      contentLength: 0,
      fileStatus: 'rejected',
      errorMessage: 'The selected file contains a virus'
    })
    expect(result.numberOfRejectedFiles).toBe(1)
  })

  it('rejects clean files the object processor refused', () => {
    const result = mapSfdStatusToEngineStatus(
      {
        uploadStatus: 'failure',
        stage: 'rejected-by-processor',
        errors: [{ field: 'metadata.type', errorType: 'any.only' }],
        metadata,
        form: { file: completeFile }
      },
      retrievalKey
    )
    expect(result.form.file[0]).toMatchObject({ fileStatus: 'rejected', errorMessage: PROCESSOR_REJECTED_MESSAGE })
  })

  it('uses a generic message for other failures', () => {
    const result = mapSfdStatusToEngineStatus(
      { uploadStatus: 'failure', stage: 'rejected-by-scanner', errors: null, metadata, form: { file: completeFile } },
      retrievalKey
    )
    expect(result.form.file[0]).toMatchObject({ fileStatus: 'rejected', errorMessage: UNKNOWN_REJECTED_MESSAGE })
  })
})

describe('buildSfdDocumentReferences', () => {
  it('returns references for accepted files only', () => {
    const refs = buildSfdDocumentReferences(
      {
        uploadStatus: 'success',
        stage: 'accepted',
        errors: null,
        metadata,
        form: { file: [completeFile, { ...completeFile, fileId: 'x', fileStatus: 'rejected' }] }
      },
      { uploadId: 'u1', metadata, description: 'Invoice' }
    )

    expect(refs).toEqual([
      {
        fileId,
        filename: 'invoice.pdf',
        contentType: 'application/pdf',
        contentLength: 11264,
        uploadId: 'u1',
        documentType: 'GS_Water_Management_Claim_Evidence',
        description: 'Invoice',
        submissionId: 'EGWA-1234-ABCD',
        uosr: '106284736_EGWA-1234-ABCD'
      }
    ])
  })

  it('returns nothing unless the upload succeeded', () => {
    expect(
      buildSfdDocumentReferences(
        { uploadStatus: 'failure', stage: 'rejected-by-scanner', errors: null, metadata, form: { file: completeFile } },
        { uploadId: 'u1', metadata }
      )
    ).toEqual([])
  })

  it('falls back to the metadata reference as description', () => {
    const [ref] = buildSfdDocumentReferences(
      { uploadStatus: 'success', stage: 'accepted', errors: null, metadata, form: { file: completeFile } },
      { uploadId: 'u1', metadata }
    )
    expect(ref.description).toBe('EGWA-1234-ABCD')
  })
})
