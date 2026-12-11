#!/usr/bin/env bash
set -euo pipefail

# Runs the Land Grants API contract tests (src/server/land-grants/contract-tests)
# against a version of @defra/land-grants-contract-schemas.
#
# Usage:
#   Against the pinned version in package.json:
#     ./tools/check-land-grants-contract.sh
#
#   Against the latest published version (or any version or dist-tag):
#     ./tools/check-land-grants-contract.sh latest
#     ./tools/check-land-grants-contract.sh 1.2.0
#
# Other versions are installed into a temporary directory and swapped in through
# a Vitest alias, so node_modules and package-lock.json are left untouched.

PACKAGE='@defra/land-grants-contract-schemas'
VERSION="${1:-}"

cd "$(dirname "$0")/.."

if [ -n "$VERSION" ]; then
  INSTALL_DIR="$(mktemp -d)"
  trap 'rm -rf "$INSTALL_DIR"' EXIT
  npm install --prefix "$INSTALL_DIR" --no-save --no-package-lock --ignore-scripts --no-audit --no-fund \
    "$PACKAGE@$VERSION" >/dev/null
  export LAND_GRANTS_CONTRACT_SCHEMAS_DIR="$INSTALL_DIR/node_modules/$PACKAGE"
fi

SCHEMAS_DIR="${LAND_GRANTS_CONTRACT_SCHEMAS_DIR:-$PWD/node_modules/$PACKAGE}"
RESOLVED_VERSION="$(node -p "require('$SCHEMAS_DIR/package.json').version")"
echo "Checking the Land Grants API contract against $PACKAGE@$RESOLVED_VERSION"

if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
  echo "Land Grants API contract checked against \`$PACKAGE@$RESOLVED_VERSION\`" >>"$GITHUB_STEP_SUMMARY"
fi

npx vitest run --coverage.enabled=false src/server/land-grants/contract-tests
