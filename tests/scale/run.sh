#!/bin/sh
# Run from the repository root. Isolated project per run, no published ports.
set -eu
cd "$(dirname "$0")/../.."
export COMPOSE_FILE=tests/scale/compose.yaml
export COMPOSE_PROJECT_NAME=orbitscale$(openssl rand -hex 8)
export PGPASS=$(openssl rand -hex 24)
trap 'docker compose down -v' EXIT
docker compose build bench >&2
docker compose up -d --wait postgres redis >&2
docker compose run --rm -T --no-deps bench
