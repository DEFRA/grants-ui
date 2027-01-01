import { describe, expect, it } from 'vitest'
import { applySfdDocumentReferences, SUPPORTING_DOCUMENTS_KEY } from './sfd-documents-submission.js'

const reference = {
  fileId: '9fcaabe5-77ec-44db-8356-3a6e8dc51b13',
  filename: 'invoice.pdf',
  contentType: 'application/pdf',
  contentLength: 11264,
  uploadId: 'u1',
  documentType: 'GS_Water_Management_Claim_Evidence',
  description: 'Invoice',
  submissionId: 'EGWA-1234-ABCD',
  uosr: '106284736_EGWA-1234-ABCD'
}

const rawUploadValue = [
  { uploadId: 'u1', status: { uploadStatus: 'ready', form: { file: { fileId: reference.fileId } } } }
]

describe('applySfdDocumentReferences', () => {
  it('returns the answers unchanged when the journey has no SFD documents', () => {
    const answers = { projectName: 'Barn', files: rawUploadValue }
    expect(applySfdDocumentReferences(answers, {})).toBe(answers)
  })

  it('replaces raw engine upload values with slim document references', () => {
    const result = applySfdDocumentReferences(
      { projectName: 'Barn', invoices: rawUploadValue, tags: ['a'], empty: [] },
      {
        sfdDocuments: {
          '/upload-invoices': { documents: [reference] },
          '/upload-planning': { documents: [{ ...reference, fileId: 'f2', documentType: 'GS_SIG_App_Evidence' }] }
        }
      }
    )

    expect(result).toEqual({
      projectName: 'Barn',
      tags: ['a'],
      empty: [],
      [SUPPORTING_DOCUMENTS_KEY]: [
        {
          fileId: reference.fileId,
          filename: 'invoice.pdf',
          contentType: 'application/pdf',
          contentLength: 11264,
          documentType: 'GS_Water_Management_Claim_Evidence',
          description: 'Invoice',
          submissionId: 'EGWA-1234-ABCD',
          uosr: '106284736_EGWA-1234-ABCD'
        },
        expect.objectContaining({ fileId: 'f2', documentType: 'GS_SIG_App_Evidence' })
      ]
    })
  })

  it('sends an empty list when every document was removed', () => {
    expect(applySfdDocumentReferences({}, { sfdDocuments: { '/upload': { documents: [] } } })).toEqual({
      [SUPPORTING_DOCUMENTS_KEY]: []
    })
  })
})
