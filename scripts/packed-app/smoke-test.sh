#!/usr/bin/env bash

# Packed-app smoke test.
#
# Publishes the built @strapi/* packages to a throwaway local registry (Verdaccio), scaffolds a
# TypeScript and a JavaScript app with create-strapi-app from that registry, then builds and boots
# both. Workspace links hide broken tarballs (missing `files`, wrong `exports`/`types`) and
# install-resolution problems; installing from a registry shows them. Nothing is published to npm
# and no secrets are needed.
#
# `yarn release` rewrites the versions in every package.json, so run this in CI or a throwaway
# checkout. Set PACKED_APP_ALLOW_LOCAL=1 to run it elsewhere.

set -euo pipefail

cd "$(dirname "$0")/../.."

if [[ -z "${CI:-}" && -z "${PACKED_APP_ALLOW_LOCAL:-}" ]]; then
  echo "This script rewrites package.json versions in the working tree." >&2
  echo "Run it in CI or a throwaway checkout, or set PACKED_APP_ALLOW_LOCAL=1." >&2
  exit 1
fi

VERDACCIO_VERSION=6.11.4
REGISTRY_PORT="${PACKED_APP_REGISTRY_PORT:-4873}"
APP_PORT="${PACKED_APP_PORT:-1337}"
REGISTRY="http://127.0.0.1:${REGISTRY_PORT}"
VERSION="0.0.0-packed.$(git rev-parse HEAD)"
DIST_TAG=packed

WORK="$(mktemp -d)"
pids=()

cleanup() {
  local status=$?
  for pid in "${pids[@]:-}"; do
    kill "$pid" 2>/dev/null || true
  done
  if [[ $status -ne 0 ]]; then
    for log in "$WORK"/*.log; do
      [[ -f "$log" ]] || continue
      echo "::group::tail of $(basename "$log")"
      tail -n 60 "$log"
      echo "::endgroup::"
    done
  fi
  rm -rf "$WORK"
  exit $status
}
trap cleanup EXIT

# Install Verdaccio before the registry points at it. The install uses the default registry.
npm install --prefix "$WORK/verdaccio" --no-audit --no-fund --silent "verdaccio@${VERDACCIO_VERSION}"

# Everything is proxied to npm, so third-party dependencies (including the @strapi/design-system
# and @strapi/icons packages) resolve normally. Published packages stay in the temp folder.
cat > "$WORK/verdaccio.yaml" <<EOF
storage: ${WORK}/storage
auth:
  htpasswd:
    file: ${WORK}/htpasswd
uplinks:
  npmjs:
    url: https://registry.npmjs.org/
packages:
  '**':
    access: \$all
    publish: \$all
    proxy: npmjs
max_body_size: 200mb
log: { type: stdout, format: pretty, level: warn }
EOF

"$WORK/verdaccio/node_modules/.bin/verdaccio" \
  --config "$WORK/verdaccio.yaml" --listen "127.0.0.1:${REGISTRY_PORT}" > "$WORK/verdaccio.log" 2>&1 &
pids+=($!)
disown # so bash doesn't print "Terminated" when the cleanup trap kills it

for attempt in $(seq 60); do
  curl -fsS "$REGISTRY/-/ping" > /dev/null 2>&1 && break
  [[ "$attempt" -lt 60 ]] || { echo "Verdaccio did not start" >&2; exit 1; }
  sleep 1
done

# npm refuses to publish without credentials, so give it a placeholder token. Verdaccio accepts
# any publisher.
cat > "$WORK/npmrc" <<EOF
registry=${REGISTRY}/
//127.0.0.1:${REGISTRY_PORT}/:_authToken=packed-app-smoke-test
EOF
export NPM_CONFIG_USERCONFIG="$WORK/npmrc"

echo "Publishing ${VERSION} to ${REGISTRY}"
VERSION="$VERSION" DIST_TAG="$DIST_TAG" ./scripts/pre-publish.sh --yes

export STRAPI_TELEMETRY_DISABLED=true
mkdir -p "$WORK/apps"

smoke_test_app() {
  local language=$1
  local name="app-${language}"
  local dir="$WORK/apps/$name"

  echo "::group::Scaffold and install ${name}"
  (
    cd "$WORK/apps"
    npx --yes "create-strapi-app@${VERSION}" "$name" \
      --non-interactive --use-npm "--${language}" --no-example --no-git-init --no-run --skip-cloud
  )
  echo "::endgroup::"

  echo "::group::Build ${name}"
  (cd "$dir" && npm run build)
  echo "::endgroup::"

  echo "Starting ${name}"
  (cd "$dir" && HOST=127.0.0.1 PORT="$APP_PORT" exec ./node_modules/.bin/strapi start) \
    > "$WORK/${name}-start.log" 2>&1 &
  local app_pid=$!
  pids+=("$app_pid")

  local healthy=false
  for _ in $(seq 90); do
    if curl -fsS "http://127.0.0.1:${APP_PORT}/_health" > /dev/null 2>&1; then
      healthy=true
      break
    fi
    kill -0 "$app_pid" 2>/dev/null || break
    sleep 2
  done

  kill "$app_pid" 2>/dev/null || true
  wait "$app_pid" 2>/dev/null || true

  if [[ "$healthy" != true ]]; then
    echo "${name} did not become healthy" >&2
    return 1
  fi
  echo "${name} is healthy"
}

smoke_test_app typescript
smoke_test_app javascript
