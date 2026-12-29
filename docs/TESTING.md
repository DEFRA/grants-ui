# Testing

- [Testing Framework](#testing-framework)
  - [Test Types](#test-types)
  - [Running Tests](#running-tests)
  - [Test Configuration](#test-configuration)
  - [Mutation Testing](#mutation-testing)
  - [Land Grants API Contract](#land-grants-api-contract)
- [Code Quality & Linting](#code-quality--linting)
- [Acceptance Testing](#acceptance-testing)
  - [Compose Files](#compose-files)
  - [Running Tests Locally](#running-tests-locally)
  - [Running Individual Acceptance Tests](#running-individual-acceptance-tests)
  - [Parallel Test Execution](#parallel-test-execution)
  - [Changes to Journey Test Repositories](#changes-to-journey-test-repositories)
  - [CI](#ci)

## Testing Framework

The application uses **Vitest** as its test framework with custom module aliases for mocking external dependencies like `@defra/forms-engine-plugin`.

### Test Types

The test suite is organized into different categories:

- **Unit Tests**: Fast, isolated tests for individual functions and components (run with `npm run test:unit`)
- **Integration Tests**: Slower tests that verify interactions between components, external services, or the full server stack
- **Acceptance Tests**: End-to-end browser tests for complete user journeys (run with `npm run test:acceptance`)

### Running Tests

```bash
# Run all tests with coverage (unit + integration)
npm test

# Run only unit tests (fast, excludes slow integration tests)
npm run test:unit

# Run acceptance tests
npm run test:acceptance

# Run tests in watch mode during development
npm run test:watch
```

### Test Configuration

- `vitest.config.js` - Main configuration for all tests
- `vitest.unit.config.js` - Configuration for unit tests only (excludes integration tests)

Integration tests are identified by:

- Tests that start the full Hapi server (e.g., `start-server.test.js`)
- Tests using real timers/delays rather than mocks (e.g., `retry.test.js`)

### Mutation Testing

The project uses **Stryker Mutator** to assess test quality by introducing mutations (small code changes) and verifying that tests catch them.

**Running Mutation Tests:**

```bash
# Run Stryker mutation testing
npx stryker run

# View the mutation report
open reports/mutation/mutation.html
```

**Configuration:**

- `stryker.config.mjs` - Main Stryker configuration
- `testRunner: 'vitest'` - Uses Stryker's Vitest runner plugin
- `vitest.configFile: 'vitest.stryker.config.js'` - Vitest config used for mutation runs (also runnable directly via `npm run test:stryker`)
- Reports are generated in `reports/mutation/` directory

**What Mutation Testing Does:**

Stryker creates modified versions of your code (mutants) by:

- Changing operators (`===` to `!==`, `&&` to `||`)
- Modifying conditionals (`>` to `>=`, `<` to `<=`)
- Removing optional chaining (`?.`)
- Altering return values

Each mutant is tested against your test suite. If tests fail, the mutant is "killed" (good). If tests pass, the mutant "survived" (indicates weak test coverage).

**Mutation Score:**

The mutation score indicates test effectiveness:

- **100%**: All mutants killed - excellent test quality
- **80-99%**: Most mutants killed - good test quality
- **60-79%**: Some mutants survived - tests need improvement
- **<60%**: Many mutants survived - significant test gaps

**Best Practices:**

- Run mutation tests on specific files or modules rather than the entire codebase (faster feedback)
- Focus on critical business logic and complex conditionals
- Use mutation reports to identify untested edge cases
- Mutation testing complements (not replaces) code coverage metrics

### Land Grants API Contract

Grants UI checks its Land Grants API integration against the Joi schemas the Land Grants API team publishes as [`@defra/land-grants-contract-schemas`](https://www.npmjs.com/package/@defra/land-grants-contract-schemas). The version in `package.json` is pinned. Requests are checked strictly, because the Land Grants API rejects anything outside its contract. Responses are checked leniently, so the API can add fields without breaking Grants UI.

**At test time**, the contract tests in `src/server/land-grants/contract-tests` fail when:

- a request built by Grants UI (payloads and path parameters for every endpoint it calls) does not match the contract
- a Land Grants API response in `mockserver/expectations.json` (used locally and by the acceptance tests) does not match the contract

They run as part of `npm test`, so every PR is checked against the pinned version. To run them on their own, or against another published version:

```bash
npm run test:contract               # pinned version
npm run test:contract:latest        # latest published version
npm run test:contract -- 1.2.0      # any version or dist-tag
```

The **Land Grants Contract Check** workflow runs them against the latest published version every night, and on demand from the Actions tab on any branch. It does not run on PRs, so an upstream release cannot fail an unrelated PR. Only failures or timeouts of scheduled runs alert `#grants-ui-support`; manually triggered runs do not. When it fails, either Grants UI or its mocks need updating for the upstream change, or the change needs raising with the Land Grants API team. Bump the pinned version once Grants UI is compatible.

**At run time**, `src/server/land-grants/services/land-grants-contract.js` checks every Land Grants API request and JSON response. `LAND_GRANTS_CONTRACT_VALIDATION` controls what happens on a mismatch:

| Value    | Behaviour                                                                                                  |
| -------- | ---------------------------------------------------------------------------------------------------------- |
| `log`    | Default. Logs `LAND_GRANTS.CONTRACT_MISMATCH` at error level and carries on                                |
| `strict` | Throws `LandGrantsContractError`. The default in local Compose, so the acceptance tests fail on mismatches |
| `off`    | No checks                                                                                                  |

## Code Quality & Linting

- **Neostandard**: Modern JavaScript/Node.js linting configuration that provides opinionated code quality rules
- **TSX**: Modern Node.js runtime used for development server (better ES module support)

## Acceptance Testing

Acceptance tests are run against a containerised system with stubs for Defra ID and GAS. The system is stood up by `docker-compose-smoke-test.sh`, which accepts test hooks to run after the system is healthy.

GeospatialField journey steps populate the submitted textarea with a fixed GeoJSON point, including its description and grid references. The acceptance stack disables forms-engine maps through `compose.ci.yml`, so these journeys do not require Ordnance Survey credentials, map clicks or software GPU rendering. Form validation, persistence, check answers and GAS submission still use the normal journey flow; map drawing itself is not covered by these steps.

### Compose Files

There is an override file `compose.ci.yml` which stands the system up at `https://grants-ui-proxy:4000`. Test suites are run in their own containers on the same Docker network.

All test suite services (acceptance tests, journey tests) are defined in `compose.tests.yml` at the root of the repository.

### Running Tests Locally

| Command                           | What it runs          |
| --------------------------------- | --------------------- |
| `./tools/run-acceptance-tests.sh` | Acceptance tests only |

Or via npm:

```bash
npm run test:acceptance
```

### Running Individual Acceptance Tests

The core acceptance test source lives in `acceptance/`. To run tests locally against `localhost:3000` without Docker, tag the scenarios you want to run with `@runme` in the feature file, then run:

```bash
./acceptance/run-local.sh
```

This installs dependencies and runs all `@runme`-tagged scenarios. Playwright downloads and manages its own Chromium browser — no separate Chrome installation is required. The browser window is visible by default so you can watch the test run.

Prerequisites:

- The full stack running via `npm run docker:up`

### Parallel Test Execution

The acceptance tests support parallel execution via the `MAX_INSTANCES` environment variable, which sets the number of parallel workers for the core acceptance tests.

```bash
MAX_INSTANCES=4 ./tools/run-acceptance-tests.sh
```

### Changes to Journey Test Repositories

The grants-ui acceptance tests live in the `acceptance/` directory of this repository and are built locally as part of the Docker test run — there is no separate image to publish.

The grasslands, water-management and woodland journey tests live in `test/grants-ui/` of [grants-config-grasslands](https://github.com/DEFRA/grants-config-grasslands), [grants-config-water-management](https://github.com/DEFRA/grants-config-water-management) and [grants-config-woodland](https://github.com/DEFRA/grants-config-woodland) respectively. The `grants-config-grasslands-grants-ui-tests`, `grants-config-water-management-grants-ui-tests` and `grants-config-woodland-grants-ui-tests` services build them straight from those repositories at their latest release tags (`GRASSLANDS_TAG`, `WATER_MANAGEMENT_TAG` and `WOODLAND_TAG`, resolved by `docker-compose-smoke-test.sh`), so the tests and the GAS schema they validate against always match the config version under test. Nothing is published for them.

### CI

The `run-acceptance-tests.sh` script is run as part of the GitHub PR workflow for grants-ui.
