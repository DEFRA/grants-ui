# Grants UI Features

This document provides a comprehensive overview of all the features available in the Grants UI service, as demonstrated by the Example Grant with Auth journey. Each feature is configured through the grant's form definition (authored as YAML and served from `grants-ui-backend`; local copies for development live under `compose/config-broker-local/`) and can be used to build custom grant application forms.

## Table of Contents

- [Form Components](#form-components)
- [Page Types](#page-types)
- [Guidance Components](#guidance-components)
- [Form Configuration](#form-configuration)
- [Authentication & Authorization](#authentication--authorization)
- [Conditional Logic](#conditional-logic)
- [Lists & Data Sources](#lists--data-sources)
- [Validation & Error Handling](#validation--error-handling)
- [Submission & Confirmation](#submission--confirmation)
- [Development Features](#development-features)
- [Best Practices](#best-practices)

## Form Components

The Grants UI service supports a comprehensive set of form input components, each designed to handle specific data types and user interactions.

### Text Input Components

#### TextField

- **Purpose**: Single-line text input
- **Use Cases**: Names, short descriptions, single values
- **Features**:
  - Custom validation messages
  - Pattern matching with regex
  - Character limits
  - Required/optional configuration
- **Example**: [Example Grant – Multi Field Form (/multi-field-form)](../compose/config-broker/example-grants/example-grant-with-auth/grants-ui/example-grant-with-auth.yaml) – applicant name field with pattern validation for letters, hyphens, and apostrophes

#### MultilineTextField

- **Purpose**: Multi-line text input for longer content
- **Use Cases**: Descriptions, comments, detailed explanations
- **Features**:
  - Configurable number of rows
  - Word count limits
  - Custom validation messages
- **Example**: [Example Grant – Multiline Text page (/multiline-text-field)](../compose/config-broker/example-grants/example-grant-with-auth/grants-ui/example-grant-with-auth.yaml) – description prompt with a 400-word limit

#### EmailAddressField

- **Purpose**: Email address input with built-in validation
- **Use Cases**: Contact information, notifications
- **Features**:
  - Email format validation
  - Custom validation messages
  - Required/optional configuration
- **Example**: [Example Grant – Multi Field Form (/multi-field-form)](../compose/config-broker/example-grants/example-grant-with-auth/grants-ui/example-grant-with-auth.yaml) – applicant email with format validation

#### TelephoneNumberField

- **Purpose**: Phone number input with pattern validation
- **Use Cases**: Contact numbers, mobile/landline
- **Features**:
  - Pattern matching for various phone formats
  - Autocomplete support
  - Custom validation messages
  - Native `options.format` validation: `uk` for UK numbers or `international` for non-UK numbers
- **Example**: [Example Grant – Multi Field Form (/multi-field-form)](../compose/config-broker/example-grants/example-grant-with-auth/grants-ui/example-grant-with-auth.yaml) – mobile number with regex pattern validation

### Selection Components

#### RadiosField

- **Purpose**: Single selection from multiple options
- **Use Cases**: Exclusive choices, category selection
- **Features**:
  - Custom validation messages
  - Option descriptions/hints
  - Conditional navigation
- **Example**: [Example Grant – Radios page (/radios-field)](../compose/config-broker/example-grants/example-grant-with-auth/grants-ui/example-grant-with-auth.yaml) – business type selection with conditional routing

#### CheckboxesField

- **Purpose**: Multiple selection from available options
- **Use Cases**: Multi-select categories, feature selection
- **Features**:
  - Required/optional configuration
  - Option descriptions
  - Custom validation messages
- **Example**: [Example Grant – Checkboxes page (/checkboxes-field)](../compose/config-broker/example-grants/example-grant-with-auth/grants-ui/example-grant-with-auth.yaml) – multi-select list requiring at least one choice

#### SelectField

- **Purpose**: Dropdown selection from a list
- **Use Cases**: Long lists, category selection
- **Features**:
  - Required/optional configuration
  - Custom validation messages
- **Example**: [Example Grant – Select page (/select-field)](../compose/config-broker/example-grants/example-grant-with-auth/grants-ui/example-grant-with-auth.yaml) – dropdown populated from a predefined list

#### AutocompleteField

- **Purpose**: Searchable dropdown with filtering
- **Use Cases**: Large datasets, country/location selection
- **Features**:
  - Real-time filtering
  - Custom validation messages
  - Hint text for user guidance
- **Example**: [Example Grant – Autocomplete page (/autocomplete-field)](../compose/config-broker/example-grants/example-grant-with-auth/grants-ui/example-grant-with-auth.yaml) – country selection with type-ahead filtering

#### YesNoField

- **Purpose**: Binary choice (Yes/No) input
- **Use Cases**: Eligibility questions, boolean decisions
- **Features**:
  - Custom validation messages
  - Conditional navigation to terminal pages
- **Example**: [Example Grant – Yes/No page (/yes-no-field)](../compose/config-broker/example-grants/example-grant-with-auth/grants-ui/example-grant-with-auth.yaml) – eligibility confirmation that can route to a terminal page

#### DeclarationField

- **Purpose**: Single checkbox the applicant ticks to confirm a statement
- **Use Cases**: Confirming they have read guidance or meet conditions, usually at the bottom of an information page
- **Features**:
  - Configurable confirmation label (`declarationConfirmationLabel`), shown on Check answers and the View / Print page
  - Required/optional configuration
- **Example**: [Example Grant – Declaration page (/declaration-field)](../compose/config-broker/example-grants/example-grant-with-auth/grants-ui/example-grant-with-auth.yaml) – "I confirm I have read and understood this guidance" declaration under some guidance

### Numeric Components

#### NumberField

- **Purpose**: Numeric input with validation
- **Use Cases**: Costs, quantities, measurements
- **Features**:
  - Min/max value constraints
  - Precision control
  - Currency prefix support
  - Custom validation messages
- **Example**: [Example Grant – Number field page (/number-field)](../compose/config-broker/example-grants/example-grant-with-auth/grants-ui/example-grant-with-auth.yaml) – project cost entry with £ prefix and range validation

Set `options.format` on a `NumberField` to format answers on Check answers and print pages.

| `options.format` | Input      | Display         |
| ---------------- | ---------- | --------------- |
| `thousands`      | `125000.5` | `125,000.5`     |
| `decimal`        | `125000.5` | `125,000.50`    |
| `decimal:4`      | `125000.5` | `125,000.5000`  |
| `currency:gbp`   | `125000.5` | `£125,000.50`   |
| `currency:gbp,4` | `125000.5` | `£125,000.5000` |

Currency formatting omits zero-only decimal places for whole amounts, including when precision is configured. For example,
`125000.00` displays as `£125,000` with `currency:gbp` on Check answers, repeat item lists and print pages.

Use `format: suffix` to append `options.suffix` without grouping digits or rounding the answer:

```yaml
options:
  suffix: ' m³'
  format: suffix
```

This displays `100000` as `100000 m³` and preserves entered decimal places, for example `125000.50 m³`.

Append `|suffix` to `thousands`, `decimal` or `currency` formatting to combine number formatting with the component's
existing `options.suffix`. For example:

```yaml
options:
  suffix: m³
  format: 'thousands|suffix'
```

This displays `100000` as `100,000m³` on Check answers, repeat item lists and print pages. The suffix is appended exactly
as configured, without adding a space. For example, `decimal:2|suffix` with `suffix: ' m³'` displays `100,000.00 m³`.
If `suffix` is missing or empty, nothing is appended. Unanswered values remain unanswered. Other formats without
`|suffix` keep their existing behaviour. Input values and saved answers remain numeric and do not include the suffix.
Only one trailing `|suffix` modifier is supported on a base number format; `suffix|suffix`, unknown modifiers and repeated
modifiers are rejected when the form definition is loaded. Configure these options in the form definitions served by
Grants UI Backend.

The [Example grant with task list](../compose/config-broker/example-grants/example-grant-with-task-list/grants-ui/example-grant-with-task-list.yaml)
demonstrates `suffix` and `thousands|suffix` together on `/example-task-with-guidance`.

### Date Components

#### DatePartsField

- **Purpose**: Date input with separate day/month/year fields
- **Use Cases**: Project start dates, deadlines
- **Features**:
  - Past/future date restrictions
  - Custom validation messages
  - Autocomplete control
- **Example**: [Example Grant – Date parts page (/date-parts-field)](../compose/config-broker/example-grants/example-grant-with-auth/grants-ui/example-grant-with-auth.yaml) – project start date constrained to the next 90 days

#### MonthYearField

- **Purpose**: Month and year selection
- **Use Cases**: Approximate dates, planning periods
- **Features**:
  - Required/optional configuration
  - Custom validation messages
- **Example**: [Example Grant – Month & year page (/month-year-field)](../compose/config-broker/example-grants/example-grant-with-auth/grants-ui/example-grant-with-auth.yaml) – planning permission month/year selector

### Address Components

#### UkAddressField

- **Purpose**: UK address input with multiple fields
- **Use Cases**: Business addresses, contact addresses
- **Features**:
  - Multiple address lines
  - Optional fields (address line 2, county)
  - Postcode validation
  - Automatic field grouping
- **Example**: [Example Grant – Multi Field Form (/multi-field-form)](../compose/config-broker/example-grants/example-grant-with-auth/grants-ui/example-grant-with-auth.yaml) – business address entry with optional lines and postcode validation

## Page Types

The service supports several specialized page types for different stages of the application process.

### Standard Pages

- **Purpose**: Regular form pages with input components
- **Features**: Component rendering, validation, navigation
- **Example**: [Example Grant – Radios page (/radios-field)](../compose/config-broker/example-grants/example-grant-with-auth/grants-ui/example-grant-with-auth.yaml)

### Summary Pages

- **Purpose**: Review and edit previously entered data
- **Features**:
  - Display all form answers
  - Edit functionality
  - Change links for each section
- **Controller**: `CheckResponsesPageController`
- **Example**: [Example Grant – Summary page (/summary)](../compose/config-broker/example-grants/example-grant-with-auth/grants-ui/example-grant-with-auth.yaml)

#### Additional Check answers sections

Use `config.additionalSections` on a `CheckResponsesPageController` page to display read-only values already present in
form state. These values can come from custom pages or integrations; they do not need to be derived answers or use
`withDerivedState`.

```yaml
- title: Check your answers
  path: /summary
  controller: CheckResponsesPageController
  config:
    additionalSections:
      - title: Payment summary
        items:
          - title: Annual payment for all parcels
            stateValue: totalPayment
      - page: /score-results
        items:
          - title: Score
            stateValue: additionalAnswers.scoreResults
      - page: /total-estimated-cost
        items:
          - title: Total estimated cost (£)
            stateValue: additionalAnswers.totalEstimatedCost
            format: thousands
```

The form-definition loader exposes the page's `config:` block as `metadata.pageConfig[path]` at runtime.

- `items[].title` labels the row; `items[].stateValue` is a dot-separated path into form state. Missing or null values
  display as `Not provided`; zero values are preserved. Rows do not add Change links.
- Optional `items[].format` formats numeric values on both Check answers and print pages, using the same formats as
  `NumberField.options.format`: `thousands`, `decimal`, `decimal:4`, `currency:gbp`, or `currency:gbp,4` (see the
  [number formatting table](#numberfield)). For example, `format: thousands` displays `100000` as `100,000`;
  `format: currency:gbp` displays it as `£100,000.00`. Omit `format` to preserve the existing display. Numeric strings
  are supported, while empty strings, booleans and non-numeric text retain their existing values. Missing or null values
  still display as `Not provided`. Formatting changes only the display; saved values used for calculations and submission
  remain unchanged. Unsupported formats are rejected when the form definition is loaded. Configure this property in the
  form definitions served by Grants UI Backend.
- `title` creates a separate summary section. Without a title, supply `page` to append rows to that page's owning section,
  creating the section in form-section order if needed. Unknown pages or section references are ignored in this case.
- `page` optionally ties visibility to a page in the engine's `context.relevantPages`. Rows for excluded pages are omitted,
  even if their values remain in state. Use slash-prefixed paths such as `/score-results`.

This configuration displays saved values; it does not calculate or refresh them. For local calculations that need freshness
checks, configure `derivedStatePages` separately as described in [Derived answers on custom pages](DERIVED-STATE-PAGES.md#check-answers-configuration).

View application also uses this configuration to display the saved submission values, without recalculating them.
Rows without a title appear with their owning page or task; titled sections follow the submitted answers. Values
configured on multiple Check answers pages appear once, and `totalPayment` is omitted when the payment card displays it.

### Declaration Pages

- **Purpose**: Final confirmation and submission
- **Features**:
  - Declaration text, configured per grant (no bespoke template needed)
  - Form submission to GAS
  - Application status management
- **Controller**: `DeclarationPageController`
- **Configuration**: the heading is the page `title` and the body copy is the page's standard `components:`, exactly as on any other page. The remaining, page-specific switches come from the page's `config:` block, hoisted onto `metadata.pageConfig[path]`:

  ```yaml
  - title: Submit your application # rendered as the page heading
    path: /declaration
    controller: DeclarationPageController
    components:
      - id: 8f1f2d3c-6f4a-4a6f-9a1e-1c2b3d4e5f60
        type: Html
        content: |
          <p class="govuk-body">By submitting your application, you confirm that:</p>
          <ul class="govuk-list govuk-list--bullet">
            <li>the information you have provided is correct</li>
          </ul>
    config:
      submitButtonText: Confirm and submit # default: "Confirm and send"
      warningText: You can only submit your details once. # omit to hide
      showOptionalConsent: true # optional contact-consent checkbox
      showDataProtection: true # Defra data controller footer
      showSupportDetails: true # RPA support panel, email from metadata.supportEmail
      hiddenFields: # posted with the form, not part of the state schema
        guidanceRead: 'true'
  ```

  Any component type the engine supports can be used, not just `Html` — an `InsetText`, or a required `CheckboxesField` for an "I agree…" declaration. Components render inside the form and are validated on POST, so a required field blocks submission and renders an error summary.

  A page that declares any `config:` opts in to each block explicitly — only what it declares is rendered. A page with no `config:` falls back to the original built-in copy (declaration paragraphs, consent checkbox, warning and data protection footer).

  `config.submitButtonText` sets this page's button only. It is separate from the form-wide `metadata.options.submitButtonText` documented below, which the declaration page deliberately ignores.

- **Example**: [Example Grant – Declaration page (/declaration)](../compose/config-broker/example-grants/example-grant-with-auth/grants-ui/example-grant-with-auth.yaml)

### Confirmation Pages

- **Purpose**: Post-submission confirmation and next steps
- **Features**:
  - Custom HTML content
  - Reference number display
  - Next steps information
  - Support contact details
- **Controller**: `ConfirmationPageController`
- **Example**: [Example Grant – Confirmation content](../compose/config-broker/example-grants/example-grant-with-auth/grants-ui/example-grant-with-auth.yaml)

### Terminal Pages

- **Purpose**: End the application process with specific messaging
- **Features**:
  - Custom HTML content
  - Eligibility messaging
  - Alternative options
- **Controller**: `TerminalPageController`
- **Example**: [Example Grant – Terminal page (/terminal-page)](../compose/config-broker/example-grants/example-grant-with-auth/grants-ui/example-grant-with-auth.yaml)

### Update Details Exit Page

- **Purpose**: Page shown when a user indicates on the Check Details page that their Rural Payments Agency (RPA) details are incorrect. Served at `GET /{slug}/update-details`.
- **Implementation**: There is no separate plugin for this page. `CheckDetailsController` (`src/server/details-page/check-details.controller.js`) dynamically injects an `/update-details` page into the form's own page model at construction time (`ensureUpdateDetailsPage()`), backed by `UpdateDetailsPageController`, which extends `TerminalPageController` so the journey cannot continue past it. The injected page is gated by a generated `detailsNotConfirmed` condition and is reached through the forms engine's normal page-walk, not a manual redirect.
- **Flow**: The `CheckDetailsController` POST handler saves state and calls `this.proceed(request, h, this.getNextPath(context))` when the confirmation answer is `false`; because of the injected condition this resolves to `/update-details`, whose `UpdateDetailsPageController` renders the `incorrect-details` view. (When the Farm and Land Service (SFD) external-update integration is enabled via `externalLinks.sfd.enabled`, the user can instead be redirected straight to SFD to update their details, bypassing this page.)
- **Configuration**: Page content is driven by the form's `metadata.incorrectDetailsContent` block. If the block is omitted, the view falls back to a generic "Contact the RPA" message.
  - `heading` – page heading text.
  - `paragraphs` – ordered list of body paragraphs. Each entry is either a plain string or an object with `textBefore`, `link: { text, href }`, and `textAfter` to embed a single inline link.
  - `showRpaSupport` – when `true`, renders the shared `{{DEFRASUPPORTDETAILS}}` RPA contact block beneath the paragraphs.
- **Example**: the Woodland form definition sets `incorrectDetailsContent` in its metadata (Woodland lives in the internal grants config repo, not the example-grants repo)

### Land Parcel Map Pages

- **Purpose**: Interactive map for selecting land parcels from a user's registered holding
- **Features**:
  - Single or multi-parcel selection
  - MapLibre GL vector tile rendering
  - Parcel ID and area display via tooltip
  - Selected parcel IDs written to session state for downstream pages
- **Controllers**: `MapSelectPageController`
- **Full developer guide**: [docs/MAPS.md](./MAPS.md)
- **Example**: [Example Grant with Map journey](../compose/config-broker/example-grants/example-grant-with-map/grants-ui/example-grant-with-map.yaml)

### Multi-page Repeaters

- **Purpose**: Ask the questions for each item of a repeater over several pages
- **Controllers**: `RepeatPageController` followed by one or more `RepeatItemPageController` pages
- **Full guide**: [docs/MULTI-PAGE-REPEATERS.md](./MULTI-PAGE-REPEATERS.md)
- **Example**: [Example grant with multi-page repeater](../compose/config-broker/example-grants/example-grant-with-multi-page-repeater/grants-ui/example-grant-with-multi-page-repeater.yaml)

### Repeater List as a Table

- **Purpose**: Show a repeater's list of added items as a table with chosen columns, instead of the standard list
- **Controllers**: `RepeatPageController`. Optional for a single-page repeater, required for a multi-page repeater
- **Example**: [Example grant with multi-page repeater](../compose/config-broker/example-grants/example-grant-with-multi-page-repeater/grants-ui/example-grant-with-multi-page-repeater.yaml)

Add `config.list` to the repeat page. A single-page repeat page without it keeps the standard list.

```yaml
- title: Business details
  path: /other-businesses
  controller: RepeatPageController
  repeat:
    options:
      name: otherBusinesses
      title: Business
    schema:
      min: 1
      max: 4
  config:
    list:
      title: Other businesses you are sharing water with
      intro: |
        <p class="govuk-body">Add the details of each business that will use water from your project.</p>
        <ul class="govuk-list govuk-list--bullet">
          <li>the business name</li>
          <li>the business address</li>
        </ul>
      addText: Add a business
      continueText: Save and continue
      emptyText: You have not added any businesses
      maxText: You have added the maximum number of businesses
      rangeFromState:
        name: numberOfBusinesses
        ranges:
          ONE: { min: 1, max: 1 }
          TWO_TO_THREE: { min: 2, max: 3 }
      columns:
        - title: Business name
          component: businessName
        - title: Postcode
          component: businessAddress__postcode
```

| Key              | Required | What it does                                                                                                                                                                           | When left out                        |
| ---------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| `columns`        | Yes      | The table columns, in order. `component` is the name of a question on the repeat page or one of its item pages, or one part of a compound question such as `businessAddress__postcode` | The form fails to load               |
| `title`          | No       | The page heading                                                                                                                                                                       | "You have added 2 businesses"        |
| `intro`          | No       | HTML under the heading, such as paragraphs and lists with GOV.UK classes. It can use answers from the journey with `{{ }}`, which are escaped                                          | No intro                             |
| `addText`        | No       | The label of the add button, shown above the table                                                                                                                                     | "Add another"                        |
| `continueText`   | No       | The label of the Continue button, shown below the table                                                                                                                                | "Continue"                           |
| `emptyText`      | No       | The message shown in place of the table when no item has been added                                                                                                                    | "You have not added any businesses"  |
| `maxText`        | No       | The message shown in place of the add button when no more items can be added                                                                                                           | "You cannot add any more businesses" |
| `rangeFromState` | No       | The fewest and most items for each answer to an earlier question, such as a radio with "1" and "2 to 3"                                                                                | The two keys below apply             |
| `minFromState`   | No       | The name of a state variable, such as an earlier number question, holding the fewest items the user must add                                                                           | `repeat.schema.min` applies          |
| `maxFromState`   | No       | The name of a state variable, such as an earlier number question, holding the most items the user can add                                                                              | `repeat.schema.max` applies          |

A heading, label or message set to empty text is treated as left out.

Each row has a Change link and a Remove link. A question's answer is formatted as on Check answers. One part of a
compound question is shown as the user entered it.

Remove opens a confirmation page named after the item's answer in the first column, for example "Remove East Farm
Ltd?", with "Remove and continue" and "Cancel". It returns to the list. Repeat pages without `config.list` keep the
standard remove page.

Unlike the standard list, the table can be empty. The repeat page opens on the list, not on the add form, so Back on
the add or change form returns to the list. The only item can be removed. Continue on an empty list shows an error, and
later pages send the user back to the list until it has the minimum number of items.

`repeat.schema.min` and `repeat.schema.max` always apply, and the forms engine allows a `max` of up to 200 and a `min`
of 1 or more. The other three keys set the limits for one application within that range: a higher or lower number is
brought to the nearest limit in `repeat.schema`. So the minimum is never below 1; to leave a repeater out for some
answers, put a `condition` on the repeat page.

- `rangeFromState` is for an earlier answer that is a choice. `name` is the state variable holding the answer, usually
  the question's name. `ranges` lists, for each saved value of that answer, a `min`, a `max` or both. A limit that is
  left out comes from `repeat.schema`.
- `minFromState` and `maxFromState` are for an earlier answer that is a number. A variable that is not set, or is not a
  number, is ignored.
- When both are set, the range for the user's answer is used. `minFromState` and `maxFromState` apply only when the
  answer has no range listed.

When a change to an earlier answer leaves more items than the maximum, none is removed: Continue on the list shows an
error until the user removes some, later pages send the user back to the list, and in a task list the task is "In
progress".

The form fails to load with a configuration error if a repeat page's `config.list` has no columns, if it or a column
has a key not listed here, if `minFromState` or `maxFromState` is not a name, if `rangeFromState` has no `name` or no
ranges, if a range is not a whole-number `min`, `max` or both with `min` not above `max`, if a column has no `title`
or `component`, or if a `component` is not a question, or a part of a compound question, on the repeat page or its
item pages.

For how the table is used by a multi-page repeater, see [docs/MULTI-PAGE-REPEATERS.md](./MULTI-PAGE-REPEATERS.md).

### Conditional Pages

- **Purpose**: Show content based on previous answers
- **Features**:
  - Conditional logic
  - Dynamic content display
- **Example**: [Example Grant – Conditional page (/conditional-page)](../compose/config-broker/example-grants/example-grant-with-auth/grants-ui/example-grant-with-auth.yaml)

### Landing Pages

- **Purpose**: "Off-journey" interstitial pages that sit outside the normal page walk and are reached only via a status redirect (a `grantRedirectRule`) or a direct link — for example an "Application reopened" page shown before sending the user into their existing answers.
- **Why use them**: They let you surface contextual information about the state of an application (e.g. its GAS/Grants status) before the user continues into a journey page, without inserting an extra step into the standard forward navigation. Because they are positioned after the final journey page, the default V2 page walk never reaches them, so they only appear when a redirect rule or link points at them.
- **Features**:
  - Onward navigation resolved from the page's own `next:` links (with conditions honoured), instead of the default page-order walk; falls back to the form start page when no link matches.
  - Back link suppressed (there is no meaningful previous page).
  - Submit button label pinned to "Continue", overriding any form-wide `submitButtonText`.
  - Save and exit disabled.
- **Controller**: `LandingPageController`
- **Configuration**:
  - Add a page near the end of the form definition (after the final journey page) with `controller: LandingPageController`.
  - Give the page a `path` (e.g. `/reopened`) and any guidance components you want to show.
  - Add `next:` links pointing at where "Continue" should take the user (e.g. `- path: /summary`); add a `condition` on a link to route differently based on state.
  - Point a `grantRedirectRule` at the page's path (e.g. `toGrantsStatus: REOPENED`, `toPath: /reopened`) so the page is entered when the application reaches that status. See [Authentication & Security / Architecture docs](./ARCHITECTURE.md) and the `grantRedirectRules` blocks in the example grants for redirect configuration.
- **Examples**:
  - [Example Grant with Task List (hide questions) – `/reopened` landing page](../compose/config-broker/example-grants/example-grant-with-task-list-hide-questions/grants-ui/example-grant-with-task-list-hide-questions.yaml) plus its [`postSubmission` redirect rule](../compose/config-broker/example-grants/example-grant-with-task-list-hide-questions/grants-ui/example-grant-with-task-list-hide-questions.yaml)
  - [Example Grant with Auth – `/reopened` landing page](../compose/config-broker/example-grants/example-grant-with-auth/grants-ui/example-grant-with-auth.yaml) plus its [`postSubmission` redirect rule](../compose/config-broker/example-grants/example-grant-with-auth/grants-ui/example-grant-with-auth.yaml)

## Guidance Components

Guidance components provide contextual help and information without requiring user input.

### Html Component

- **Purpose**: Custom HTML content
- **Use Cases**: Instructions, information, warnings
- **Features**: Full HTML support with GOV.UK Design System classes
- **Example**: [Example Grant – Start page HTML (/start)](../compose/config-broker/example-grants/example-grant-with-auth/grants-ui/example-grant-with-auth.yaml)

### Details Component

- **Purpose**: Collapsible content sections
- **Use Cases**: Additional information, help text
- **Features**: Expandable/collapsible sections
- **Example**: [Example Grant – Start page details components (/start)](../compose/config-broker/example-grants/example-grant-with-auth/grants-ui/example-grant-with-auth.yaml)

### InsetText Component

- **Purpose**: Highlighted information boxes
- **Use Cases**: Important notices, warnings
- **Features**: Styled information boxes
- **Example**: [Example Grant – Start page inset text (/start)](../compose/config-broker/example-grants/example-grant-with-auth/grants-ui/example-grant-with-auth.yaml)

### Markdown Component

- **Purpose**: Markdown-formatted content
- **Use Cases**: Rich text formatting
- **Features**: Markdown syntax support
- **Example**: [Example Grant – Start page markdown (/start)](../compose/config-broker/example-grants/example-grant-with-auth/grants-ui/example-grant-with-auth.yaml)

### List Component

- **Purpose**: Display predefined lists
- **Use Cases**: Reference data, options
- **Features**: Linked to list definitions
- **Example**: [Example Grant – Autocomplete page list component (/autocomplete-field)](../compose/config-broker/example-grants/example-grant-with-auth/grants-ui/example-grant-with-auth.yaml)

## Form Configuration

### Metadata Configuration

- **Form ID**: Unique identifier for the form
- **Reference Number Prefix**: Custom prefix for application references
- **Submission Configuration**: Grant code and schema path
- **Options**: Grant-scoped configuration options

#### Metadata Options

`submitButtonText` - Override the standard "Continue" button text for all question type pages

### Shutter

- **Purpose**: Make one grant unavailable without affecting other grants. Shuttering the whole platform is done in CDP and takes precedence.
- **Configuration** (environment variables, set per environment in cdp-app-config):
  - `SHUTTER_ENABLED_SLUGS` – comma-separated list of the slugs of shuttered grants, e.g. `woodland,water-management`. Empty by default. The shuttered slugs are logged at startup.
  - `SHUTTER_ENABLED_CONTENT_{SLUG}` – optional trusted HTML shown under the heading, for example when the grant will be back. When it is not set, the page shows a default message. `{SLUG}` is the slug upper-cased with other characters replaced by `_`, e.g. `SHUTTER_ENABLED_CONTENT_WATER_MANAGEMENT`. Use GOV.UK classes such as `govuk-body` and `govuk-link`.
- **Behaviour**: After sign-in, every `/{slug}/...` route of the grant returns the shutter page with status 503: the grant name, the unavailable message, the optional content, the RPA contact details and a link to the Farm and Land Service. The agreements proxy shows the same page only when the grant whose agreement it acts on is shuttered: the grant on a multi-application URL (`?grant=&ref=`), otherwise the grant held in this business's session. So with two grants that have agreements, the live one's agreement stays available while the other is shuttered. The grant name is the `name` of the grant's latest form definition; if the definition cannot be loaded, the page is still shown, without the grant name. The check runs before the application is opened, so a draft keeps its existing answers and nothing more is saved or submitted while the grant is shuttered.
- **Farm and Land Service link**: the SFD home URL (`SFD_HOME_URL`, with `ssoOrgId`) when SFD is enabled and the URL is valid, otherwise the Grants UI home page `/`.
- **Local example**: the local stack shutters the `example-grant-shuttered` example grant by default (`compose.grants-ui.yml`); override `SHUTTER_ENABLED_SLUGS` in `.env` to shutter other grants.
- **Implementation**: [shutter.js](../src/server/shutter/shutter.js), view [grant-shuttered.njk](../src/server/shutter/views/grant-shuttered.njk).

### Confirmation Content Configuration

- **Panel Title**: Reference number panel title
- **Panel Text**: Reference number panel text
- **Custom HTML**: Full HTML content for confirmation page
- **Template Components**: Reusable components like `{{DEFRASUPPORTDETAILS}}`

### Notification Banner

- **Purpose**: Display an important, non-dismissible message to users on every page of a grant journey - for example warning of an upcoming submission deadline or a planned purge of draft applications. Implemented with the GOV.UK [notification banner](https://design-system.service.gov.uk/components/notification-banner/) component.
- **Scope**: Configured per grant via the `metadata.notificationBanner` block, so one scheme can show a banner while others do not. The banner appears on every page **except** those declared in the Excluded Pages (see below).
- **Configuration** (`metadata.notificationBanner`):
  - `enabled` – set `true` to show the banner. When omitted or `false`, no banner renders (this is how a grant opts out).
  - `titleText` – banner heading (e.g. `Important`). **Required** when `enabled` is `true`; a missing `titleText` is a configuration error and throws at render time.
  - `text` – the banner message.
  - `link` – optional call-to-action link. If declared it must include **both** `text` and `href` (an incomplete link is a configuration error and throws). The `href` must be an `http(s)` URL or a same-origin relative path; other schemes (e.g. `javascript:`) are rejected and the banner falls back to text only.
- **Excluded pages**: The list of excluded page path suffixes defaults to `/confirmation` and `/print-submitted-application` and is configurable via the `NOTIFICATION_BANNER_EXCLUDED_PATH_SUFFIXES` environment variable (see [config.js](../src/config/config.js#L280-L287)).
- **Implementation**: The banner params are built in [build-notification-banner-config.js](../src/config/nunjucks/context/build-notification-banner-config.js) and injected into every page via the shared Nunjucks context, then rendered in the base layout [page.njk](../src/server/common/templates/layouts/page.njk).
- **Example**: [Example Grant with Auth – `notificationBanner`](../compose/config-broker/example-grants/example-grant-with-auth/grants-ui/example-grant-with-auth.yaml)

### Page Configuration

- **Title**: Page heading
- **Path**: URL path for the page
- **Controller**: Custom controller (optional)
- **Components**: Array of form components
- **Conditions**: Conditional display logic
- **Next**: Navigation configuration

The two guidance links in the `SelectActionsPageController` consent warning are configured per page:

```yaml
config:
  links:
    sfi_hefer:
      href: https://example.org/sfi-hefer-guidance
    sssi_consent:
      href: https://example.org/sssi-consent-guidance
```

The link names are case-sensitive. Configure absolute HTTPS URLs pointing to the published production guidance, not relative journey URLs. If a URL is omitted, the consent text remains without a link. This configuration does not affect grouped-action hints or the consent-required page.

### Task completion participation

Set `config.excludeFromTaskCompletion: true` when a result or interstitial page should not count towards task completion:

```yaml
config:
  excludeFromTaskCompletion: true
```

The task helper reads this directly from `metadata.pageConfig`. It excludes
the page from completion counts and task-completion requirements; it does not remove the page from the grant journey.
The setting applies only when the page has no required question components and no configured completion requirement
under `metadata.tasklist.completionRequirements`. Those requirements always retain their existing completion semantics.

Default guidance pages and guidance-only `TaskPageController` pages remain excluded. Custom result pages opt in through
their form definitions; Check answers and Declaration remain tasks. A custom controller's exclusion does not depend on
whether it renders Html components or uses a custom view.

## Authentication & Authorization

### Tactical grants landing page

After signing in without a retained grant-journey return URL, users arrive at `/home`. While
`externalLinks.sfd.enabled` is false, this route displays the active grants available to the user's current SBI
from the Grants UI Backend allowlist endpoint. An authenticated request to `/` redirects to `/home`; an unauthenticated
request continues to display the sign-in page.

When `externalLinks.sfd.enabled` is true and `externalLinks.sfd.homeUrl` is a valid HTTP(S) URL, `/home` redirects to
the Farm and land service (Single Front Door) homepage instead. The redirect passes the signed-in user's
`currentRelationshipId` as `ssoOrgId`, using the same business-selection handoff as updating business details. This still
works after you sign out and sign back in, whether you sign in directly or through the Farm and land service
link in the header. The relationship is always taken from the new sign-in, not from the earlier session. If a profile
has no relationship ID, no SSO hint is added.

`SFD_HOME_URL` is separate from `SFD_UPDATE_URL`, which remains the destination for updating business details.
A missing or invalid homepage URL falls back to the tactical landing page and is logged.

### Defra ID Integration

- **Purpose**: Secure user authentication
- **Features**:
  - OpenID Connect (OIDC) protocol
  - JWT token validation
  - User session management
  - Automatic redirect handling
- **Example**: [Auth plugin registration with Defra ID support](../src/plugins/auth.js#L91-L114)

### Allowlist System

- **Backend allowlist**: Per-grant access control driven by the grants-ui-backend allowlist endpoint
- **SBI based**: Access is decided from the signed-in user's Single Business Identifier
- **Access Control**: Users who are not allowlisted for the grant are redirected to `/auth/journey-unauthorised`
- **Example**: [Allowlist plugin](../src/server/common/helpers/allowlist/allowlist.js)
- **Details**: see [Auth & Security – Allowlist Functionality](./AUTH-AND-SECURITY.md#allowlist-functionality) for the full mechanism, including the audit event and fail-closed behaviour

### Session Management

- **Save and Return**: Resume incomplete applications
- **Session Persistence**: Redis-based session storage
- **Timeout Handling**: Automatic session expiration
- **State Rehydration**: Restore user state from backend

### Page Permissions Configuration

Grant journeys support fine-grained permission enforcement configured in the form definition's `metadata.permissions` block.

#### Form Definition Configuration

```yaml
metadata:
  permissions:
    enforce: true # Enable or disable permission checks for the grant
    resource: csApplications # Default grant-wide resource ('csApplications', 'csAgreements', or 'businessDetails')
    pageAccess:
      default: amend # Default required permission for pages ('view', 'amend', or 'submit')
      rules:
        - paths:
            - /declaration
          permission: submit # Requires submit permission on csApplications
        - paths:
            - /claim
          permission: amend
          resource: csAgreements # Claims start page gated by csAgreements amend permission
        - paths:
            - /claim-declaration
          permission: submit
          resource: csAgreements # Claims declaration gated by csAgreements submit permission
        - paths:
            - /claim-confirmation
          permission: view
          resource: csAgreements # Claims confirmation accessible to csAgreements view-only users
    cannotSubmit: # Optional copy overrides for amend-only users attempting to submit
      csApplications:
        pageTitle: You cannot submit this application
        content: |
          <p class="govuk-body">Your progress has been saved.</p>
          <p class="govuk-body">You do not have permission to submit the application.</p>
          <p class="govuk-body">Contact a person in your business with the correct permission level to review and submit the application.</p>
        returnUrl: /summary
        returnText: Return to summary
      csAgreements:
        pageTitle: You cannot submit this claim
        content: |
          <p class="govuk-body">Your progress has been saved.</p>
          <p class="govuk-body">You do not have permission to submit the claim.</p>
          <p class="govuk-body">Contact a person in your business with the correct permission level to review and submit the claim.</p>
        returnUrl: /claim-summary
        returnText: Return to summary
```

To require business details permissions across every page, use a single default without page-specific rules:

```yaml
metadata:
  permissions:
    enforce: true
    resource: businessDetails
    pageAccess:
      default: submit
```

Both `MAKE_LEGAL_CHANGES` and `FULL_PERMISSION` levels from DAL satisfy this default.

#### Mixed Journey Resource Gating

A single grant definition can host both application and claims journeys by overriding the `resource` within individual `pageAccess.rules`:

- **Application pages** default to `resource: csApplications`.
- **Claims pages** specify `resource: csAgreements`.
- In-place "cannot submit" screens and view-only access rules automatically apply the corresponding resource rules and terminology based on the matched page path.

## Conditional Logic

### Conditions

- **Purpose**: Control page visibility and navigation
- **Types**:
  - Boolean value conditions
  - List item reference conditions
  - Complex logical operators
- **Example**: [Example Grant – Yes/No branch to terminal (/yes-no-field)](../compose/config-broker/example-grants/example-grant-with-auth/grants-ui/example-grant-with-auth.yaml) when the user selects "No"

### Conditional Navigation

- **Purpose**: Dynamic page routing based on user input
- **Features**:
  - Multiple navigation paths
  - Conditional page display
  - Dynamic form flow
- **Example**: [Example Grant – Radios page (/radios-field)](../compose/config-broker/example-grants/example-grant-with-auth/grants-ui/example-grant-with-auth.yaml) with different paths per option

## Lists & Data Sources

### List Definitions

- **Purpose**: Predefined data for dropdowns and selections
- **Types**: String-based lists with text/value pairs
- **Features**:
  - Item descriptions
  - Unique identifiers
  - Hierarchical organization
- **Example**: [Example Grant – Country list definition](../compose/config-broker/example-grants/example-grant-with-auth/grants-ui/example-grant-with-auth.yaml)

### Dynamic Lists

- **Purpose**: Support journeys that need to populate options from external services
- **Approach**: Implement custom controllers or plugin extensions to fetch data before rendering form components

## Validation & Error Handling

### Custom Validation Messages

- **Purpose**: User-friendly error messages
- **Features**:
  - Field-specific messages
  - Validation type-specific messages
  - Contextual guidance
- **Example**: ["Enter a country" validation message on the Autocomplete page](../compose/config-broker/example-grants/example-grant-with-auth/grants-ui/example-grant-with-auth.yaml)

### Schema Validation

- **Purpose**: Data structure validation
- **Features**:
  - JSON Schema validation
  - Type checking
  - Range validation
  - Pattern matching
- **Example**: [Email format validation on the Multi Field Form](../compose/config-broker/example-grants/example-grant-with-auth/grants-ui/example-grant-with-auth.yaml)

### Error Display

- **Purpose**: Clear error communication
- **Features**:
  - Inline error messages
  - Error summary
  - Accessibility support
- **Example**: [Example Grant – Yes/No page (/yes-no-field)](../compose/config-broker/example-grants/example-grant-with-auth/grants-ui/example-grant-with-auth.yaml) uses inline errors and summaries when validation fails

## Submission & Confirmation

### Form Submission

- **Purpose**: Submit completed applications
- **Features**:
  - Data validation
  - GAS integration
  - Reference number generation
  - Status tracking
- **Process**: Declaration → Submission → Confirmation
- **Example**: [DeclarationPageController submission workflow](../src/server/declaration/declaration-page.controller.js#L442-L483)

### Confirmation System

- **Purpose**: Post-submission user experience
- **Features**:
  - Custom HTML content
  - Reference number display
  - Next steps guidance
  - Support information
- **Configuration**: Confirmation content defined in the form definition metadata
- **Example**: [ConfirmationPageController renders confirmation view](../src/server/confirmation/confirmation-page.controller.js#L178-L231)

### State Management

- **Purpose**: Application state persistence
- **Features**:
  - Session storage
  - Backend integration
  - State rehydration
  - Progress tracking
- **Example**: [StatePersistenceService integration](../src/server/common/services/state-persistence/state-persistence.service.js#L24-L74) powering save-and-return functionality

## Development Features

### Dev Tools

- **Purpose**: Development and testing support
- **Features**:
  - Demo confirmation pages
  - State clearing
  - Debug information
  - Mock data support
- **Access**: Development environment only
- **Example**: [Dev tools plugin registering development routes](../src/server/dev-tools/index.js#L1-L92)

### Testing Support

- **Purpose**: Automated testing capabilities
- **Features**:
  - Contract testing
  - Integration testing
  - Mock services
  - Test data management
- **Example**: [Vitest scripts defined in package.json](../package.json#L56-L62)

## Best Practices

### Form Design

- Use appropriate components for data types
- Provide clear validation messages
- Implement progressive disclosure
- Ensure accessibility compliance

### Configuration

- Use meaningful page titles and paths
- Implement proper conditional logic
- Configure appropriate validation rules
- Test all user journeys

### Security

- Implement proper authentication
- Use allowlist restrictions
- Validate all user input
- Protect sensitive data

This comprehensive feature set enables the creation of sophisticated, user-friendly grant application forms that can handle complex business logic, validation requirements, and user experience needs.
