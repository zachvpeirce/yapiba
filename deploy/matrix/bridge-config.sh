#!/bin/sh
# Writes the bridge's settings and registration. Run by setup.sh inside the bridge image, with
# Synapse's data at /synapse. Prints no secret.
set -eu
cd /data

[ -f config.yaml ] || /usr/bin/mautrix-whatsapp -c config.yaml -e >/dev/null

DOUBLE_PUPPET="as_token:$(yq '.as_token' /synapse/doublepuppet.yaml)"
# What Yapiba shows to sign the bridge in. Kept where Yapiba (user 1000) can read it.
[ -s /secrets/provisioning ] ||
	(umask 077 && head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n' >/secrets/provisioning)
PROVISIONING="$(cat /secrets/provisioning)"
export DOUBLE_PUPPET PROVISIONING

yq -i '
	.homeserver.address = "http://synapse:8008" |
	.homeserver.domain = strenv(MATRIX_SERVER_NAME) |
	.appservice.address = "http://whatsapp:29318" |
	.appservice.hostname = "0.0.0.0" |
	.appservice.port = 29318 |
	.database.type = "sqlite3-fk-wal" |
	.database.uri = "file:/data/whatsapp.db?_txlock=immediate" |
	.bridge.permissions = {("@owner:" + strenv(MATRIX_SERVER_NAME)): "admin"} |
	.provisioning.shared_secret = strenv(PROVISIONING) |
	.double_puppet.servers = {} |
	.double_puppet.secrets = {(strenv(MATRIX_SERVER_NAME)): strenv(DOUBLE_PUPPET)} |
	.encryption.allow = false |
	.matrix.ghost_extra_profile_info = true |
	.matrix.message_status_events = true |
	.backfill.enabled = true |
	.backfill.max_initial_messages = 2000 |
	.network.displayname_template = "{{or .FullName .BusinessName .PushName .Phone .RedactedPhone \"Unknown user\"}} (WA)" |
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
# Synapse runs as user 991 and has to read both. Yapiba runs as user 1000.
chown 991:991 /synapse/whatsapp-registration.yaml /synapse/doublepuppet.yaml
chown 1000:1000 /secrets/provisioning
chmod 400 /secrets/provisioning
