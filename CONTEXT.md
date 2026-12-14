# grants-ui

A YAML-configured DEFRA grants application service for rendering form journeys, collecting submissions, and integrating with grant administration systems.

## Language

**Grant**
A conditional payment or financial assistance programme offered by DEFRA for a specific farming, land, woodland, or rural activity.
_Avoid_: Loan, Benefit, Entitlement, Reward

**Grant application**
The farmer or business user's in-progress or submitted request for a grant, including answers, status, reference numbers, and submission metadata.
_Avoid_: Claim, Case, Order, Ticket

**Grant journey**
The end-to-end user flow for one grant, from start page through questions, review, declaration, submission, and post-submission pages.
_Avoid_: Wizard, Survey, Questionnaire, Funnel

**Form definition**
A grants-ui-backend supplied description of a grant journey, including pages, components, validation, task lists, redirects, and metadata.
_Avoid_: Template, Schema, Form code, Screen config

**Phase**
A later stage of a grant application after its first submission, such as a claim, with its own form definition in the same grant version, identified by its phase code (the definition's file name; `GET /definitions/{grantCode}/{phaseCode}`). A submitted application moves on to a phase when the default phase's post-submission redirect rules say `toPhase`. Not GAS's own `currentPhase`.
_Avoid_: Variant, Stage, Step

**Default phase**
The phase of a grant application's first submission, served by the grant's own form definition (`GET /definitions/{grantCode}`) and stored without a phase code; the applications selector lists only default-phase applications.
_Avoid_: Main phase, Base phase, Phase zero

**Phase application**
A grant application in a non-default phase: its own reference and status, its state kept apart under its phase code, started from a submitted default-phase application whose reference it keeps as its original application reference.
_Avoid_: Sub-application, Child application, Claim when the phase is not a claim

**Original application reference**
The reference of the submitted default-phase application a phase application continues (`originalApplicationRef`). GAS knows a phase submission by it.
_Avoid_: Parent reference, Default phase reference, Previous reference number

**Phase initialisation**
The `phaseInitialisation` mappings in a phase's form definition that pre-populate a new phase application's answers and additional answers from earlier phases.
_Avoid_: Prefill, Seeding, Copy-forward

**Grant code**
The stable identifier used to connect a Grants UI journey to external grant definitions and submission handling.
_Avoid_: Slug, Name, Reference number, Campaign ID

**Slug**
The URL-facing identifier for a grant journey, used in paths such as `/{slug}/start`.
_Avoid_: Grant code, Route ID, Form name

**GAS**
The Grants Application Service, the external service that stores grant definitions, accepts submitted application payloads, and returns administration statuses.
_Avoid_: Grants UI Backend, Casework, Payment service

**Grants UI Backend**
The persistence API used by Grants UI to save and fetch form state so users can refresh, leave, and return to an application, and to serve grant form definitions for configured slugs.
_Avoid_: GAS, Redis, DAL

**Application status**
The Grants UI status that represents where an application is in its lifecycle, such as `CLEARED`, `SUBMITTED`, or `REOPENED`.
_Avoid_: GAS status, Task status, HTTP status, Page state

**GAS status**
The status returned by GAS for a submitted application, such as `APPLICATION_AMEND` or `APPLICATION_WITHDRAWN`, used to decide redirects and local status transitions.
_Avoid_: Application status, Task status, Page status

**Submitted**
The application status after the user completes the declaration and Grants UI sends the application to GAS.
_Avoid_: Completed, Closed, Sent, Finished

**Reopened**
The application status used when a submitted application needs amendments and the user should return to the journey to update answers.
_Avoid_: Draft, Unsubmitted, Open, Reset

**Cleared**
The application status used when the local application state should be treated as clear for a new or withdrawn journey.
_Avoid_: Deleted, Cancelled, Empty, Archived

**Withdrawn**
The display state on the applications selector of a submitted application that GAS has withdrawn: its GAS status maps to `CLEARED` in the grant's redirect rules. The row stays listed with no action and the application is never opened.
_Avoid_: Cleared when describing the row, Deleted, Cancelled, Removed

**Reference number**
The user-facing identifier for an application submission, shown on confirmation and print views.
_Avoid_: Grant code, Slug, Case ID, SBI

**Client reference**
The reference sent to GAS when querying or submitting an application; for reopened journeys it may use the previous reference number.
_Avoid_: Reference number when discussing user display, Case ID, Session ID

**CRN**
Customer Reference Number: the Defra ID identifier for an individual user, used in authentication and access checks.
_Avoid_: SBI, User ID, Contact ID, Account number

**SBI**
Single Business Identifier: the identifier for the farm business or organisation represented by the signed-in user.
_Avoid_: CRN, Business name, Holding number, Parcel ID

**Organisation ID**
An external Defra ID, Siti Agri, or audit-schema contract term for an organisation identifier. Inside Grants UI, use SBI for the signed-in business identifier; do not treat `organisationId` as an SBI alias. In `audit.accounts`, `organisationId` means the primary key from the customer database.
_Avoid_: SBI when naming internal state keys or view variables, CRN, Relationship ID

**Relationship ID**
The Defra ID relationship selector value that identifies which user-to-business relationship is active for the current sign-in.
_Avoid_: SBI, Organisation ID, CRN

**SSO organisation ID**
The `ssoOrgId` query hint passed between services so Defra ID can preselect an organisation relationship during sign-in.
_Avoid_: SBI, Organisation ID, Relationship ID once the user is authenticated

**Allowlist**
A per-grant access list, resolved from grants-ui-backend, that determines whether a signed-in user's SBI can enter a journey.
_Avoid_: Whitelist, Permission, Role, Feature flag

**Task list**
A structured progress page that groups a grant journey into sections and tasks, showing whether work is not started, unavailable, or completed.
_Avoid_: Dashboard, Checklist, Menu, Summary page

**Task**
A configured unit of work in a task list, usually backed by one or more form pages whose required answers determine completion.
_Avoid_: Page, Step, Section, Component

**Section**
A named grouping of related tasks within a task list, such as applicant details or business information.
_Avoid_: Category, Chapter, Page group, Tab

**Check answers**
The review page where users inspect and change entered answers before declaration and submission.
_Avoid_: Summary when referring to user-facing copy, Confirmation, Declaration

**Declaration**
The final pre-submission page where the user confirms the truth of their answers and submits the application.
_Avoid_: Confirmation, Consent, Agreement, Check answers

**Confirmation**
The post-submission page showing that an application has been submitted, usually including reference number and next steps.
_Avoid_: Declaration, Success screen, Receipt, Summary

**Terminal page**
An end-of-journey page shown when a user cannot or should not continue, often due to eligibility or access rules.
_Avoid_: Error page, Confirmation, Dead end, Failure page

**Application window**
The period in which a grant accepts new applications, closed per grant by an optional ISO 8601 `closesAt` datetime in the form definition's `metadata.applicationWindow`. A grant with no `closesAt` is open. From `closesAt` onwards, new and draft applicants are redirected to the application-window-closed page; submitted applications and their claims are unaffected. An unparseable `closesAt` is treated as closed and logged.
_Avoid_: Feature flag, Environment variable

**Shutter**
Making one grant unavailable, by listing its slug in the `SHUTTER_ENABLED_SLUGS` environment variable. After sign-in, every route of a shuttered grant, and its agreement pages, shows the shutter page instead, and nothing further is saved or submitted; other grants are unaffected. Shuttering the whole platform is done in CDP, in front of Grants UI, and takes precedence.
_Avoid_: Maintenance mode, Closed, Feature flag

**Landing page**
An off-journey interstitial page reached by redirect rule or direct link to explain an application state before sending the user onward.
_Avoid_: Start page, Terminal page, Marketing page, Summary page

**State guard**
A configured rule that prevents access to a route unless required form state exists or matches an expected value.
_Avoid_: Permission, Validation, Redirect rule, Feature flag

**Grant redirect rule**
A configured mapping from Grants UI status and GAS status to a new Grants UI status and destination path.
_Avoid_: Route, State guard, Permission rule, Navigation link

**Land parcel**
A registered area of land associated with a user's SBI, selected in land-grant journeys and used for action and payment calculations.
_Avoid_: Field, Plot, Property, Holding

**Payment**
The calculated grant amount shown to a user, often derived from selected land parcels, actions, and payment strategy rules.
_Avoid_: Invoice, Fee, Charge, Salary

**Agreement**
The downstream arrangement or service reached after certain offer statuses, distinct from the grant application journey itself.
_Avoid_: Declaration, Contract when unspecified, Payment, Submission
