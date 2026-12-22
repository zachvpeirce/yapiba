#!/usr/bin/env bash
# Runs a built image against a throwaway Postgres, with made-up secrets given as files.
# Usage: scripts/smoke-image.sh <image>
set -euo pipefail

image=${1:?usage: scripts/smoke-image.sh <image>}
name=yap-smoke-$$
secrets=$(mktemp -d)

cleanup() {
	status=$?
	if [ "$status" -ne 0 ]; then docker logs "$name-app" || true; fi
	docker rm -fv "$name-app" "$name-db" "$name-demo" "$name-pw" >/dev/null 2>&1 || true
	docker volume rm "$name-data" >/dev/null 2>&1 || true
	docker network rm "$name" >/dev/null 2>&1 || true
	rm -rf "$secrets"
}
trap cleanup EXIT

# Whether a container's log has a line. The log is read whole first: piped to `grep -q`, which
# stops at the first match, `docker logs` can fail on the closed pipe and `pipefail` reports that.
logged() {
	local log
	log=$(docker logs "$1" 2>&1)
	grep -Eq "$2" <<<"$log"
}

openssl rand -hex 32 >"$secrets/auth"
echo smoke-client-secret >"$secrets/oidc"
echo "postgres://postgres:smoke@$name-db:5432/postgres" >"$secrets/db"
# The app does not run as the user who made these.
chmod 755 "$secrets"
chmod 644 "$secrets"/*

docker network create "$name" >/dev/null
docker run -d --name "$name-db" --network "$name" -e POSTGRES_PASSWORD=smoke postgres:17-alpine >/dev/null
docker run -d --name "$name-app" --network "$name" -p 127.0.0.1::3000 \
	-v "$secrets:/run/secrets:ro" \
	-e DATABASE_URL_FILE=/run/secrets/db \
	-e OIDC_CLIENT_SECRET_FILE=/run/secrets/oidc \
	-e BETTER_AUTH_SECRET_FILE=/run/secrets/auth \
	-e OIDC_ISSUER=http://issuer.invalid -e OIDC_CLIENT_ID=smoke \
	-e OWNER_EMAIL=owner@example.com \
	-e BETTER_AUTH_URL=http://localhost:3000 -e ORIGIN=http://localhost:3000 \
	"$image" >/dev/null

health=starting
for _ in $(seq 60); do
	health=$(docker inspect -f '{{.State.Health.Status}}' "$name-app")
	[ "$health" = healthy ] && break
	sleep 2
done
echo "health: $health"
[ "$health" = healthy ]

base=http://$(docker port "$name-app" 3000/tcp)
expect() {
	# The origin check runs before the sign-in check, so a POST has to look like it came from the page.
	got=$(curl -s -o /dev/null -w '%{http_code}' -X "$1" -H 'Origin: http://localhost:3000' "$base$2")
	echo "$1 $2 -> $got"
	[ "$got" = "$3" ]
}
expect GET /login 200
expect GET / 303
# A method the route table does not list is refused as if the address did not exist.
expect POST /api/records 401
expect GET /api/records 404
expect GET /no/such/address 404
# For monitoring: the database answers and this copy holds the lock. The lock may need a second
# try if the database was not up for the first, so wait for it instead of asking once.
ready=0
for _ in $(seq 20); do
	[ "$(curl -s -o /dev/null -w '%{http_code}' "$base/readyz")" = 200 ] && ready=1 && break
	sleep 1
done
echo "/readyz -> $(curl -s "$base/readyz")"
[ "$ready" = 1 ]

# Startup logs identify the running build version.
logged "$name-app" 'Yapiba v[0-9]+\.[0-9]+\.[0-9]+' || {
	echo "Missing startup version log"
	exit 1
}

# The database setup files made it into the image and ran.
docker exec "$name-db" psql -U postgres -tAc \
	"select count(*) from information_schema.tables where table_schema = 'public'" |
	{ read -r tables && echo "tables: $tables" && [ "$tables" -gt 0 ]; }

# A stop must end within seconds, or every deploy (one copy, `Recreate`) waits out the grace period.
started=$SECONDS
docker stop -t 30 "$name-app" >/dev/null
took=$((SECONDS - started))
echo "docker stop took ${took}s"
[ "$took" -le 5 ]
[ "$(docker inspect -f '{{.State.ExitCode}}' "$name-app")" = 0 ]

# Demo mode: opens with no sign-in and no database, and refuses one beside live settings.
docker run -d --name "$name-demo" -p 127.0.0.1::3000 \
	-e YAP_DEMO=1 -e ORIGIN=http://localhost:3000 "$image" >/dev/null
base=http://$(docker port "$name-demo" 3000/tcp)
up=0
for _ in $(seq 60); do
	curl -sf -o /dev/null "$base/healthz" && up=1 && break
	sleep 1
done
[ "$up" = 1 ] || { docker logs "$name-demo"; exit 1; }
expect GET /tasks 200
expect GET /login 303
expect POST /api/providers 403
expect POST /mcp 403

# A server that will not start answers nothing, or says so: never the practice screens.
docker rm -f "$name-demo" >/dev/null
docker run -d --name "$name-demo" -p 127.0.0.1::3000 \
	-e YAP_DEMO=1 -e ORIGIN=http://localhost:3000 -e DATABASE_URL=postgres://nowhere/x \
	"$image" >/dev/null
# It exits as soon as it has read its settings; a busy machine takes a while to get that far.
for _ in $(seq 60); do
	logged "$name-demo" 'will not start' && break
	sleep 1
done
got=$(curl -s -o /dev/null -w '%{http_code}' "http://$(docker port "$name-demo" 3000/tcp 2>/dev/null)/tasks" || true)
echo "demo beside live settings -> $got"
[ "$got" != 200 ]
logged "$name-demo" 'will not start with DATABASE_URL'

# A forgotten password: `auth:reset` runs inside the image, and the new one signs in.
password_app() {
	docker run -d --name "$name-pw" -p 127.0.0.1::3000 -v "$name-data:/data" -v "$secrets:/run/secrets:ro" \
		-e YAP_DATA_DIR=/data -e BETTER_AUTH_SECRET_FILE=/run/secrets/auth \
		-e BETTER_AUTH_URL=http://localhost:3000 -e ORIGIN=http://localhost:3000 "$image" >/dev/null
	base=http://$(docker port "$name-pw" 3000/tcp)
	for _ in $(seq 60); do
		curl -sf -o /dev/null "$base/healthz" && return
		sleep 1
	done
	docker logs "$name-pw"
	return 1
}
password_app
expect GET /login 200
docker stop "$name-pw" >/dev/null
docker rm "$name-pw" >/dev/null
printf 'owner@example.com\nmade-up smoke password\n' |
	docker run -i --rm -v "$name-data:/data" -e YAP_DATA_DIR=/data --entrypoint npm "$image" run auth:reset
password_app
got=$(curl -s -o /dev/null -w '%{http_code}' -H 'Origin: http://localhost:3000' \
	-H 'content-type: application/json' \
	-d '{"email":"owner@example.com","password":"made-up smoke password"}' "$base/api/auth/sign-in/email")
echo "sign in after reset -> $got"
[ "$got" = 200 ]

echo "Image OK"
