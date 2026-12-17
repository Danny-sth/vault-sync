#!/usr/bin/env bash
# Watchdog: restart the service when /actuator/health does not answer in time.
# Run by a systemd timer (vault-sync-healthcheck.timer), installed by install.sh.
#
# A hung server can keep its process alive and log nothing, so systemd's Restart=always
# does not catch it. spring.mvc.async.request-timeout fixes the one known cause; this timer
# covers the rest.
set -euo pipefail

if ! curl -sf -o /dev/null --max-time 5 http://127.0.0.1:8444/actuator/health; then
  logger -t vault-sync-healthcheck "health check failed, restarting vault-sync"
  systemctl restart vault-sync
fi
