#!/bin/sh
# Sets up and starts the phase 0 trial. Run once; to start over, `docker compose down -v`.
set -eu
cd "$(dirname "$0")"

if docker compose run --rm --no-deps --entrypoint test synapse -f /data/whatsapp-registration.yaml 2>/dev/null; then
	echo 'Already set up. Starting.'
else
	docker compose run --rm --no-deps \
		-e SYNAPSE_SERVER_NAME=trial.localhost -e SYNAPSE_REPORT_STATS=no \
		synapse generate
	docker compose run --rm --no-deps -v "$PWD/synapse-config.py:/synapse-config.py:ro" \
		--entrypoint python synapse /synapse-config.py
	docker compose run --rm --no-deps -v "$PWD/bridge-config.sh:/bridge-config.sh:ro" \
		-v yapiba-matrix-trial_synapse:/synapse --entrypoint sh whatsapp /bridge-config.sh
fi

docker compose up -d --wait synapse
docker compose up -d
echo
echo 'Now make your account (you pick the password):'
echo "  docker compose -f $PWD/compose.yaml exec synapse register_new_matrix_user -c /data/homeserver.yaml -u owner --no-admin http://localhost:8008"
echo 'Then open http://localhost:8009'
