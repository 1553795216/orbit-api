#!/bin/sh
# Build the production image, then run only the private services with scratch volumes.
set -eu
cd "$(dirname "$0")/../.."
export COMPOSE_PROJECT_NAME=orbitcheck$(openssl rand -hex 6)
export ORBIT_GO_IMAGE=orbit-api:"$COMPOSE_PROJECT_NAME"
work=$(mktemp -d)
cp compose.yaml compose.scale.yaml "$work/"
cp rates.example.json "$work/rates.json"
unset COMPOSE_FILE
docker build -t "$ORBIT_GO_IMAGE" .
cd "$work"
cleanup(){
  docker compose -f compose.yaml -f compose.scale.yaml down -v
  docker image rm "$ORBIT_GO_IMAGE" >/dev/null
  rm -rf "$work"
}
trap cleanup EXIT
unset DOMAIN POSTGRES_PASSWORD REDIS_PASSWORD
cat >.env <<CONF
DOMAIN=test.invalid
POSTGRES_PASSWORD=$(openssl rand -hex 24)
REDIS_PASSWORD=$(openssl rand -hex 24)
ADMIN_PASSWORD=$(openssl rand -hex 24)
DEEPSEEK_API_KEY=isolated
UPSTREAM_URL=https://example.invalid/chat
CONF
docker compose up --wait --wait-timeout 75 --no-build relay
export COMPOSE_FILE=compose.yaml:compose.scale.yaml
docker compose up --wait --wait-timeout 75 --no-build replica || { docker compose logs --tail=10 relay replica; exit 1; }
docker compose exec -T relay wget -q --header='Host: test.invalid' -O - http://127.0.0.1:3180/ | grep -q '<html'
docker compose exec -T replica wget -q --header='Host: test.invalid' -O - http://127.0.0.1:3180/healthz | grep -q 'true'
echo 'PASS Go main + replica health checks'
