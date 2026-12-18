# SFD document upload proof of concept

The proof of concept is built against the draft SFD object processor **v2** contract
([DEFRA/fcp-sfd-object-processor#346](https://github.com/DEFRA/fcp-sfd-object-processor/pull/346), FLS1-255). The
contract is a draft; [v2 contract review](#v2-contract-review) lists the gaps and questions it raises for Grants UI.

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
  mandatory `frn` initiate field.
- After editing the form definition, run `npm run examples:refresh` (or `gt refresh-examples`). The refresh generates
  the local version and waits for Grants UI Backend to ingest the form definition.
- For production the grant (or the upload pages in a real grant) belongs in a `grants-config-*` repo.
- The mock virus scanner rejects any file whose name contains `virus` after about 3 seconds.

### Local mock / stub

No v2 endpoint exists yet, so `compose.sfd.yml` runs `sfd-object-processor-v2` (port 3005), a dependency-free Node
facade in `compose/sfd/object-processor-v2-stub.mjs`. It implements the v2 contract on top of the real
`defradigital/fcp-sfd-object-processor` v1 image (port 3004), which runs with auth disabled together with the real
CDP Uploader image and its mock virus scanner, using the existing Mongo replica set, Redis and Floci. Uploads,
scanning and callbacks are therefore real; only the v2 rules are emulated.

The facade differs from the contract in ways that only matter locally:

- Applications, removals and submissions are held in memory and lost when the container restarts.
- Removal marks the file deleted in the facade; the object stays in the local bucket.
- `SFD_STUB_REMOVAL_FAILURES=N` (default `0`) answers the first N `DELETE` requests for each file with `503` and holds
  the file as removal-pending (no link, submission refused with `REMOVAL_IN_PROGRESS`). The next request confirms it;
  SFD's background retries are not emulated. Grants UI makes up to 3 attempts per Remove, retrying a `503`, so use
  `SFD_STUB_REMOVAL_FAILURES=3` to see "Removing" after one Remove and have the next Remove confirm it.
- v1 publishes the CRM event when the callback arrives, so files reach the local CRM queue before submission.
- Submission ignores an upload session that never received a file. The contract currently says such a session
  blocks submission; see [review item 1](#1-unused-upload-sessions-block-every-submission).
- Auth is not checked.

## SFD object processor v2 contract

Read from PR #346 (`fls1-262-approved-contract`) and the latest contract branches on 17 December 2026:
`fls1-262-submission-503` (initiate, status, submission, CRM event), `fls1-262-blob-v2` (reading a file) and
`FLS1-259-Define-how-GrantsUI-removes-a-document-before-submission` (removal), with SFD's answers of 18 December 2026
([below](#sfd-answers-of-18-december-2026)).

### Endpoints Grants UI calls

| Endpoint                                                               | Grants UI use                                                                                                                                                                                                                                                                               |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/v2/uploader/initiate`                                       | Flat body (below). Returns `{ data: { uploadId, uploadUrl, statusUrl } }`. Not retried: every call creates a session. `409` while submission is in progress or after it commits.                                                                                                            |
| `GET {statusUrl}`                                                      | `GET /api/v2/sbi/{sbi}/submissions/{submissionId}/uploads/{uploadId}/status`, called through the returned `statusUrl`. `404` for an unknown or foreign upload.                                                                                                                              |
| `GET /api/v2/sbi/{sbi}/submissions/{submissionId}/files/{fileId}/blob` | Pre-signed URL (300 seconds) for a held or released file, also after submission. `404` for anything else, including removal-pending and removed files.                                                                                                                                      |
| `DELETE /api/v2/sbi/{sbi}/submissions/{submissionId}/files/{fileId}`   | Removes a held file. `200` also for a repeat; `404` not held; `409` submitted; `503` not confirmed (retry).                                                                                                                                                                                 |
| `POST /api/v2/sbi/{sbi}/submissions`                                   | Body `{ submissionId, crn }`, no file list. Releases every held file of the application to CRM. A repeat returns the first response with `alreadySubmitted: true`. `409` `REMOVAL_IN_PROGRESS` or `UPLOADS_INCOMPLETE` (retryable); `409` without a code only for a file under another SBI. |

Upload stages: `scanning` and `awaiting-callback` (pending, `form` entries have **no `fileId`**), `held` (new: clean
and saved, waiting for submission), `rejected-by-scanner` and `rejected-by-processor` (failure), `removal-pending`
(reported with `uploadStatus` `pending`; the file stays in `form` until the deletion is confirmed), `removed` (every file
of the upload deleted; `uploadStatus` is also `removed` and the upload counts as complete for submission), and after
submission `accepted`, `published` and `delivery-failed`. Deleted files are left out of `form`.

### Initiate fields

| Field          | Rule                                                  | Grants UI source                                                                                       |
| -------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `submissionId` | UUID v4, the same on every upload of the application  | minted on the first initiate and kept in `state.sfdSubmissionId`                                       |
| `sbi`          | integer, 9 digits                                     | `request.auth.credentials.sbi`                                                                         |
| `crn`          | integer, 10 digits, the signed in user                | `request.auth.credentials.crn`                                                                         |
| `frn`          | integer, exactly 10 digits                            | `state.additionalAnswers.applicant.business.reference` (from Check your details, as GAS metadata does) |
| `reference`    | 1 to 170 characters, the application reference number | `state.$$__referenceNumber`                                                                            |
| `service`      | must be `grants-ui`                                   | constant                                                                                               |
| `uosr`         | set once per application                              | `${sbi}_${submissionId}`                                                                               |
| `type`         | one of SFD's configured document types (values open)  | page `config.documentType`                                                                             |
| `redirect`     | relative path, `^\/(?!\/)\S*$`                        | the upload page                                                                                        |

Unknown fields are rejected. The FRN, reference and type of the application's **first** upload go on every CRM event,
so a page's `documentType` only routes the CRM case if that page receives the first released upload.

### How the proof of concept uses the contract

- Each upload page initiates a session when it renders, because the browser posts the file straight to CDP Uploader
  (`uploadUrl` is the form action). After a file is processed the page initiates the next session.
- The page polls `statusUrl` briefly. A `held` upload becomes a document reference in `state.sfdDocuments[path]`;
  rejected files are shown as errors; a still-scanning upload shows a self-refreshing "checking" message.
- Remove calls `DELETE` first and drops the file only on `200`, as the contract asks ("keep a document on the
  farmer's list until SFD returns `200`"). On `503`, or no answer, the removal is unconfirmed: the reference is marked
  `removalPending`, and the file stays listed with a "Removing" tag, no view link and a Remove action that repeats
  the removal. Only a repeat returning `200` tells Grants UI the removal completed. On `409` (released first) the
  file stays listed as sent; on `404` it stays unchanged with an error.
- View issues a link only for files in the user's own state, through the v2 read route, and not for a file whose
  removal is unconfirmed.
- Confirm and send is refused, before calling SFD or GAS, while any removal is unconfirmed: the declaration page shows
  an error linking to each affected upload page. Grants UI does not repeat the removal itself at this point, because a
  confirmed removal would drop the file without the upload page's minimum-file validation.
- Otherwise Confirm and send submits to SFD **before** GAS, and only when the application has documents. A repeat SFD
  submission is safe, so a retry after a GAS failure works; releasing after GAS could leave a submitted application
  whose documents never reach CRM. Differences between the files SFD released and those in state are logged
  (`SFD_DOCUMENTS_RELEASE_MISMATCH`). A `409` `REMOVAL_IN_PROGRESS` or `UPLOADS_INCOMPLETE` shows the declaration
  page again with a "try again in a few minutes" message; other SFD failures propagate to the standard error page.
  None of this copy is designed.
- The proposed cancel endpoint is not used: it has no agreed path yet.
- GAS receives `supportingDocuments` references (`fileId`, file name, type, `submissionId`, `uosr`).

### Authentication (AWS Cognito)

Every v2 route needs a bearer JWT. SFD accepts only Grants UI's own Cognito client ID on the v2 routes and refuses
it on every v1 route (decision of 16 December 2026), so Grants UI cannot use `/api/v1/blob` or `/api/v1/metadata`.
Grants UI therefore needs:

1. A Cognito app client (client-credentials grant) in the SFD user pool, requested from the SFD team or CDP, and
   allowlisted for the v2 routes in each environment.
2. CDP secrets `SFD_OBJECT_PROCESSOR_COGNITO_CLIENT_ID` and `SFD_OBJECT_PROCESSOR_COGNITO_CLIENT_SECRET`, plus
   `SFD_OBJECT_PROCESSOR_COGNITO_TOKEN_URL` and `SFD_OBJECT_PROCESSOR_AUTH_ENABLED=true`.
3. Egress to the Cognito token endpoint through the CDP proxy.

`sfd-cognito-token.js` implements the grant and caching and is unit tested; it has not been exercised against a
real Cognito pool. SFD authenticates the calling system only and trusts Grants UI to send the signed-in user's CRN.

### In-browser preview vs pre-signed URLs

- The v2 read route returns a plain pre-signed `GetObject` URL, as v1. The object keeps the content type detected by
  CDP Uploader, so browsers render PDFs, images and text inline; Word/Excel/PowerPoint download.
- No `ResponseContentDisposition` is set, so Grants cannot choose inline vs attachment or set the download file name.
- SFD checks the file belongs to the SBI and `submissionId` in the path, but not the person. Grants UI only issues
  links for files recorded in the signed-in user's application state (other file IDs get a 404 and a
  `SFD_DOCUMENT_DOWNLOAD_DENIED` log).
- Links expire after 5 minutes, so they must be generated on click (as the PoC does), not rendered into pages.

### Supported file types

Configured once per SFD deployment (`CDP_UPLOADER_MIME_TYPES`) and enforced by CDP Uploader on the detected content
type; the v2 initiate takes no MIME list or size limit. The local overlay configures PNG, JPEG (including JFIF),
GIF, TIFF, PDF, DOC, DOCX, DOCM, XLS, XLSX, XLSM, PPTX, ODT and TXT (plus `application/x-cfb` for legacy Office
files). CSV, ODS, HEIC, ZIP and email files are not allowed by that configuration.

The guide documents PDF, PNG, JPEG (including JFIF), GIF, TIFF, DOC, DOCM, DOCX, XLS, XLSM, XLSX and PPTX. ODT,
TXT and `application/x-cfb` are local configuration findings, not guaranteed production support. Agree required
MIME types with SFD and confirm the target deployment's allowlist. The `accept` attribute on the Grants UI page is
only a browser hint; lower per-grant limits or type restrictions require application validation.

## v2 contract review

Questions raised through FLS1-261 (V2 Questions). SFD answered the first round on 18 December 2026; items 1 to 3
still block a working Grants UI integration, and items 1, 2, 3 and 7 remain open.

### SFD answers of 18 December 2026

| SFD point                      | SFD answer                                                                                                                                                                                                | Grants UI position                                                                                    |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| 1. Initiate                    | Every initiate creates a session; no deduplication. SFD can add a v2 endpoint to cancel a session that has received no file.                                                                              | Covers only sessions Grants UI recorded; see item 1.                                                  |
| 2. Auth                        | v2 routes accept only Grants UI's Cognito client ID; v1 routes refuse it.                                                                                                                                 | Accepted.                                                                                             |
| 4. Status path                 | Path carries the SBI and `submissionId`; a mismatch is the same `404` as an unknown upload.                                                                                                               | Accepted; Grants UI follows `statusUrl`.                                                              |
| 5. Status during removal       | `uploadStatus` `pending`, stage `removal-pending`, file stays in `form` until confirmed. Deleted files leave `form`. An upload whose every file is deleted is `removed` and counts as complete.           | Accepted. Grants UI reads status only for a page's current session, which never holds a removed file. |
| 6. Reading files               | Link for a held or released file, also after submission; `404` otherwise, including during removal.                                                                                                       | Accepted.                                                                                             |
| 7. View link during removal    | Asked whether Grants UI keeps the file listed without its link until the removal returns `200`.                                                                                                           | Yes; the proof of concept does this.                                                                  |
| 8. Submission                  | `200` with `submissionId`, `alreadySubmitted`, `filesReleased`; the path SBI is checked against initiate.                                                                                                 | Accepted.                                                                                             |
| 9. Submission `409`s           | `REMOVAL_IN_PROGRESS` and `UPLOADS_INCOMPLETE`, both retryable; a `409` without a code only for a file under another SBI.                                                                                 | Accepted; retry messages for the two codes.                                                           |
| 10. Removal against submission | Removal confirmed first: file not released. Submission during a removal: `409` `REMOVAL_IN_PROGRESS`, nothing released. Submission first: file released, removal `409`. Asked what the UI does meanwhile. | Accepted. UI below.                                                                                   |
| 11. Initiate during submission | `409` while submission is in progress or after it commits.                                                                                                                                                | Accepted; makes items 3 and 5 more pressing.                                                          |
| 12. Delete that keeps failing  | Support alert; submission refused with `REMOVAL_IN_PROGRESS` until support resolves it.                                                                                                                   | Blocks the farmer indefinitely; see item 6.                                                           |

**Grants UI while a removal is unresolved (SFD point 10):** the file stays listed with a "Removing" tag, no view link,
and a Remove action that repeats the removal. Confirm and send is refused before calling SFD or GAS, with an error
linking to the upload page so the farmer removes the file again. Copy is not designed.

### 1. Unused upload sessions block every submission

Grants UI must initiate before the page renders, because the session's `uploadUrl` is the form action. Every visited
upload page therefore holds a session that never receives a file, including optional pages left empty.
submission.md says such a session is not complete "until agreed", so every Grants UI submission would get `409`
`UPLOADS_INCOMPLETE`.

The cancel endpoint SFD offers (answer 1) covers part of this. Grants UI reuses a page's empty session when the page
is shown again, so it knows each page's current empty session and could cancel them before submitting. It cannot
cancel a session it never recorded: an initiate whose response is lost or times out, or a state write that fails
after initiate. Such a session blocks the application permanently.

**Ask:** preferably the file list in item 2, with SFD basing its checks on the listed files only. Otherwise,
submission ignores a session that never received a file, or SFD lists an application's uploads
(`GET …/submissions/{submissionId}/uploads`) so Grants UI can cancel the ones it lost. SFD makes no call to CDP
Uploader at submission, so it cannot currently tell "never used" (CDP `initiated`) from "file being scanned" (CDP
`pending`). A cancel endpoint limited to sessions with no file needs that same check: how will cancel make it, and
what happens to a file that reaches a cancelled session?

### 2. Submission releases files Grants UI does not list

The submission body has no file list; SFD releases every held file under the `submissionId`. A file uploaded but
never processed by Grants UI (the user leaves during the "checking" message, uses the back button, or closes the tab)
becomes held, is not on the farmer's list or in the GAS application, and is still sent to CRM. Grants UI can only
log the difference after SFD has committed.

**Ask:** the submission carries the `fileId`s Grants UI shows; SFD releases exactly those and refuses (`409`) if
any is not held. Unlisted held files stay unreleased (and fall under retention).

A file list on its own does not lift either retryable `409`. It resolves items 1 and 6 only if both sides change:

- SFD bases `UPLOADS_INCOMPLETE` and `REMOVAL_IN_PROGRESS` on the listed files only, ignoring sessions with no
  listed file and removals of unlisted files.
- Grants UI leaves a file whose removal is unconfirmed out of both the SFD list and GAS `supportingDocuments`, and
  out of the expected set of the release mismatch log, while still showing it as "Removing" (answer 7).

That needs a product decision: the farmer could submit while a file still shows as "Removing", and the page and the
submitted application would briefly disagree. The proof of concept keeps today's rule and refuses submission.

### 3. Reopened applications

Reopening and resubmission are out of scope for SFD, but Grants UI reopens submitted applications (`REOPENED`).
After SFD submission, initiate and removal answer `409` (confirmed by answer 11), so a reopened application cannot
change its documents. **Ask:** which applies on reopen: a new `submissionId` (a new CRM case, earlier documents not
linked) or documents locked? This needs an answer before any reopenable grant uses SFD uploads.

### 4. Document types and CRM routing

`type` and the Water Management values are open (RPA). Only the first released upload's type reaches CRM as
`caseType`, so per-page types (invoices, planning documents) do not affect routing. **Ask:** the type list and
whether one type per application is acceptable to caseworking.

### 5. Order of SFD and GAS submission

SFD submission is final and starts CRM delivery; GAS submission follows and can fail. If the user then abandons the
journey, CRM has documents with no GAS application. Revisiting an upload page after SFD submission also fails
(initiate `409`). **Ask:** is this acceptable to CRM and caseworking, or should release be triggered from GAS?

### 6. Removal that cannot be confirmed

A `503` leaves the file removal-pending, which blocks submission (`409` `REMOVAL_IN_PROGRESS`) until SFD's background
retries succeed. When they run out, SFD raises a support alert and submission stays refused until support resolves
it (answer 12), so the farmer is blocked for as long as that takes. **Ask:** the expected time to resolve, for the
farmer-facing copy. With the file list in item 2, an unconfirmed removal of an unlisted file need not block
submission; the object would stay unreleased for support or retention to clear.

### 7. Rejected uploads with several files

Any rejected file fails the whole callback, so clean files in the same upload are not held or released; Grants UI
shows them all as rejected. **Asks:** confirm that clean files of a rejected upload are deleted; confirm rejected
`form` entries keep their `fileId` (the forms engine validates every reported file against a UUID `fileId`); and
say which field carries the user-facing reason (`form` entry `errorMessage`/`errorCode` or `errors[].errorType`).
The `fileId` answer decides whether the farmer sees an error at all: if a rejected entry has none, engine validation
fails and the proof of concept starts a new session without telling the farmer the file was rejected. It currently
shows the entry's `errorMessage`. Still unanswered.

### 8. Clarifications

- **No `fileId` before held.** Grants UI detects an uploaded file by its `form` entry. Confirm entries are present
  (without `fileId`) while scanning, and absent while CDP Uploader reports `initiated`.
- **FRN.** Required on every initiate but not used by CRM to find the organisation. What should Grants UI send for a
  business without an FRN?
- **Retention.** When Grants UI clears or deletes an unsubmitted application, should it remove its files, or does
  SFD's retention (story 4) cover them?
- **Per-grant limits.** MIME types and maximum size are per SFD deployment. Can initiate take narrower per-page
  values, or must Grants UI validate them itself after upload?
- **After submission.** Grants UI does not read `accepted`, `published` or `delivery-failed`. Confirm SFD alerts
  support on `delivery-failed`; Grants UI has no step to act on it.
- **Error copy.** The `409` messages are shared and carry no `code` for initiate and removal, so Grants UI cannot tell
  "submitted" from "another SBI". Acceptable for Grants UI, since both are terminal.

### Points Grants UI can agree

- SBI and `submissionId` in the status, read, removal and submission paths; calling the returned `statusUrl`.
- Grants UI's own Cognito client ID on v2 routes only.
- Removal only for held files (decision 5); taking rejected uploads off the list without calling removal (R8).
- The removal-pending and removed statuses, and the order of removal against submission (answers 5 and 10).
- Omitting the view link for a removal-pending file (C22, answer 7), as the proof of concept does.
- The submission response and its coded `409`s (answers 8 and 9).
- Not submitting an application with no documents.
- Reading released files after submission (decision 10), with the read audited against the uploader's CRN.
