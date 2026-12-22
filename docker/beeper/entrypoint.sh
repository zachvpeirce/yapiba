#!/bin/sh
# Starts Beeper Server and stays in front of it, so the container is restarted when it stops.
# The CLI starts the server as a detached process, so this script watches it instead.
# Asking for a sign-in is not done here: the user does that once, in Settings -> Channels.
set -eu

# The cache and the temporary folder must be on the same volume, or a rename fails.
mkdir -p "$HOME/.cache" "$TMPDIR"

# A fresh volume has no server yet: `setup` does not fetch it. This needs the network the first
# time (about 1 GB on the volume, cache included). Later starts reuse what is there.
if [ -z "$(ls -A "$HOME/.beeper/apps" 2>/dev/null)" ]; then
	beeper install server --yes
fi

# Starts the server, signed in or not. Unsigned, it answers and says "needs login".
beeper setup --server --yes

up() {
	node -e "fetch('http://127.0.0.1:${BEEPER_PORT}/v1/info',{signal:AbortSignal.timeout(5000)}).then(()=>process.exit(0),()=>process.exit(1))"
}

stop=0
trap 'stop=1' TERM INT

# Give it time to start, then insist: three misses in a row end the container.
# Every wait is one `wait` can be cut short, so a stop is never held up by a sleep.
misses=0
sleep 20 &
wait $! || true
while [ "$stop" -eq 0 ]; do
	if up; then misses=0; else misses=$((misses + 1)); fi
	[ "$misses" -ge 3 ] && { echo "Beeper Server stopped answering." >&2; exit 1; }
	sleep 10 &
	wait $! || true
done
beeper targets stop server || true
