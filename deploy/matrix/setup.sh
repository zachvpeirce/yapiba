#!/bin/sh
# Sets up Synapse and the WhatsApp bridge, makes your Matrix account, and starts everything.
# Safe to run again: what is already set up is left alone.
set -eu
cd "$(dirname "$0")"

if ! docker compose run --rm --no-deps --entrypoint test synapse -f /data/appservices.done 2>/dev/null; then
	docker compose run --rm --no-deps synapse generate
	docker compose run --rm --no-deps --entrypoint python synapse /yapiba/synapse-config.py
	docker compose run --rm --no-deps whatsapp-setup
	docker compose run --rm --no-deps --entrypoint touch synapse /data/appservices.done
fi

docker compose up -d --wait synapse
if ! docker compose exec -T synapse test -s /secrets/token; then
	echo 'Now your Matrix account. Pick a password of at least 10 characters and keep it.'
	docker compose exec synapse python /yapiba/account.py
fi
docker compose up -d
echo
echo 'Open Yapiba, then Settings, Channels. Under Matrix, press Sign in to networks to link WhatsApp.'
