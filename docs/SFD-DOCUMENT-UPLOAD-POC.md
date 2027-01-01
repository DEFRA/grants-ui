# SFD document upload proof of concept

## Running it locally

```bash
./tools/setup-local-config.sh
docker compose -f compose.infra.yml -f compose.grants-ui.yml -f compose.sfd.yml up -d --wait
npm run examples:refresh
```

Open <http://localhost:3000/example-grant-with-doc-upload> and sign in with a stub user.

The journey is: start -> Check your details -> Upload your invoices (required, up to 5 files) -> Upload planning
documents (optional, up to 3) -> Check your answers -> Confirm and send -> Confirmation. Locally GAS is
mockserver, which accepts any grant code; the submitted answers validate against the grant's `gas/gas.json` schema.

- Check your details is needed as well as the upload pages: it stores the business reference that is sent as the
  mandatory `frn` metadata field.
- After editing the form definition, run `npm run examples:refresh` (or `gt refresh-examples`). The refresh generates
  the local version and waits for Grants UI Backend to ingest the form definition.
- For production the grant (or the upload pages in a real grant) belongs in a `grants-config-*` repo.
- The mock virus scanner rejects any file whose name contains `virus` after about 3 seconds.

### Local mock / stub

SFD does not publish a stub of the object processor, so the real
`defradigital/fcp-sfd-object-processor` image runs locally with auth disabled, together with the real CDP Uploader
image and its built-in mock virus scanner, using the existing Mongo replica set, Redis and Floci.

## SFD object processor contract

The details below were verified against `DEFRA/fcp-sfd-object-processor` `main`
(v0.2.0, commit `78d8869`, 28 September 2026) and the running local image. They describe the tested version and configuration.

### Observed REST endpoints

| Endpoint                                 | Purpose                                                                                                                                                                                                                                           |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/v1/uploader/initiate`         | Body `{ redirect, metadata }`. `redirect` must be a relative path. SFD adds its own bucket, path, MIME list, max size and callback, mints an internal `journeyId`, and returns `{ data: { uploadId, uploadUrl, statusUrl } }`.                    |
| `GET /api/v1/uploader/status/{uploadId}` | `{ data: { uploadStatus: pending \| success \| failure, stage, errors, metadata, form } }`. `stage` is `scanning`, `awaiting-callback`, `accepted`, `rejected-by-scanner`, `rejected-by-processor` or `delivery-failed`. 404 for unknown uploads. |
| `GET /api/v1/blob/{fileId}`              | `{ data: { url } }` – pre-signed S3 GET URL, 300 seconds by default (`S3_PRESIGNED_URL_EXPIRY_SECONDS`). Looks the file up by ID only.                                                                                                            |
| `GET /api/v1/metadata/sbi/{sbi}`         | Every document SFD holds for an SBI (all services).                                                                                                                                                                                               |

### Mandatory metadata (8 fields)

All are required and validated with strict Joi at initiate time in the tested version. They are fixed for the
whole upload session and echoed on every file and on its document event. The rules in this table are the tested
version's rules; production values must follow OpenAPI and SFD onboarding.

| Field          | Type / rule                                                                      | Grants UI source                                                                                                    |
| -------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `sbi`          | integer, 105000000–999999999                                                     | `request.auth.credentials.sbi`                                                                                      |
| `crn`          | integer, 1050000000–9999999999                                                   | `request.auth.credentials.crn`                                                                                      |
| `frn`          | integer, exactly 10 digits                                                       | `state.additionalAnswers.applicant.business.reference` (from Check your details, as GAS metadata does)              |
| `submissionId` | string                                                                           | application reference number (`state.$$__referenceNumber`)                                                          |
| `type`         | one of SFD's `CDP_UPLOADER_DOCUMENT_TYPES` (determines CRM routing when enabled) | page `config.documentType`                                                                                          |
| `reference`    | string, "user-entered"                                                           | page `config.reference`, defaulting to the application reference number                                             |
| `service`      | only `fcp-sfd-frontend` or `rps-portal` in the tested version                    | `SFD_DOCUMENTS_SERVICE_NAME` (the local PoC sends `fcp-sfd-frontend`; production needs an approved Grants identity) |
| `uosr`         | string, `sbi_submissionId`                                                       | derived                                                                                                             |

The guide gives SBI and CRN minimums of `100000000` and `1000000000`, respectively, whereas the tested rules
above start at `105000000` and `1050000000`. Confirm the target deployment's OpenAPI validation before changing
Grants validation. The guide's two `service` examples do not establish that arbitrary service names are accepted.

### Authentication (AWS Cognito)

The object processor validates a bearer JWT against the Cognito user pool JWKS
(`AUTH_COGNITO_USER_POOL_ID`) and checks the token's `client_id` is in `AUTH_COGNITO_CLIENT_IDS`. Grants UI
therefore needs:

1. A Cognito app client (client-credentials grant) in the SFD user pool, requested from the SFD team or CDP, and
   its ID added to the object processor's `AUTH_COGNITO_CLIENT_IDS` in each environment.
2. CDP secrets `SFD_OBJECT_PROCESSOR_COGNITO_CLIENT_ID` and `SFD_OBJECT_PROCESSOR_COGNITO_CLIENT_SECRET`, plus
   `SFD_OBJECT_PROCESSOR_COGNITO_TOKEN_URL` and `SFD_OBJECT_PROCESSOR_AUTH_ENABLED=true`.
3. Egress to the Cognito token endpoint through the CDP proxy.

`sfd-cognito-token.js` implements the grant and caching and is unit tested; it has not been exercised against a
real Cognito pool (the local object processor runs with auth disabled). Entra ID is also supported by the object
processor as an alternative.

### In-browser preview vs pre-signed URLs

- `GET /blob/{fileId}` returns a plain pre-signed `GetObject` URL. The object keeps the content type detected by
  CDP Uploader, so browsers render PDFs, images and text inline; Word/Excel/PowerPoint download.
- No `ResponseContentDisposition` is set in the tested version, so Grants cannot choose inline vs attachment or set
  the download file name (the key is `scanned/{uploadId}/{fileId}`). Confirm support with SFD; the guide does not
  establish these controls, and adding them to the tested API would need an SFD change.
- The tested object processor does **no ownership check** on `/blob/{fileId}` (it is service to service). Grants UI must
  only issue links for files recorded in the signed-in user's application state, which the PoC does (other file
  IDs get a 404 and a `SFD_DOCUMENT_DOWNLOAD_DENIED` log).
- Links expire after 5 minutes, so they must be generated on click (as the PoC does), not rendered into pages.

### Supported file types

Configured once per SFD deployment (`CDP_UPLOADER_MIME_TYPES`) in the tested integration, and enforced by CDP
Uploader on the detected content type. The local overlay configures PNG, JPEG (including JFIF), GIF, TIFF, PDF,
DOC, DOCX, DOCM, XLS, XLSX, XLSM, PPTX, ODT and TXT (plus `application/x-cfb` for legacy Office files). CSV, ODS,
HEIC, ZIP and email files are not allowed by that configuration.

The guide documents PDF, PNG, JPEG (including JFIF), GIF, TIFF, DOC, DOCM, DOCX, XLS, XLSM, XLSX and PPTX. ODT,
TXT and `application/x-cfb` are local configuration findings, not guaranteed production support. Agree required
MIME types with SFD and confirm the target deployment's allowlist. Filename extensions alone do not establish
support. The `accept` attribute on the Grants UI page is only a browser hint; lower per-grant limits or type
restrictions require application validation and do not change the uploader's configured policy.
