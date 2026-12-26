#!/usr/bin/env bash
set -euo pipefail
umask 077
cd /opt/ob-mcp
exec 9>state/lock
flock -n 9 || exit 0
export DOCKER_CONFIG=/root/.docker
repository=ghcr.io/taylor-xy0827/ob-mcp
compose=(docker compose --project-name ob-mcp -f compose.yaml -f compose.vps.yaml -f deploy/compose.images.yaml)
# The VPS operator selects the vault locally. Image updates never change it.
if [[ -f state/simulation && ! -e state/production ]]; then
  export OB_MCP_DATA_DIR="$PWD/sandbox/para"
elif [[ -f state/production && ! -e state/simulation ]]; then
  export OB_MCP_DATA_DIR="$PWD/sandbox/headless"
  test ! -e "$OB_MCP_DATA_DIR/03-Resources"
  # Headless creates an empty metadata directory even with config sync disabled.
  if [[ -d "$OB_MCP_DATA_DIR/.obsidian" ]]; then
    test ! -L "$OB_MCP_DATA_DIR/.obsidian"
    test -z "$(find "$OB_MCP_DATA_DIR/.obsidian" -mindepth 1 ! -type d -print -quit)"
  fi
else
  echo "Missing or ambiguous deployment mode" >&2
  exit 1
fi
test -f "$OB_MCP_DATA_DIR/AGENTS.md"
test ! -L "$OB_MCP_DATA_DIR"

record() {
  printf '%s\n' "$2" > "state/$1.next"
  mv "state/$1.next" "state/$1"
}

healthy() {
  for attempt in {1..12}; do
    if timeout 5 "${compose[@]}" exec -T mcp node --input-type=module < deploy/health.mjs 2>/dev/null; then
      return 0
    fi
    sleep 1
  done
  return 1
}

start() {
  export OB_MCP_IMAGE="$1"
  "${compose[@]}" up -d --no-deps --no-build --pull never mcp && healthy
}

previous=$(cat state/current 2>/dev/null || true)
if [[ ${1:-} == --rehearse ]]; then
  test -f state/simulation
  # Local test images never overwrite the release tag or leave the server.
  [[ -n "$previous" && ${2:-} =~ ^ob-mcp-rehearsal:[a-z0-9-]+$ ]] || exit 2
  candidate=$2
else
  [[ $# == 0 ]] || exit 2
  docker pull "$repository:main" >/dev/null
  candidate=$(docker image inspect "$repository:main" --format '{{index .RepoDigests 0}}')
  [[ "$candidate" =~ ^ghcr.io/taylor-xy0827/ob-mcp@sha256:[a-f0-9]{64}$ ]] || exit 1
fi
export OB_MCP_IMAGE="$candidate"
if grep -Fxq "$candidate" state/rejected 2>/dev/null; then
  echo "Skipping rejected image $candidate"
  exit 0
fi
if [[ "$candidate" == "$previous" ]]; then
  running=$("${compose[@]}" ps --status running -q mcp)
  if [[ -n "$running" ]]; then exit 0; fi
fi
echo "Deploying $candidate"
if start "$candidate"; then
  record current "$candidate"
  echo "Healthy: $candidate"
  exit 0
fi
echo "Health check failed: $candidate" >&2
if [[ -n "$previous" && "$previous" != "$candidate" ]]; then
  printf '%s\n' "$candidate" >>state/rejected
  echo "Restoring $previous"
  if start "$previous"; then
    echo "Rollback passed: $previous"
    exit 1
  fi
  echo "Rollback health check failed" >&2
elif [[ -z "$previous" ]]; then
  "${compose[@]}" stop mcp
fi
exit 2
