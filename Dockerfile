# syntax=docker/dockerfile:1
# Builds for linux/amd64 and linux/arm64. The app's own build is plain JavaScript, so it runs once
# on the machine doing the building, whatever it is building for.
FROM --platform=$BUILDPLATFORM node:22-bookworm-slim AS build
WORKDIR /app
# npm runs `prepare` on install; .npmrc makes it refuse a Node that is too old.
COPY package.json package-lock.json .npmrc ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build

# Installed for the platform being built: some packages bring a program of their own.
FROM node:22-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
RUN npm ci --omit=dev --no-audit --no-fund

FROM node:22-bookworm-slim
WORKDIR /app
# SHUTDOWN_TIMEOUT: how long a stop waits for open connections (seconds), see hooks.server.ts.
# The body limit is a little above the largest file the app will send (`src/lib/files.ts`).
ENV NODE_ENV=production PORT=3000 BODY_SIZE_LIMIT=26M SHUTDOWN_TIMEOUT=10 NPM_CONFIG_UPDATE_NOTIFIER=false
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/build ./build
# The app sets up and updates the database from these when it first connects.
COPY drizzle ./drizzle
COPY package.json ./
# The licences of what is in the image have to travel with it.
COPY LICENSE THIRD_PARTY_NOTICES.md ./
# `npm run auth:reset`, for a forgotten password. It runs from source, so it needs the server code.
COPY src/lib ./src/lib
COPY scripts/auth-reset.ts ./scripts/
# Build metadata so the container and Settings screen identify the exact deployed build.
ARG APP_VERSION=""
ARG APP_COMMIT=""
ARG APP_BUILT_AT=""
ENV APP_VERSION="${APP_VERSION}" APP_COMMIT="${APP_COMMIT}" APP_BUILT_AT="${APP_BUILT_AT}"
LABEL org.opencontainers.image.title="Yapiba" \
	org.opencontainers.image.version="${APP_VERSION}" \
	org.opencontainers.image.revision="${APP_COMMIT}" \
	org.opencontainers.image.created="${APP_BUILT_AT}"
# Only used when YAP_DATA_DIR=/data keeps the database in the app instead of in Postgres.
RUN mkdir /data && chown node:node /data
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --start-interval=2s --retries=3 \
	CMD ["node", "-e", "fetch('http://127.0.0.1:'+process.env.PORT+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "build"]
