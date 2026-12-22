#!/bin/sh
# Writes the bridge's config and registration. Runs inside the bridge image, from setup.sh,
# with Synapse's data at /synapse. Prints no token.
set -eu
cd /data

/usr/bin/mautrix-whatsapp -c config.yaml -e >/dev/null

DOUBLE_PUPPET="as_token:$(yq '.as_token' /synapse/doublepuppet.yaml)"
export DOUBLE_PUPPET

yq -i '
	.homeserver.address = "http://synapse:8008" |
	.homeserver.domain = "trial.localhost" |
	.appservice.address = "http://whatsapp:29318" |
	.appservice.hostname = "0.0.0.0" |
	.appservice.port = 29318 |
	.database.type = "sqlite3-fk-wal" |
	.database.uri = "file:/data/whatsapp.db?_txlock=immediate" |
	.bridge.permissions = {"@owner:trial.localhost": "admin"} |
	.bridge.phone_numbers_in_profile = true |
	.matrix.ghost_extra_profile_info = true |
	.matrix.message_status_events = true |
	.double_puppet.servers = {} |
	.double_puppet.secrets = {"trial.localhost": strenv(DOUBLE_PUPPET)} |
	.encryption.allow = false |
	.backfill.enabled = true |
	.backfill.max_initial_messages = 2000 |
	.network.history_sync.max_initial_conversations = 30 |
	.network.history_sync.request_full_sync = true |
	.network.history_sync.full_sync_config.days_limit = 3650 |
	.network.history_sync.full_sync_config.size_mb_limit = 10240 |
	.network.history_sync.full_sync_config.storage_quota_mb = 10240 |
	.network.enable_status_broadcast = false |
	.logging.min_level = "info" |
	.logging.writers = [{"type": "stdout", "format": "pretty"}]
' config.yaml

/usr/bin/mautrix-whatsapp -g -c config.yaml -r registration.yaml >/dev/null

cp registration.yaml /synapse/whatsapp-registration.yaml
# Synapse runs as user 991 and has to read both.
chown 991:991 /synapse/whatsapp-registration.yaml /synapse/doublepuppet.yaml
