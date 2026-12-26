#!/usr/bin/env bash
set -euo pipefail
image=${1:?Provide the image to test}
root=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
name="ob-mcp-ci-$$"
cleanup() {
  docker rm -f "$name" >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT
# Use a fresh directory even on a workstation with a real vault.
cp -R "$root/scripts" "$work/"
cp "$root/package.json" "$root/package-lock.json" "$work/"
cd "$work"
npm ci --ignore-scripts --no-audit --no-fund
node scripts/fixtures.mjs
docker run -d --name "$name" --read-only --cap-drop ALL \
  --security-opt no-new-privileges:true --user "$(id -u):$(id -g)" \
  -p 127.0.0.1:38472:3000 -v "$work/sandbox/para:/notes" \
  -e NOTES_DIR=/notes -e RULES_FILE=/notes/AGENTS.md \
  -e OB_MCP_FULL_VAULT=1 -e OB_MCP_EXCLUDED_ROOT=03-Resources "$image"
for attempt in {1..30}; do
  if docker exec -i "$name" node --input-type=module < "$root/deploy/health.mjs" 2>/dev/null; then
    node scripts/check.mjs --vps
    exit 0
  fi
  sleep 1
done
echo "MCP health check failed" >&2
exit 1
