# Running Yapiba

For one person, on a computer that stays on. Scheduled messages and rules run only while the app
is running.

**Run one copy only.** Two copies could send a message twice. Do not scale it, and stop the old
one before starting a new one.

There are no published images yet. Both compose files build the image from your copy of the code.

For Matrix and WhatsApp in place of Beeper, see [FULL_STACK.md](FULL_STACK.md). For a cluster, see
[KUBERNETES.md](KUBERNETES.md).

## Quickstart

One container, with its database inside it (PGlite).

```bash
docker compose up --build -d
```

Open http://localhost:3000. The page asks for a setup code, which is written to the log once the
page has been opened:

```bash
docker compose logs yapiba
```

Make your account with it. The password needs at least 12 characters. **Settings → Setup** then
walks through the rest.

To make the account without the code, set `OWNER_EMAIL` and `OWNER_BOOTSTRAP_PASSWORD` (or
`OWNER_BOOTSTRAP_PASSWORD_FILE`) before the first visit. It is ignored once an account exists,
so remove it afterwards.

To change a setting, put it in a `.env` file beside `compose.yaml`. See
`deploy/quickstart.env.example`. Add only the lines you need: an empty value is not the same as
none.

The data and a generated secret are in the `data` volume. Keep it.

## With Postgres

A Postgres server of your own needs a database user that owns the database: the app adds the
extensions search uses ([SEARCH.md](SEARCH.md)).

```bash
cp deploy/postgres.env.example .env
```

Fill in `POSTGRES_PASSWORD` (`openssl rand -hex 24`) and `BETTER_AUTH_SECRET`
(`openssl rand -hex 32`). Then:

```bash
docker compose -f compose.postgres.yaml up -d --build
docker compose -f compose.postgres.yaml logs yapiba
```

To run Beeper Server beside it, add `--profile beeper`. See [BEEPER.md](BEEPER.md).

The two compose files keep separate data. Moving from one to the other starts empty: use
[the JSON backup](#backups) to carry people and tasks across.

## From another device

Both files answer only the computer they run on. Plain `http` is refused for any other address.
To use your phone, put an `https` reverse proxy in front, and set in `.env`:

```bash
BETTER_AUTH_URL=https://yapiba.example.com
ADDRESS_HEADER=X-Forwarded-For
XFF_DEPTH=1
```

`XFF_DEPTH` is the number of proxies in front. A private network such as a VPN is a good place
for Yapiba. Think twice before putting it on the open internet.

Keep `/readyz` off the internet: it says which parts of the app are working.

These two examples have not been tried.

### Caddy

```text
yapiba.example.com {
	respond /readyz 404
	reverse_proxy 127.0.0.1:3000
}
```

### nginx

```nginx
server {
	listen 443 ssl;
	server_name yapiba.example.com;
	ssl_certificate     /etc/ssl/yapiba.crt;
	ssl_certificate_key /etc/ssl/yapiba.key;

	client_max_body_size 26m; # attachments

	location = /readyz { return 404; }

	location / {
		proxy_pass http://127.0.0.1:3000;
		proxy_http_version 1.1;
		proxy_set_header Host $host;
		proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
		proxy_set_header X-Forwarded-Proto https;
		proxy_read_timeout 1h; # live updates
	}
}
```

## Signing in

**Password** is the default. There is one account and no sign-up.

**Your own provider.** Set `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` and
`OWNER_EMAIL`. The redirect address to register is
`<BETTER_AUTH_URL>/api/auth/callback/oidc`. The password is then off.

- If your provider reports your email as not verified, the sign-in page offers a one-time
  confirmation. Or set `OWNER_SUB` to your account id at the provider.
- `OIDC_PROVIDER_ID` changes the last part of the redirect address. An install made when the
  default was `authentik` sets `OIDC_PROVIDER_ID=authentik`.

### Staying signed in

A sign-in lasts until you sign out (400 days without use ends it). **Settings → Security → Sign out
everywhere** ends every sign-in. Agents keep their tokens: remove those under **Settings → Agents**.

If a device is lost, also end its session at your sign-in provider. With the password sign-in, set
a new password if the device may have saved it.

### A forgotten password

A reset asks for a new password and signs everyone out. It does not apply with your own
provider. With Docker:

```bash
docker compose stop yapiba
docker compose run --rm --entrypoint npm yapiba run auth:reset
docker compose up -d
```

For the Postgres setup, add `-f compose.postgres.yaml` to all three (and `--profile beeper` to the
last, if you use it).

Without Docker, run `npm run auth:reset` in your copy of the code, with the app's own
`DATABASE_URL` or `YAP_DATA_DIR`. Without Postgres, stop the app first.

## Without Docker

Needs Node 22.17 or newer.

```bash
npm ci
npm run build
node --env-file=.env build
```

A `.env` for one computer:

```bash
BETTER_AUTH_URL=http://localhost:3000
ORIGIN=http://localhost:3000
BETTER_AUTH_SECRET=paste-the-output-of-openssl-rand-base64-32
YAP_DATA_DIR=/var/lib/yapiba
HOST=127.0.0.1
BODY_SIZE_LIMIT=26M
```

Start it from the folder that holds `drizzle/`. The data folder must exist and be yours.

## Backups

**In the app:** Settings, General, **Download backup**. It holds people and their linked chats,
tasks, tiers, rules, local agents and general settings. It does **not** hold messages, passwords,
tokens or keys. Restoring adds what is missing and leaves what is there. Restored rules are off.

**The whole database**, with messages. It is not encrypted, so keep it somewhere private, and
outside your copy of the code. Keep your `.env` too: without the same secret, saved tokens cannot
be read.

Quickstart (the folder also holds the generated secret). Use a folder name that does not exist
yet:

```bash
docker compose stop
docker compose cp yapiba:/data ../yapiba-data
docker compose start
```

Postgres:

```bash
docker compose -f compose.postgres.yaml exec -T db pg_dump -U yapiba yapiba > ../yapiba.sql
```

## Restoring the whole database

**This replaces what is there now.** Check that your backup exists first.

Quickstart:

```bash
docker compose down
docker volume rm yapiba_data
docker compose create
docker compose cp ../yapiba-data/. yapiba:/data
docker compose run --rm --no-deps --user root --entrypoint chown yapiba -R node:node /data
docker compose start
```

Postgres, with the same `.env` as before. With the Beeper profile, add `--profile beeper` to
`down` and to the last command:

```bash
docker compose -f compose.postgres.yaml down
docker volume rm yapiba-postgres_db
docker compose -f compose.postgres.yaml up -d --wait db
docker compose -f compose.postgres.yaml exec -T db psql -v ON_ERROR_STOP=1 -U yapiba yapiba < ../yapiba.sql
docker compose -f compose.postgres.yaml up -d
```

## Upgrading

Back up first. The app updates its database when it starts, and there is no way back without the
backup.

Upgrade to a release: `main` also holds changes not released yet.

```bash
git fetch --tags
git checkout v0.2.0                                      # the release you want
docker compose up -d --build                             # quickstart
docker compose -f compose.postgres.yaml up -d --build    # Postgres
```

With the Beeper profile, add `--profile beeper`.

## Health

`/healthz` says the app can reach its data; the container uses it. `/readyz` also reports
Beeper, for your own monitoring.
