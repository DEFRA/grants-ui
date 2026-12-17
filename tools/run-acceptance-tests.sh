#!/bin/bash
set -e

# Usage:
#   Run all acceptance tests:
#     ./tools/run-acceptance-tests.sh
#
#   Dump service logs and diagnostics on failure (disabled by default):
#     ACCEPTANCE_DIAGNOSTICS=true ./tools/run-acceptance-tests.sh
#
#   Run a specific feature file:
#     ./tools/run-acceptance-tests.sh ./acceptance/test/features/allowlist.feature

TEST_COMMAND='npm run test:ci'
FEATURE_FILE="${1:-}"

if [ -n "$FEATURE_FILE" ]; then
  TEST_COMMAND="$TEST_COMMAND -- --spec $FEATURE_FILE"
fi

# Suites to run, space-separated. Default is all of them (what CI runs — do not
# change that default). Override locally to scope a run, e.g.
#   ACCEPTANCE_SUITES="grants-ui-acceptance-tests" ./tools/run-acceptance-tests.sh
# The grasslands, water-management and woodland suites include @ci tests that assume
# CI-seeded allowlist state absent in a plain local stack.
ACCEPTANCE_SUITES="${ACCEPTANCE_SUITES:-grants-ui-acceptance-tests grants-config-grasslands-grants-ui-tests grants-config-water-management-grants-ui-tests grants-config-woodland-grants-ui-tests}"

# compose.tests.yml shares the "grants-ui" compose project with the main stack, so
# the running stack's containers would otherwise be reported as orphans.
HOOK=""
for suite in $ACCEPTANCE_SUITES; do
  step="COMPOSE_IGNORE_ORPHANS=true docker compose -f compose.tests.yml run --quiet-pull --rm ${suite} $TEST_COMMAND"
  if [ -z "$HOOK" ]; then HOOK="$step"; else HOOK="$HOOK && $step"; fi
done
export ACCEPTANCE_TESTS_HOOK="$HOOK"

"$(dirname "$0")/docker-compose-smoke-test.sh"
