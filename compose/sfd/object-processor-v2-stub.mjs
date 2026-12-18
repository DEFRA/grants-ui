// Local stand-in for the draft fcp-sfd-object-processor v2 API (FLS1-255, PR DEFRA/fcp-sfd-object-processor#346).
// No v2 endpoint exists yet, so this facade implements the v2 contract on top of the real v1 object
// processor, keeping the real CDP Uploader upload, virus scan and callback. See docs/SFD-DOCUMENT-UPLOAD-POC.md.
//
// Deviations from the contract, all local only:
// - State (applications, removals, submissions) is in memory and lost on restart.
// - Removal marks the file deleted here; the object stays in the local bucket.
// - SFD_STUB_REMOVAL_FAILURES (default 0) answers the first N DELETE requests for a file with 503 and holds it as
//   removal-pending. The next request confirms it, not background retries. Grants UI retries a 503 up to 3 attempts
//   per Remove, so 3 shows "Removing" after one Remove.
// - v1 publishes the CRM event when the callback arrives, so files reach the local CRM queue before submission.
// - Submission ignores upload sessions that never received a file (an open question in the contract;
//   the contract currently says such a session blocks submission).
// - Auth is not checked.
/* eslint-disable no-console -- local dev stub, logs to the container output */
import { createServer } from 'node:http'

const PORT = Number(process.env.PORT ?? 3005)
const V1_URL = process.env.SFD_V1_URL ?? 'http://sfd-object-processor:3004'
const V1_SERVICE = 'fcp-sfd-frontend' // v1 refuses `grants-ui`
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const REDIRECT = /^\/(?!\/)\S*$/
const INITIATE_FIELDS = ['submissionId', 'sbi', 'crn', 'frn', 'reference', 'service', 'uosr', 'type', 'redirect']
const CONFLICT_MESSAGE = 'submissionId cannot be used for this request'
const REMOVAL_FAILURES = Number(process.env.SFD_STUB_REMOVAL_FAILURES ?? 0)

/** @type {Map<string, { sbi: number, uploadIds: string[], removed: Set<string>, removing: Map<string, number>, submission?: object }>} */
const applications = new Map()

class HttpError extends Error {
  constructor(statusCode, error, message, extra = {}) {
    super(message)
    this.body = { statusCode, error, message, ...extra }
  }
}

const badRequest = (message, keys, source = 'payload') =>
  new HttpError(400, 'Bad Request', message, { validation: { source, keys } })
const notFound = (message) => new HttpError(404, 'Not Found', message)
const conflict = (message = CONFLICT_MESSAGE, code) => new HttpError(409, 'Conflict', message, code ? { code } : {})

const isInt = (value, min, max) => Number.isInteger(value) && value >= min && value <= max
const isSbi = (value) => isInt(value, 105000000, 999999999)
const isCrn = (value) => isInt(value, 1050000000, 9999999999)

async function v1(method, path, body) {
  const response = await fetch(`${V1_URL}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    ...(body && { body: JSON.stringify(body) })
  })
  const json = await response.json().catch(() => null)
  if (response.status === 404) {
    return null
  }
  if (!response.ok) {
    throw new HttpError(502, 'Bad Gateway', `v1 ${method} ${path} answered ${response.status}`)
  }
  return json.data
}

const isFile = (value) => Boolean(value) && typeof value === 'object' && typeof value.filename === 'string'

/** Every file entry of a CDP Uploader form. */
const formFiles = (form) =>
  Object.values(form ?? {})
    .flatMap((value) => (Array.isArray(value) ? value : [value]))
    .filter(isFile)

/** Rebuilds a CDP Uploader form, dropping file entries that fail `keep` and transforming the rest. */
function rebuildForm(form, keep, transform = (entry) => entry) {
  return Object.fromEntries(
    Object.entries(form ?? {}).flatMap(([field, value]) => {
      if (Array.isArray(value)) {
        return [[field, value.filter((e) => !isFile(e) || keep(e)).map((e) => (isFile(e) ? transform(e) : e))]]
      }
      if (!isFile(value)) {
        return [[field, value]]
      }
      return keep(value) ? [[field, transform(value)]] : []
    })
  )
}

/** Reads the v1 status of an upload and classifies it as the v2 contract sees it. */
async function readUpload(uploadId, application) {
  const status = await v1('GET', `/api/v1/uploader/status/${uploadId}`)
  if (!status) {
    return { kind: 'unknown' }
  }
  const files = formFiles(status.form)
  if (status.uploadStatus === 'pending') {
    return { kind: files.length ? 'scanning' : 'unused', status, files }
  }
  if (status.stage === 'rejected-by-scanner' || status.stage === 'rejected-by-processor') {
    return { kind: 'rejected', status, files }
  }
  const stored = files.filter((file) => file.fileId && file.fileStatus === 'complete')
  return { kind: 'held', status, files: stored.filter((file) => !application.removed.has(file.fileId)), stored }
}

function getApplication(sbi, submissionId) {
  const application = applications.get(submissionId)
  return application?.sbi === sbi ? application : undefined
}

function parsePathIds(params) {
  const sbi = Number(params.sbi)
  if (!isSbi(sbi)) {
    throw badRequest('sbi must be a valid SBI', ['sbi'], 'params')
  }
  for (const key of ['submissionId', 'uploadId', 'fileId']) {
    if (key in params && !UUID_V4.test(params[key])) {
      throw badRequest(`${key} must be a valid UUID v4`, [key], 'params')
    }
  }
  return { ...params, sbi }
}

async function initiate(body) {
  const unknown = Object.keys(body).filter((key) => !INITIATE_FIELDS.includes(key))
  const missing = INITIATE_FIELDS.filter((key) => body[key] === undefined)
  if (unknown.length || missing.length) {
    throw badRequest(`Invalid fields: ${[...unknown, ...missing].join(', ')}`, [...unknown, ...missing])
  }
  const checks = [
    ['submissionId', UUID_V4.test(body.submissionId), 'submissionId must be a valid UUID v4'],
    ['sbi', isSbi(body.sbi), 'sbi must be a valid SBI'],
    ['crn', isCrn(body.crn), 'crn must be a valid CRN'],
    ['frn', isInt(body.frn, 1000000000, 9999999999), 'frn must be 10 digits'],
    [
      'reference',
      typeof body.reference === 'string' && body.reference.length >= 1 && body.reference.length <= 170,
      'reference must be 1 to 170 characters'
    ],
    ['service', body.service === 'grants-ui', 'service must be grants-ui'],
    ['redirect', typeof body.redirect === 'string' && REDIRECT.test(body.redirect), 'redirect must be a relative path']
  ]
  const failed = checks.find(([, ok]) => !ok)
  if (failed) {
    throw badRequest(failed[2], [failed[0]])
  }

  const existing = applications.get(body.submissionId)
  if (existing && (existing.sbi !== body.sbi || existing.submission)) {
    throw conflict()
  }

  const { redirect, ...metadata } = body
  const data = await v1('POST', '/api/v1/uploader/initiate', {
    redirect,
    metadata: { ...metadata, service: V1_SERVICE }
  })
  const application = existing ?? { sbi: body.sbi, uploadIds: [], removed: new Set(), removing: new Map() }
  application.uploadIds.push(data.uploadId)
  applications.set(body.submissionId, application)

  return {
    uploadId: data.uploadId,
    uploadUrl: data.uploadUrl,
    statusUrl: `/api/v2/sbi/${body.sbi}/submissions/${body.submissionId}/uploads/${data.uploadId}/status`
  }
}

async function uploadStatus({ sbi, submissionId, uploadId }) {
  const application = getApplication(sbi, submissionId)
  if (!application?.uploadIds.includes(uploadId)) {
    throw notFound('uploadId was not found')
  }
  const upload = await readUpload(uploadId, application)
  const { status } = upload

  switch (upload.kind) {
    case 'unknown':
      throw notFound('uploadId was not found')
    case 'unused':
    case 'scanning':
      // v2 leaves fileId out until the file is held
      return {
        ...status,
        form: rebuildForm(
          status.form,
          () => true,
          ({ fileId, ...entry }) => entry
        )
      }
    case 'rejected':
      return status
    default: {
      const form = rebuildForm(status.form, (entry) => !application.removed.has(entry.fileId))
      // An upload whose every file is deleted stays removed, even after the application is submitted
      if (!upload.files.length) {
        return { ...status, uploadStatus: 'removed', stage: 'removed', errors: null, form }
      }
      if (upload.files.some((file) => application.removing.has(file.fileId))) {
        return { ...status, uploadStatus: 'pending', stage: 'removal-pending', errors: null, form }
      }
      return application.submission
        ? { ...status, uploadStatus: 'success', stage: 'published', errors: null, form }
        : { ...status, uploadStatus: 'held', stage: 'held', errors: null, form }
    }
  }
}

/** Finds a stored (held or released) file of the application. */
async function findFile(application, fileId) {
  for (const uploadId of application.uploadIds) {
    const upload = await readUpload(uploadId, application)
    const file = upload.stored?.find((stored) => stored.fileId === fileId)
    if (file) {
      return file
    }
  }
  return undefined
}

async function removeFile({ sbi, submissionId, fileId }) {
  const application = getApplication(sbi, submissionId)
  if (!application || !(await findFile(application, fileId))) {
    throw notFound('fileId was not found')
  }
  if (!application.removed.has(fileId)) {
    if (application.submission) {
      throw conflict()
    }
    const failuresLeft = application.removing.get(fileId) ?? REMOVAL_FAILURES
    if (failuresLeft > 0) {
      application.removing.set(fileId, failuresLeft - 1)
      throw new HttpError(503, 'Service Unavailable', 'Removal not confirmed, retry')
    }
    application.removing.delete(fileId)
    application.removed.add(fileId)
  }
  return { submissionId, fileId, deleted: true }
}

async function readFile({ sbi, submissionId, fileId }) {
  const application = getApplication(sbi, submissionId)
  if (
    !application ||
    application.removed.has(fileId) ||
    application.removing.has(fileId) ||
    !(await findFile(application, fileId))
  ) {
    throw notFound('fileId was not found')
  }
  const data = await v1('GET', `/api/v1/blob/${fileId}`)
  if (!data) {
    throw notFound('fileId was not found')
  }
  return { url: data.url }
}

async function submit({ sbi }, body) {
  const keys = Object.keys(body)
  if (keys.length !== 2 || !UUID_V4.test(body.submissionId) || !isCrn(body.crn)) {
    throw badRequest('Body must be { submissionId: UUID v4, crn: CRN }', keys)
  }
  const application = getApplication(sbi, body.submissionId)
  if (!application) {
    throw notFound('submissionId was not found')
  }
  if (application.submission) {
    return { ...application.submission, alreadySubmitted: true }
  }
  if (application.removing.size) {
    throw conflict('A file removal is not confirmed', 'REMOVAL_IN_PROGRESS')
  }

  const uploads = await Promise.all(application.uploadIds.map((uploadId) => readUpload(uploadId, application)))
  if (uploads.some((upload) => upload.kind === 'scanning')) {
    throw conflict('All uploads must be complete before submission', 'UPLOADS_INCOMPLETE')
  }
  const filesReleased = uploads
    .filter((upload) => upload.kind === 'held')
    .flatMap((upload) => upload.files)
    .map((file) => ({ fileId: file.fileId, fileName: file.filename }))
  if (!filesReleased.length) {
    throw new HttpError(422, 'Unprocessable Entity', 'No documents are available for submission')
  }

  application.submission = { submissionId: body.submissionId, filesReleased }
  console.log(`submitted ${body.submissionId}: ${filesReleased.length} file(s) released`)
  return { ...application.submission, alreadySubmitted: false }
}

const routes = [
  ['POST', /^\/api\/v2\/uploader\/initiate$/, [], (_params, body) => initiate(body)],
  [
    'GET',
    /^\/api\/v2\/sbi\/([^/]+)\/submissions\/([^/]+)\/uploads\/([^/]+)\/status$/,
    ['sbi', 'submissionId', 'uploadId'],
    uploadStatus
  ],
  [
    'DELETE',
    /^\/api\/v2\/sbi\/([^/]+)\/submissions\/([^/]+)\/files\/([^/]+)$/,
    ['sbi', 'submissionId', 'fileId'],
    removeFile
  ],
  [
    'GET',
    /^\/api\/v2\/sbi\/([^/]+)\/submissions\/([^/]+)\/files\/([^/]+)\/blob$/,
    ['sbi', 'submissionId', 'fileId'],
    readFile
  ],
  ['POST', /^\/api\/v2\/sbi\/([^/]+)\/submissions$/, ['sbi'], submit]
]

async function readBody(request) {
  const chunks = []
  for await (const chunk of request) {
    chunks.push(chunk)
  }
  if (!chunks.length) {
    return {}
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString())
  } catch {
    throw badRequest('Invalid JSON', [])
  }
}

createServer(async (request, response) => {
  const { pathname } = new URL(request.url, 'http://stub')
  let statusCode = 200
  let payload

  try {
    if (pathname === '/health') {
      payload = { message: 'success' }
    } else {
      const route = routes.find(([method, pattern]) => method === request.method && pattern.test(pathname))
      if (!route) {
        throw notFound('Not Found')
      }
      const [, pattern, names, handler] = route
      const values = pattern.exec(pathname).slice(1).map(decodeURIComponent)
      const params = names.length ? parsePathIds(Object.fromEntries(names.map((name, i) => [name, values[i]]))) : {}
      payload = { data: await handler(params, await readBody(request)) }
    }
  } catch (error) {
    payload =
      error instanceof HttpError
        ? error.body
        : { statusCode: 503, error: 'Service Unavailable', message: error.message }
    statusCode = payload.statusCode
  }

  console.log(`${request.method} ${pathname} ${statusCode}`)
  response.writeHead(statusCode, { 'Content-Type': 'application/json' })
  response.end(JSON.stringify(payload))
}).listen(PORT, () => console.log(`SFD object processor v2 stub listening on ${PORT}, v1 at ${V1_URL}`))
