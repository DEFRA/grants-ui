#!/bin/bash
set -e

# Detect and set up container runtime (Docker or Podman)
CONTAINER_RUNTIME=""
if command -v docker &> /dev/null; then
    CONTAINER_RUNTIME="docker"
    echo "Using Docker as container runtime"
    # Test that docker actually works
    if ! docker --version &> /dev/null; then
        echo "Warning: docker command found but not working properly"
    fi
elif command -v podman &> /dev/null; then
    CONTAINER_RUNTIME="podman"
    echo "Using Podman as container runtime"
    # Test that podman actually works
    if ! podman --version &> /dev/null; then
        echo "Error: podman command found but not working properly"
        exit 1
    fi
    # Create docker function that calls podman
    docker() {
        podman "$@"
    }
else
    echo "Error: Neither docker nor podman is installed or in PATH"
    echo "Please install either Docker or Podman to run this script"
    exit 1
fi

# Both local and CI runs use this checkout's examples and downloaded real configs.
"$(dirname "$0")/setup-local-config.sh"

GRASSLANDS_TAG=$(curl -s https://api.github.com/repos/DEFRA/grants-config-grasslands/tags | jq -r '.[0].name')

if [ -z "$GRASSLANDS_TAG" ]; then
  echo "Error: Could not fetch grasslands tag"
  exit 1
fi

# The grasslands journey tests (and the GAS schema they validate against) are
# built from grants-config-grasslands at this tag; see compose.tests.yml.
echo "Using grasslands journey tests at version $GRASSLANDS_TAG"
export GRASSLANDS_TAG

WATER_MANAGEMENT_TAG=$(curl -s https://api.github.com/repos/DEFRA/grants-config-water-management/tags | jq -r '.[0].name')

if [ -z "$WATER_MANAGEMENT_TAG" ]; then
  echo "Error: Could not fetch water-management tag"
  exit 1
fi

# The water-management journey tests (and the GAS schema they validate against) are
# built from grants-config-water-management at this tag; see compose.tests.yml.
echo "Using water-management journey tests at version $WATER_MANAGEMENT_TAG"
export WATER_MANAGEMENT_TAG

WOODLAND_TAG=$(curl -s https://api.github.com/repos/DEFRA/grants-config-woodland/tags | jq -r '.[0].name')

if [ -z "$WOODLAND_TAG" ]; then
  echo "Error: Could not fetch woodland tag"
  exit 1
fi

# The woodland journey tests (and the GAS schema they validate against) are
# built from grants-config-woodland at this tag; see compose.tests.yml.
echo "Using woodland journey tests at version $WOODLAND_TAG"
export WOODLAND_TAG

COMPOSE_COMMAND='docker compose -f compose.infra.yml -f compose.grants-ui.yml -f compose.ha.yml -f compose.land-grants.yml -f compose.ci.yml'
DIAGNOSTICS_DUMPED=false

dump_diagnostics() {
  if [ "${DIAGNOSTICS_DUMPED}" = "true" ]; then
    return
  fi

  DIAGNOSTICS_DUMPED=true

  echo ""
  echo "--- Current Service Status ---"
  eval "${COMPOSE_COMMAND} ps" || true
  docker compose -f compose.tests.yml ps || true

  for service in grants-ui grants-ui-backend grants-config-broker floci fcp-defra-id-stub; do
    echo ""
    echo "--- ${service} Service Logs ---"
    eval "${COMPOSE_COMMAND} logs --no-color --tail=300 ${service}" || true
  done

  echo ""
  echo "--- Floci Resources ---"
  eval "${COMPOSE_COMMAND} exec -T floci aws --endpoint-url=http://localhost:4566 s3 ls" || true
  eval "${COMPOSE_COMMAND} exec -T floci aws --endpoint-url=http://localhost:4566 sqs list-queues" || true
  eval "${COMPOSE_COMMAND} exec -T floci aws --endpoint-url=http://localhost:4566 sns list-topics" || true
}

# Guarantee teardown of both the main stack and the ephemeral test stack on
# any exit (success, failure, or interrupt). This ensures that even if a test
# suite hook exits non-zero under `set -e`, containers, networks and volumes
# are still cleaned up instead of being left running locally.
cleanup() {
  status=$?
  trap - EXIT

  if [ "${status}" -ne 0 ]; then
    echo ""
    if [ "${ACCEPTANCE_DIAGNOSTICS:-false}" = "true" ]; then
      echo "Failure detected; dumping docker compose diagnostics before cleanup..."
      dump_diagnostics
    else
      echo "Failure detected. Set ACCEPTANCE_DIAGNOSTICS=true to dump docker compose diagnostics on failure."
    fi
  fi

  echo ""
  echo "Cleaning up docker compose stacks..."
  # The test suites run in the same compose project as the main stack, so
  # --remove-orphans also removes any test containers left by an interrupted run.
  if [ -n "${COMPOSE_COMMAND:-}" ]; then
    eval "${COMPOSE_COMMAND} down -v --remove-orphans" || true
  fi

  exit "${status}"
}
trap cleanup EXIT

echo "Cleaning up this test project's previous stack..."
eval "${COMPOSE_COMMAND} down -v --remove-orphans"
echo "Building docker compose containers..."
eval "${COMPOSE_COMMAND} build --quiet > /dev/null 2>&1"
echo "Starting services with docker compose..."
eval "${COMPOSE_COMMAND} up -d --quiet-pull --scale grants-ui=2 --scale grants-ui-backend=2"

echo "Waiting for services to be healthy..."
ATTEMPTS=0
MAX_ATTEMPTS=60

echo "Waiting for grants-ui service to start..."
until eval "${COMPOSE_COMMAND} ps grants-ui"  | grep -q "Up"; do
    if [ ${ATTEMPTS} -eq ${MAX_ATTEMPTS} ]; then
        echo "Error: Timed out waiting for grants-ui service to start."
        exit 1
    fi
    printf '.'
    ATTEMPTS=$(($ATTEMPTS+1))
    sleep 2
done

echo "Service started, now waiting for health check to pass..."

ATTEMPTS=0

until curl -skf https://localhost:4000/health >/dev/null 2>&1; do
    if [ ${ATTEMPTS} -eq ${MAX_ATTEMPTS} ]; then
        echo "Error: Timed out waiting for grants-ui service to be accessible."
        exit 1
    fi
    printf 'h'
    ATTEMPTS=$(($ATTEMPTS+1))
    sleep 3
done

echo "All services are healthy!"

echo "Waiting for example-grant-with-auth backend definition to be available..."
ATTEMPTS=0
READINESS_OUTPUT=""
until READINESS_OUTPUT=$(node ./tools/check-backend-form-definition-ready.js 2>&1); do
    if [ ${ATTEMPTS} -eq ${MAX_ATTEMPTS} ]; then
        echo "Error: Timed out waiting for example-grant-with-auth backend definition to be available."
        echo "${READINESS_OUTPUT}"
        exit 1
    fi
    printf 'f'
    ATTEMPTS=$(($ATTEMPTS+1))
    sleep 3
done
echo "${READINESS_OUTPUT}"

# land-grants-api only learns its actions when the config broker's land-grants
# message has been consumed from SQS, which can land after the stack reports
# healthy. Until then every parcel has no actions and no consent requirements.
echo "Waiting for land-grants-api to have loaded its actions config..."
ATTEMPTS=0
until [ "$(eval "${COMPOSE_COMMAND} exec -T land-grants-backend-postgres sh -c 'psql -U \"\$POSTGRES_USER\" -d \"\$POSTGRES_DB\" -tAc \"select count(*) from actions\"'" 2>/dev/null | tr -d '[:space:]')" -gt 0 ] 2>/dev/null; do
    if [ ${ATTEMPTS} -eq ${MAX_ATTEMPTS} ]; then
        echo "Error: Timed out waiting for land-grants-api actions config."
        exit 1
    fi
    printf 'a'
    ATTEMPTS=$(($ATTEMPTS+1))
    sleep 3
done
echo " land-grants-api actions config loaded."

# Apply any local form-definition overrides (compose/config-broker/local-form-definitions)
# on top of the ingested repo definitions, so the acceptance run exercises
# form-def changes that are not yet merged into the config repos.
#
# Overrides only ever exist locally: the folder is git-ignored except for its
# README, so a CI checkout never contains any override files. Run the applier
# only when at least one override file is actually present. This keeps the
# applier local-only and, crucially, avoids invoking a Node script that imports
# third-party packages (semver, yaml) on the CI runner host, where npm
# dependencies are not installed and the import would fail with ERR_MODULE_NOT_FOUND.
LOCAL_FORM_DEFS_DIR="compose/config-broker/local-form-definitions"
if find "${LOCAL_FORM_DEFS_DIR}" -type f \( -name '*.yaml' -o -name '*.yml' \) 2>/dev/null | grep -q .; then
  echo "Applying local form-definition overrides..."
  node ./tools/apply-local-form-defs.mjs enable
else
  echo "No local form-definition overrides present; skipping applier."
fi

echo "Service Status:"
eval "${COMPOSE_COMMAND} ps"

if [ -n "${ACCEPTANCE_TESTS_HOOK:-}" ]; then
  echo "Running Acceptance Tests..."
  eval "${ACCEPTANCE_TESTS_HOOK}"
fi

# Teardown is handled by the cleanup() trap registered above.
echo ""
echo "Tests complete."
