#!/usr/bin/env bash
# Back up the server's data for a restore or a move: the vault (encrypted blobs) and the H2 metadata.
#   ./backup.sh            writes /root/vault-sync-backup-<date>.tar.gz
#   ./backup.sh -          writes the tar.gz to stdout (install.sh --restore-from user@old-host)
# The service is stopped while the archive is taken, so the vault and H2 agree, then started.
set -euo pipefail
OUT="${1:-/root/vault-sync-backup-$(date +%Y%m%d-%H%M%S).tar.gz}"
systemctl stop vault-sync
trap 'systemctl start vault-sync' EXIT
if [ "$OUT" = "-" ]; then
  tar -C / -czf - opt/obsidian-vault opt/vault-sync/data
else
  tar -C / -czf "$OUT" opt/obsidian-vault opt/vault-sync/data
  chmod 600 "$OUT"
  echo "$OUT"
fi
