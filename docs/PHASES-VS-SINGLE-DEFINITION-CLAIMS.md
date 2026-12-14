# Phases vs single-definition claims

A comparison of two ways to support later stages of a grant application, such as a claim:

- **Phases**: each later stage has its own form definition (the locally developed mechanism described under [Phases](ARCHITECTURE.md#phases) in `ARCHITECTURE.md`).
- **Single definition**: the later stage lives inside the grant's one form definition, as woodland claims do today (`CLAIM_STARTED` / `CLAIM_SUBMITTED`, `state.claims[]`, `StartClaimPageController`).

This comparison assumes phases are extended to single-application grants. The local implementation does not yet support them; the work that needs is listed below as a cost of phases.

## Summary

| Factor                                              | Phases                                                                 | Single definition                                  |
| --------------------------------------------------- | ---------------------------------------------------------------------- | -------------------------------------------------- |
| GAS contract                                        | Missing (`clientPhaseRef` unsupported, 409 on an existing `clientRef`) | Exists                                             |
| Single-application grants                           | Need routing, landing page and backend flag work                       | Supported now                                      |
| Cross-repo rollout                                  | Backend, ingest, migration and woodland data migration                 | None                                               |
| Adding another phase kind                           | One more YAML file                                                     | New statuses plus ~8 special cases                 |
| Keeping state and statuses clean                    | Strong                                                                 | Weak                                               |
| Same model for single- and multi-application grants | Yes                                                                    | Existing claims journey for woodland, untested for multi-application grants |

Phases is the better long-term model. It is gated on GAS supporting phase submissions, and on the single-application work and woodland data migration. The single definition costs nothing now, but each new kind of later stage adds more special cases.

## Phases (multiple form definitions)

### Pros

- **Separate state.** Each phase application is its own Grants UI Backend document, with its own reference and status, kept under its `phaseCode`. Phase answers never appear in the application's `relevantState`, its print view or its GAS payload, and field names in the two definitions cannot clash.
- **Statuses stay as they are.** Phases use only `CLEARED` / `SUBMITTED` / `REOPENED`, as `AGENTS.md` requires. The `CLAIM_STARTED` / `CLAIM_SUBMITTED` special cases are not needed.
- **Works for any later stage, not just claims.** A review or revision phase is a new YAML file, not new statuses and code branches.
- **One model for every grant.** Single- and multi-application grants handle later stages the same way. Woodland keeps its single-application journey and gets the same claim mechanism as multi-application grants.
- **Reuses the forms engine.** Check answers, declaration, confirmation and print work per phase without custom state handling. A repeat claim is a new document, not an entry in `state.claims[]`. This depends on phase documents being keyed by reference.
- **Copying answers is declared, not coded.** `phaseInitialisation` mappings say what to copy, and `validatePhaseConfig` rejects bad configuration when the definition loads rather than mid-journey.
- **The original application keeps its status.** It stays `SUBMITTED`, so GAS withdrawals and amendments are still checked before a phase is offered (`src/server/applications/phase-destination.js`).
- **Simpler routing for single-application grants.** There is one default-phase application, so `choosePhaseDestination` always gives one destination and no applications selector is needed.
- **Smaller definition files.** `woodland.yaml` is 978 lines with the claim journey inside it.
- Phase amendments can be achieved without changing the original application reference.

### Cons

- **Extra work for single-application grants:**
  - Accept `?ref=` for phase applications in `multiApplicationRedirect`, which currently drops it for single-application grants.
  - Add a GET landing page with a POST "Start" button. The applications selector returns 404 for these grants, and the status redirect must not create documents.
  - Make `resolveAllowMultipleApplications` in Grants UI Backend read the flag from the phase's own definition. Otherwise phase documents are keyed by grant version, which allows one claim per grant version.
  - Add "Continue claim" and "View claim" links somewhere other than the applications selector.
- **Page addresses need a reference.** Default-phase and phase pages share `/{slug}/{path}` so Phase pages need `?ref=`, or any of the original application's pages with the same paths cannot be reached.
- **"Single application" changes meaning.** It becomes one default-phase application per SBI rather than one document. The session key (`buildSessionKey` has no phase) and `isMultiApplication(envelope)` both have to handle phase documents. The second has not been traced.
- **Changes across repos.** Grants UI Backend needs config ingest changes (every YAML file except `allowlist.yaml` becomes a phase), `phaseCode` on state routes, a migration for new indexes and per-phase flag resolution. These have to ship together. The Grants UI side is already about 45 files before the single-application work.

## Single definition (existing claims mechanism)

### Pros

- **Already in production.** Woodland claims shipped across TGC-1523 to TGC-1838, including GAS entitlements, available claims, `submitClaim`, claim numbers and audit events. No data migration is needed.
- **Goes straight into the journey.** Redirect rules send the user to the page, with no Start step.
- **Page addresses do not require additional phase specifier.** Phase pages have their own paths (`/phase2`, `/phase2-declaration`, `/phase2-confirmation`), so no reference is needed in the URL.

### Cons

- **Claim-specific statuses are special-cased throughout the code - using this same meghanism for phases will only make this worse:**
  - `ApplicationStatus` (`src/server/common/constants/application-status.js`)
  - `src/server/common/helpers/allowlist/allowlist.js`
  - `src/server/common/helpers/audit/audit.js`
  - `src/server/common/helpers/feedback-survey.js` (path `/claim-confirmation`)
  - `src/server/common/request-pipeline/permissions/enforce-page-permission.js` (path `claim-confirmation`)
  - `src/server/common/request-pipeline/redirects/application-window-closed-redirect.js`
  - `src/server/applications/applications.view-model.js`
  - `src/server/common/request-pipeline/redirects/forms-status-redirect.js` (`claimJourneyRedirect`, returning claim window)
- **Specific to phase.** Each new kind of later stage needs its own statuses and branches in the same places. Extending it to general phases means rebuilding per-phase state separation inside one document.
- **Fragile page gating.** The rules in the config must be absolutely correct to ensure navigation within only the current phase.
- **Shared state.** Phase fields are mixed with the initial application's answers.
- **Large, shared definition files.**

## Basis

This comparison comes from reading the code: the uncommitted phases work in `grants-ui` and `grants-ui-backend`, the woodland configuration in `grants-config-woodland`, and a local `fg-gas-backend` checkout, which may be behind origin. Nothing was run to confirm the behaviour described.
