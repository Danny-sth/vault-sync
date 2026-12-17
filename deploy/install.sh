#!/usr/bin/env bash
# Install or update the Cipher Sync server on a Debian or Ubuntu host. Safe to run again.
#
#   git clone https://github.com/Danny-sth/cipher-sync.git /root/vault-sync
#   cp deploy/.env.example deploy/.env      # fill in the tokens
#   deploy/install.sh [--restore FILE.tar.gz | --restore-from root@OLD_HOST]
#
# Steps: packages, git pull, build the jar, /opt/vault-sync (jar and application.yml),
# optional data restore, the systemd service, the health-check timer, fail2ban, ufw, checks.
#
# The server listens on plain HTTP at port 8444. TLS is the job of a reverse proxy in front
# of it (nginx, Caddy, Traefik): forward /api, /ws and /mcp to 127.0.0.1:8444.
set -euo pipefail

DEPLOY="$(cd "$(dirname "$0")" && pwd)"
REPO="$(dirname "$DEPLOY")"
OPT=/opt/vault-sync
VAULT=/opt/obsidian-vault
PORT=8444
RESTORE="" ; RESTORE_FROM=""
ARGS=("$@")
while [ $# -gt 0 ]; do
  case "$1" in
    --restore) RESTORE="$2"; shift 2 ;;
    --restore-from) RESTORE_FROM="$2"; shift 2 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

log() { echo -e "\n== $*"; }
[ "$(id -u)" = 0 ] || { echo "run as root" >&2; exit 1; }
[ -f "$DEPLOY/.env" ] || { echo "missing $DEPLOY/.env (template: .env.example)" >&2; exit 1; }
chmod 600 "$DEPLOY/.env"
set -a; . "$DEPLOY/.env"; set +a
# There is no encryption key here: the server only ever sees ciphertext.
for v in VAULT_SYNC_TOKEN VAULT_SYNC_MCP_TOKEN; do
  [ -n "${!v:-}" ] || { echo "$v is not set in .env" >&2; exit 1; }
done

log "packages"
export DEBIAN_FRONTEND=noninteractive
need=()
for p in git curl openjdk-21-jdk-headless maven nodejs fail2ban ufw gettext-base; do
  dpkg -s "$p" >/dev/null 2>&1 || need+=("$p")
done
# Node.js may come from another source than apt: leave it alone then.
command -v node >/dev/null && need=("${need[@]/nodejs}")
if [ -n "$(echo "${need[@]:-}" | tr -d ' ')" ]; then apt-get update -qq && apt-get install -y -qq ${need[@]}; fi

log "code (git pull)"
SELF_BEFORE="$(sha256sum "$0" | cut -d' ' -f1)"
git -C "$REPO" pull --ff-only -q || echo "git pull skipped (no access to origin, or local changes)"
# The pull may have changed this very script, and bash would go on with the old text.
if [ "$(sha256sum "$0" | cut -d' ' -f1)" != "$SELF_BEFORE" ]; then exec "$0" ${ARGS[@]+"${ARGS[@]}"}; fi

log "build the jar"
( cd "$REPO/server" && mvn -q -DskipTests clean package )
JAR="$(ls "$REPO"/server/target/vault-sync-server-*.jar | grep -v original | head -1)"
install -d -m 755 "$OPT" "$OPT/data" "$VAULT"
if ! cmp -s "$JAR" "$OPT/vault-sync.jar"; then install -m 644 "$JAR" "$OPT/vault-sync.jar"; JAR_CHANGED=1; fi
# Left over from releases that could run shell commands: the feature is gone.
rm -rf "$OPT/commands"

log "configuration"
umask 077
envsubst '${VAULT_SYNC_TOKEN} ${VAULT_SYNC_MCP_TOKEN}' < "$DEPLOY/application.yml.template" > "$OPT/application.yml.new"
cmp -s "$OPT/application.yml.new" "$OPT/application.yml" 2>/dev/null && rm "$OPT/application.yml.new" || { mv "$OPT/application.yml.new" "$OPT/application.yml"; CFG_CHANGED=1; }
umask 022

if [ -n "$RESTORE_FROM" ] || [ -n "$RESTORE" ]; then
  log "restore data"
  systemctl stop vault-sync 2>/dev/null || true
  if [ -n "$RESTORE_FROM" ]; then
    ssh "$RESTORE_FROM" "cd /root/vault-sync/deploy && ./backup.sh -" | tar -C / -xzf -
  else
    tar -C / -xzf "$RESTORE"
  fi
  echo "vault: $(find "$VAULT" -type f | wc -l) files"
  CFG_CHANGED=1
fi

log "service user (the server does not run as root)"
id -u vault-sync >/dev/null 2>&1 || useradd --system --home-dir "$OPT" --shell /usr/sbin/nologin vault-sync
if [ -n "$(find "$VAULT" "$OPT/data" "$OPT/application.yml" ! -user vault-sync -print -quit)" ]; then
  # Stopped first: a chown reaches the running watcher as a change of every file.
  systemctl stop vault-sync 2>/dev/null || true
  chown -R vault-sync:vault-sync "$VAULT" "$OPT/data" "$OPT/application.yml"
  CFG_CHANGED=1
fi
chmod 750 "$VAULT" "$OPT/data"

log "systemd service"
install -m 644 "$DEPLOY/systemd/vault-sync.service" /etc/systemd/system/vault-sync.service
systemctl daemon-reload
systemctl enable vault-sync >/dev/null 2>&1
if [ -n "${JAR_CHANGED:-}${CFG_CHANGED:-}" ] || ! systemctl is-active -q vault-sync; then systemctl restart vault-sync; fi
for i in $(seq 1 60); do curl -sf -o /dev/null "http://127.0.0.1:$PORT/actuator/health" && break; sleep 2; done
curl -sf -o /dev/null "http://127.0.0.1:$PORT/actuator/health" || { journalctl -u vault-sync -n 30 --no-pager; echo "the server did not start" >&2; exit 1; }

log "health-check timer (restarts a hung server)"
install -m 755 "$DEPLOY/scripts/healthcheck.sh" "$OPT/healthcheck.sh"
install -m 644 "$DEPLOY/systemd/vault-sync-healthcheck.service" /etc/systemd/system/vault-sync-healthcheck.service
install -m 644 "$DEPLOY/systemd/vault-sync-healthcheck.timer" /etc/systemd/system/vault-sync-healthcheck.timer
systemctl daemon-reload
systemctl enable --now vault-sync-healthcheck.timer >/dev/null 2>&1

log "fail2ban"
install -m 644 "$DEPLOY/fail2ban/jail.local" /etc/fail2ban/jail.local
systemctl enable fail2ban >/dev/null 2>&1; systemctl restart fail2ban

log "ufw"
ufw allow 22/tcp comment ssh >/dev/null
ufw allow 80/tcp comment http >/dev/null
ufw allow 443/tcp comment https >/dev/null
for net in ${ALLOW_FROM:-}; do
  ufw allow from "$net" to any port "$PORT" proto tcp comment "reverse proxy to cipher-sync" >/dev/null
done
ufw --force enable >/dev/null

log "checks"
# || true: the WebSocket check holds the connection until -m expires and curl exits with 28.
# The response code (101) has arrived by then.
code() { curl -s -o /dev/null -w '%{http_code}' "$@" || true; }
BASE="http://127.0.0.1:$PORT"
API=$(code -H "X-Auth-Token: $VAULT_SYNC_TOKEN" "$BASE/api/health")
NOAUTH=$(code "$BASE/api/health")
MCP=$(code "$BASE/mcp")
WS=$(code --http1.1 -m 5 -H "Connection: Upgrade" -H "Upgrade: websocket" -H "Sec-WebSocket-Version: 13" \
       -H "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==" "$BASE/ws?token=$VAULT_SYNC_TOKEN")
echo "api=$API (200) noauth=$NOAUTH (401) mcp-noauth=$MCP (401) ws=$WS (101)"
[ "$API" = 200 ] && [ "$NOAUTH" = 401 ] && [ "$MCP" = 401 ] && [ "$WS" = 101 ] \
  && echo "OK: the server is installed" || { echo "FAIL: the checks did not pass" >&2; exit 1; }

# Sockets stuck in CLOSE_WAIT on the server port are the early sign of a connection leak:
# enough of them exhaust Tomcat's connection limit and the server stops answering.
CLOSE_WAIT=$(ss -tn "( sport = :$PORT or dport = :$PORT )" 2>/dev/null | grep -c CLOSE-WAIT || true)
[ "$CLOSE_WAIT" -gt 200 ] 2>/dev/null \
  && echo "WARN: $CLOSE_WAIT sockets in CLOSE_WAIT on :$PORT, which looks like a connection leak" >&2 \
  || echo "close_wait=$CLOSE_WAIT"
