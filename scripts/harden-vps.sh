#!/bin/bash
# Server hardening for the VPS that runs arrhibo.com. Run from the repository, ONE step at a time:
#     bash scripts/harden-vps.sh check      (reads only)
#     bash scripts/harden-vps.sh nginx      (arrhibo.com site only)
#     bash scripts/harden-vps.sh app        (arrhiboo container only)
#     bash scripts/harden-vps.sh ssh        (WHOLE SERVER: password sign-in off, keys only)
#     bash scripts/harden-vps.sh firewall   (WHOLE SERVER: only SSH, HTTP, HTTPS reachable)
#     bash scripts/harden-vps.sh fail2ban   (WHOLE SERVER)
#     bash scripts/harden-vps.sh updates    (WHOLE SERVER: security updates; does not reboot)
# The server is shared with another project: before a WHOLE SERVER step, make sure whoever runs it signs in with an SSH key.
set -euo pipefail
STEP="${1:-}"
case "$STEP" in check|nginx|app|ssh|firewall|fail2ban|updates) ;; *) sed -n '2,11p' "$0"; exit 1 ;; esac
ssh -i "$HOME/.ssh/arrhiboo_deploy" -o BatchMode=yes root@187.124.17.229 "bash -s -- $STEP" <<'REMOTE'
set -euo pipefail
case "$1" in
check)
  sshd -T | grep -E '^(permitrootlogin|passwordauthentication|maxauthtries|x11forwarding)'
  ufw status | head -1
  echo "fail2ban: $(systemctl is-active fail2ban || true)"
  echo "pending security updates: $(apt list --upgradable 2>/dev/null | grep -ci secur || true)"
  [ -f /var/run/reboot-required ] && echo "reboot required" || true
  ;;
nginx)
  site=/etc/nginx/sites-available/arrhibo.com
  zones=/etc/nginx/conf.d/arrhiboo-limits.conf
  grep -q 'arrhiboo_req' "$site" && { echo "already applied"; exit 0; }
  cp -p "$site" "/root/arrhibo.com.nginx.bak"
  printf 'limit_req_zone $binary_remote_addr zone=arrhiboo_req:10m rate=20r/s;\nlimit_conn_zone $binary_remote_addr zone=arrhiboo_conn:10m;\n' > "$zones"
  sed -i '0,/client_max_body_size 25m;/s//client_max_body_size 25m;\n    server_tokens off;\n    client_header_timeout 20s;\n    client_body_timeout 30s;\n    limit_req zone=arrhiboo_req burst=120 nodelay;\n    limit_req_status 429;\n    limit_conn arrhiboo_conn 60;/' "$site"
  if nginx -t; then systemctl reload nginx; echo "nginx limits applied"; else cp -p /root/arrhibo.com.nginx.bak "$site"; rm -f "$zones"; echo "reverted"; exit 1; fi
  ;;
app)
  cd /opt/arrhiboo
  [ -e compose.override.yml ] && { echo "compose.override.yml already exists, not touched"; exit 0; }
  printf 'services:\n  app:\n    security_opt: ["no-new-privileges:true"]\n    cap_drop: ["ALL"]\n    pids_limit: 200\n    mem_limit: 1g\n' > compose.override.yml
  docker compose up -d app </dev/null
  sleep 10
  curl -fsS http://127.0.0.1:3100/healthz || { rm compose.override.yml; docker compose up -d app </dev/null; echo "reverted"; exit 1; }
  echo; echo "container restrictions applied"
  ;;
ssh)
  [ -s /root/.ssh/authorized_keys ] || { echo "no SSH key installed: refusing"; exit 1; }
  # the first value wins in sshd, so this file is named to be read before the others
  printf 'PasswordAuthentication no\nPermitRootLogin prohibit-password\nMaxAuthTries 3\nX11Forwarding no\n' > /etc/ssh/sshd_config.d/00-hardening.conf
  if sshd -t; then systemctl reload ssh; sshd -T | grep -E '^(permitrootlogin|passwordauthentication)'; else rm /etc/ssh/sshd_config.d/00-hardening.conf; echo "reverted"; exit 1; fi
  ;;
firewall)
  ufw allow 22/tcp; ufw allow 80/tcp; ufw allow 443/tcp
  ufw default deny incoming; ufw default allow outgoing
  ufw --force enable; ufw status
  ;;
fail2ban)
  DEBIAN_FRONTEND=noninteractive apt-get install -y -q fail2ban </dev/null >/dev/null
  printf '[sshd]\nenabled = true\nbackend = systemd\nmaxretry = 5\nfindtime = 10m\nbantime = 1h\n' > /etc/fail2ban/jail.d/sshd.local
  systemctl enable --now fail2ban; systemctl restart fail2ban; sleep 2; fail2ban-client status sshd
  ;;
updates)
  apt-get update -q </dev/null >/dev/null
  DEBIAN_FRONTEND=noninteractive unattended-upgrade -v </dev/null | tail -5
  [ -f /var/run/reboot-required ] && echo "A reboot is still required (it briefly stops every site on the server)." || true
  ;;
esac
REMOTE
