# syntax=docker/dockerfile:1
# Beeper Server (headless), run next to the app. See docs/MESSAGES.md.
# Not `-slim`: Beeper Server needs the full image.
# Builds for linux/amd64 and linux/arm64: Beeper publishes Beeper Server for both (checked
# 2026-12-18). Neither it nor the CLI's program is in the image: both are downloaded at first
# start, under Beeper's terms.
FROM node:22-bookworm
# The CLI is the MIT-licensed `beeper-cli` package. Pin it: 0.6.2 is the version tried.
ARG BEEPER_CLI_VERSION=0.6.2
RUN apt-get update \
	&& apt-get install -y --no-install-recommends ca-certificates curl \
	&& rm -rf /var/lib/apt/lists/* \
	&& npm install -g --no-audit --no-fund "beeper-cli@${BEEPER_CLI_VERSION}"
COPY entrypoint.sh /usr/local/bin/beeper-entrypoint
RUN chmod 755 /usr/local/bin/beeper-entrypoint
# UID 1000 is `node`, which has a passwd entry (a bare UID fails with `uv_os_get_passwd ENOENT`).
# Mount the volume on /home/node: it holds the account sessions and keys. Never bake any in.
USER node
ENV HOME=/home/node TMPDIR=/home/node/.cache/tmp BEEPER_PORT=23374
WORKDIR /home/node
ENTRYPOINT ["beeper-entrypoint"]
