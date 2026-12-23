#!/bin/bash
# Updates https://arrhibo.com on the VPS to the latest origin/main.   Run from the repository: bash scripts/deploy-vps.sh
# Backs up the database, keeps the previous source (src.old) and image (arrhiboo-app:previous). Touches only /opt/arrhiboo.
set -euo pipefail
cd "$(dirname "$0")/.."
HOST=root@187.124.17.229
KEY="$HOME/.ssh/arrhiboo_deploy"
SSH=(ssh -i "$KEY" -o BatchMode=yes "$HOST")
# GOOGLE_CLIENT_ID is public; it is taken from the local .env and added to the server once.
CID=$(grep -E '^GOOGLE_CLIENT_ID=' .env 2>/dev/null | tail -1 | cut -d= -f2- | tr -d '\r' || true)

git fetch -q origin
git archive --format=tar.gz origin/main | "${SSH[@]}" 'cat > /opt/arrhiboo/src.tar.gz'
"${SSH[@]}" "CID='$CID' bash -s" <<'REMOTE'
set -euo pipefail
cd /opt/arrhiboo
./backup.sh </dev/null      # every command here must not read stdin: the script itself arrives on it
docker tag arrhiboo-app arrhiboo-app:previous
rm -rf src.new && mkdir src.new && tar -xzf src.tar.gz -C src.new && rm src.tar.gz
rm -rf src.old && mv src src.old && mv src.new src
if [ -n "$CID" ] && ! grep -q '^GOOGLE_CLIENT_ID=' app.env; then echo "GOOGLE_CLIENT_ID=$CID" >> app.env; fi
docker compose build -q app </dev/null
./migrate.sh </dev/null
docker compose up -d app </dev/null
sleep 10
curl -fsS http://127.0.0.1:3100/healthz; echo
docker compose exec -T app node scripts/import-card-samples.js </dev/null      # hidden sample designs; skips those already added
REMOTE
curl -fsS https://arrhibo.com/api/auth/providers; echo
echo "deployed $(git rev-parse --short origin/main)"
