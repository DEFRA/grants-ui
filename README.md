# grants-ui

[![Security Rating](https://sonarcloud.io/api/project_badges/measure?project=DEFRA_grants-ui&metric=security_rating)](https://sonarcloud.io/summary/new_code?id=DEFRA_grants-ui)
[![Quality Gate Status](https://sonarcloud.io/api/project_badges/measure?project=DEFRA_grants-ui&metric=alert_status)](https://sonarcloud.io/summary/new_code?id=DEFRA_grants-ui)
[![Coverage](https://sonarcloud.io/api/project_badges/measure?project=DEFRA_grants-ui&metric=coverage)](https://sonarcloud.io/summary/new_code?id=DEFRA_grants-ui)

A YAML-configured grant application form engine built on Node.js, Hapi, and the [DXT Forms Engine](https://github.com/DEFRA/dxt-forms-engine). Supports multiple grant types with Defra ID authentication, task lists, save-and-return, and submission to GAS.

Development and acceptance-test [example grant configs](compose/config-broker/example-grants/README.md)
live in this repo. Edit their YAML/JSON and run `gt refresh-examples` to publish
changes to the local stack; technical versions are generated automatically.

## Quick Start

```bash
nvm use
npm ci
npm run dev
```

Or with Grants TUI / Docker (interactive):

```bash
npm link   # once — makes `gt` available globally
gt
```

Or with Docker (non-interactive):

```bash
npm run docker:up
```

## Features

The Grants UI service provides a comprehensive set of features for building grant application forms. Key features include:

- **Form Components**: 13 different input components (TextField, RadiosField, CheckboxesField, etc.)
- **Page Types**: Summary, Declaration, Confirmation, Terminal, and Conditional pages
- **Guidance Components**: Html, Details, InsetText, Markdown, and List components
- **Authentication**: Defra ID integration with allowlist support
- **Conditional Logic**: Dynamic page routing and content display
- **Validation**: Custom validation messages and schema validation
- **Configuration**: YAML-based form definitions with confirmation content

For complete documentation of all available features, see [FEATURES.md](docs/FEATURES.md).

## Documentation

| Document                                               | Description                                                                |
| ------------------------------------------------------ | -------------------------------------------------------------------------- |
| [Getting Started](docs/GETTING-STARTED.md)             | Requirements, setup, environment variables, project structure, npm scripts |
| [Architecture](docs/ARCHITECTURE.md)                   | Forms engine, state model, task lists, GAS integration, confirmation pages |
| [Features](docs/FEATURES.md)                           | Form components, page types, guidance, conditional logic, validation       |
| [Authentication & Security](docs/AUTH-AND-SECURITY.md) | Defra ID, allowlist, cookies, sessions, S2S auth, CDP rate limiting        |
| [Docker](docs/DOCKER.md)                               | Development/production images, Docker Compose, HA proxy, debugging         |
| [Testing](docs/TESTING.md)                             | Unit, integration, acceptance, and mutation testing                        |
| [Logging & Error Handling](docs/LOGGING-AND-ERRORS.md) | Structured logging system, error classes, log codes                        |
| [FCP Audit Events](docs/AUDIT.md)                      | Publishing audit events to the FCP Audit service, config, local testing    |
| [Analytics](docs/ANALYTICS.md)                         | Google Analytics 4 tracking configuration                                  |
| [Consolidated View API](docs/CONSOLIDATED-VIEW.md)     | DAL GraphQL endpoint and configuration                                     |
| [Development Tools](docs/DEV-TOOLS.md)                 | Dev routes, demo pages, journey runner                                     |
| [Utility Scripts](tools/README.md)                     | Form upload tool, cookie unsealing utility                                 |
| [Grants TUI](docs/DOCKER.md#grants-tui)                | Interactive Grants TUI (`gt`, or `gtx` fallback)                           |
| [Payment Architecture](src/server/payment/README.md)   | Payment page controllers, strategies, and configuration                    |

## GitHub Actions dependencies

GitHub Actions dependencies are pinned to immutable commits in
[`.github/workflows/actions.lock`](.github/workflows/actions.lock), including
remote actions used by composite actions such as `DEFRA/cdp-build-action`.
Workflow `uses:` references keep readable version tags where available; the
lockfile records the commit, repository ID and owner ID that GitHub verifies.

After adding a workflow or changing an action reference, run these commands from
the repository root with an authenticated [GitHub CLI](https://cli.github.com/):

```bash
gh extension install github/gh-actions-lock --pin v0.5.1
gh actions-lock
gh actions-lock --verify
```

If the extension is already installed, check `gh actions-lock --version` and
upgrade it deliberately when updating the verification action. Review and commit
the workflow changes and generated lockfile together; do not edit the lockfile
by hand. Review changed commits and investigate any owner or repository ID change.
For a deliberate refresh of a moving transitive reference, review its upstream
history before running `gh actions-lock --relock`. Never automate
`--accept-moved`.

Dependabot checks GitHub Actions every Monday with a seven-day cooldown. It
updates action versions and their existing lockfile entries in the same pull
request, including the versioned `github/gh-actions-lock` verification action.
New workflows must be onboarded with `gh actions-lock`; Dependabot does not add
missing workflow coverage. The **Verify GitHub Actions lockfile** workflow runs
upstream provenance and coverage checks on pull requests and pushes to `main`,
using only a read-only token, including on Dependabot pull requests.

Lockfiles do not cover cross-repository reusable workflow calls or container
base images. The CDP build action uses `anothrNick/github-tag-action`, whose
Dockerfile base image is outside the lockfile; the verifier reports this warning.
See GitHub's [lockfile guidance](https://docs.github.com/en/actions/how-tos/secure-your-work/lock-workflow-dependencies).

## Licence

THIS INFORMATION IS LICENSED UNDER THE CONDITIONS OF THE OPEN GOVERNMENT LICENCE found at:

<http://www.nationalarchives.gov.uk/doc/open-government-licence/version/3>

The following attribution statement MUST be cited in your products and applications when using this information.

> Contains public sector information licensed under the Open Government license v3

### About the licence

The Open Government Licence (OGL) was developed by the Controller of Her Majesty's Stationery Office (HMSO) to enable
information providers in the public sector to license the use and re-use of their information under a common open
licence.

It is designed to encourage use and re-use of information freely and flexibly, with only a few conditions.
