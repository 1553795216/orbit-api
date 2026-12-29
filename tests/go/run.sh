#!/bin/sh
# Only temporary local services. No .env, customer data, or external upstream.
set -eu
cd "$(dirname "$0")/../.."
work=$(mktemp -d)
pass=$(openssl rand -hex 24)
pg=
cache=
cleanup(){
  if [ -n "$pg" ]; then docker stop -t 2 "$pg" >/dev/null; fi
  if [ -n "$cache" ]; then docker stop -t 2 "$cache" >/dev/null; fi
  rm -rf "$work"
}
trap cleanup EXIT
pg=$(docker run --rm -d -e POSTGRES_PASSWORD="$pass" -p 127.0.0.1::5432 postgres:16-alpine)
cache=$(docker run --rm -d -p 127.0.0.1::6379 redis:7-alpine redis-server --requirepass "$pass" --save '' --appendonly no)
export DATABASE_URL="postgres://postgres:$pass@$(docker port "$pg" 5432)/postgres?sslmode=disable"
export REDIS_URL="redis://:$pass@$(docker port "$cache" 6379)/0"
for i in $(seq 1 40); do
  if docker exec "$pg" pg_isready -h 127.0.0.1 -U postgres >/dev/null; then break; fi
  sleep 1
done
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -keyout "$work/key.pem" -out "$work/cert.pem" -subj /CN=localhost -addext subjectAltName=IP:127.0.0.1 2>/dev/null
if [ "${SETUP_TEST:-}" = 1 ]; then
  go build -o "$work/orbit" ./cmd/orbit
  go build -tags orbitmailtest -o "$work/mailtest" ./cmd/orbit
  node tests/go/setup.mjs "$work"
elif [ "${EMAIL_TEST:-}" = 1 ]; then
  go build -tags orbitmailtest -o "$work/mailtest" ./cmd/orbit
  node tests/go/email.mjs "$work"
else
  go build -o "$work/orbit" ./cmd/orbit
  node tests/go/contract.mjs "$work"
fi
