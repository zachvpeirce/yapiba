#!/bin/sh
# Runs Yapiba from this checkout against the trial's Matrix server, for you to look at. It reads
# your real chats into ~/.yapiba-matrix-trial (delete that folder afterwards). Run it yourself.
#
#   sh deploy/matrix/trial/try.sh          read only
#   sh deploy/matrix/trial/try.sh send     lets you switch sending on in Settings > Channels;
#                                          what you then send really goes
set -eu
cd "$(dirname "$0")/../../.."
home="${MATRIX_TRIAL_HOME:-$HOME/.yapiba-matrix-trial}"
url="${MATRIX_TRIAL_URL:-http://localhost:8008}"
mkdir -p "$home/data"
chmod 700 "$home"
[ -s "$home/token" ] || MATRIX_TRIAL_URL="$url" node deploy/matrix/trial/token.mjs "$home/token"

send=
[ "${1:-}" = send ] && send=1
echo 'Open http://localhost:5193/messages. The first read starts within 3 minutes of that; reload then.'
# Only these settings: no sign-in provider, database or Beeper from your shell or a .env file.
YAP_DATA_DIR="$home/data" YAP_MATRIX_URL="$url" YAP_MATRIX_TOKEN_FILE="$home/token" \
	YAP_ALLOW_SEND="$send" DATABASE_URL= OIDC_ISSUER= BETTER_AUTH_SECRET= BETTER_AUTH_URL= \
	BEEPER_TOKEN= BEEPER_TOKEN_FILE= BEEPER_SEND_TOKEN= BEEPER_SEND_TOKEN_FILE= YAP_SAMPLE= YAP_ORIGIN= \
	exec npm run dev -- --port 5193 --strictPort
