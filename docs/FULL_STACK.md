# The full stack with Docker Compose

Yapiba with its own Matrix server, a WhatsApp bridge and Postgres, on one computer. Beeper is not
needed. Single sign-on and https are optional. For Kubernetes, see [KUBERNETES.md](KUBERNETES.md).

**Matrix support is experimental.** Tried with made-up data, including this stack, not yet with
the app on real chats. **Yapiba is not affiliated with or endorsed by any network, Matrix or the
bridge authors.** You connect your own account under the network's terms. A network may challenge
or limit an unofficial client.

You need Docker with Compose, and a computer that stays on. Run one copy only: two could send a
message twice.

## Set it up

Put your settings in `deploy/matrix/.env`. The first line adds Postgres to the Matrix files.

```bash
cd deploy/matrix
cat > .env <<EOF
COMPOSE_FILE=compose.yaml:../../docs/compose/full-stack.yaml
POSTGRES_PASSWORD=$(openssl rand -hex 24)
EOF
chmod 600 .env
sh setup.sh
```

`setup.sh` configures Synapse and the bridge, then asks you to pick a password for your Matrix
account. Keep it. The first run builds the app, which takes a few minutes.

Run every later `docker compose` command from `deploy/matrix`, so that `.env` is read.

Open http://localhost:3000. The page asks for a setup code:

```bash
docker compose logs yapiba
```

## Link WhatsApp

In **Settings → Channels**, under **Matrix**, press **Sign in to networks**, then follow the screen.
You need your phone. Set the bridge's history limits first if you want older messages: see
[deploy/matrix/README.md](../deploy/matrix/README.md). Chats can take a few minutes to appear.

## Sending

Sending is off until you turn it on in two places. Add `YAP_ALLOW_SEND=1` to `.env` and run
`docker compose up -d`. Then switch on **Allow sending messages** in **Settings → Channels**.

## https and your own address

To use it from a phone or another computer you need https. Point a name at the computer, open
ports 80 and 443, and add:

```bash
COMPOSE_PROFILES=https
YAP_DOMAIN=yapiba.example.com
BETTER_AUTH_URL=https://yapiba.example.com
ADDRESS_HEADER=X-Forwarded-For
XFF_DEPTH=1
```

Then `docker compose up -d`. Caddy gets the certificate and renews it. If you already run a
reverse proxy (Traefik, nginx), leave the profile out, keep the last three lines, and send the
proxy to port 3000 on this computer. See [DEPLOYMENT.md](DEPLOYMENT.md#from-another-device).

Synapse and the bridge are never published. Do not add ports for them.

## Single sign-on

With Authentik, or any OpenID Connect provider, create a confidential client with the redirect
address `<BETTER_AUTH_URL>/api/auth/callback/oidc`, then add:

```bash
OIDC_ISSUER=https://auth.example.com/application/o/yapiba/
OIDC_CLIENT_ID=...
OIDC_CLIENT_SECRET=...
OWNER_EMAIL=you@example.com
```

The password sign-in is then off. See [DEPLOYMENT.md](DEPLOYMENT.md#signing-in).

## Backups

The data is in Docker volumes: `db`, `data` (the app's own secret), `synapse`, `whatsapp` (your
WhatsApp session) and `matrix-secrets`. All of them matter. A database dump, with the app's secret:

```bash
docker compose exec -T db pg_dump --clean --if-exists -U yapiba yapiba > ../../../yapiba.sql
docker compose cp yapiba:/data ../../../yapiba-data
```

For the Matrix volumes, stop the stack (`docker compose stop`) and copy them with your usual
Docker volume backup. Keep every copy private: it holds your messages.

## Upgrading

```bash
git pull
docker compose up -d --build
```
