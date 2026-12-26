#!/usr/bin/env bash
set -euo pipefail
sudo -v
read -rsp 'GitHub token (classic, read:packages): ' token
printf '\n'
[[ -n "$token" ]]
printf '%s' "$token" | sudo -n docker login ghcr.io -u taylor-xy0827 --password-stdin
unset token
sudo -n chmod 600 /root/.docker/config.json
sudo -n systemctl start ob-mcp-update.service
sudo -n systemctl enable --now ob-mcp-update.timer
