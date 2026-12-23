<!-- GitHub renders this README on a white or a dark page depending on the reader's theme,
     so the logo follows it: the colour mark on light, the inverted one on dark. -->
<picture>
	<source media="(prefers-color-scheme: dark)" srcset="static/logo-inverted.svg" />
	<img src="static/logo.svg" alt="Yapiba" width="120" />
</picture>

# Yapiba

A self-hosted app for keeping up with people: your messages, contacts, notes, birthdays and tasks
in one place, for one owner.

**Early release.** Expect rough edges and changes. Much of the messaging has been tried only
against a pretend Beeper.

**Yapiba is not affiliated with, or endorsed by, Beeper, Automattic or any messaging network.**
You connect your own accounts, under those services' terms. A network may limit or suspend an
account that a third-party tool uses.

## The name

Every channel you add makes more noise: texts, chats and group threads, all asking at once.

_Yapi_ is for "yappy". _Ba_ (บ้า) is Thai for "crazy". Neither is a compliment, but put two
negatives together and you can get a positive. Yapiba takes the yappy and the crazy and brings calm.

Agents and automations can help, but they aren't there to replace the time you put into people.
They clear away the chaos, so you can spend that time where it matters most.

## What it does

- **Messages** from your Beeper, or (experimental) your own Matrix server: search, "unanswered", replies, reactions and scheduled messages.
  Sending is off until you switch it on.
- **People**: contacts, notes, tiers and birthdays, with optional two-way Google Contacts sync.
- **Tasks**: replies, follow-ups and your own to-dos, as a board or a list. Mark one done in a tap, or
  snooze it until a time you pick or until they reply.
- **Rules**: automations written in YAML, which can use models you choose.
- **Agents**: AI tools connect over MCP, with only the permissions you give them.

Your data is kept in your own database. What you connect (Beeper, Google, a model, an agent)
sees what you give it.

![The task board, with made-up people](docs/screenshots/tasks.png)

![The message list, with made-up people](docs/screenshots/messages.png)

## Run it with Docker

```bash
git clone https://github.com/zachvpeirce/yapiba.git
cd yapiba
docker compose up --build
```

Open http://localhost:3000. The first visit asks you to make your account. It needs a setup code:
once the page is open, find it with `docker compose logs yapiba`.

This keeps everything in one Docker volume and answers only this computer. For Postgres, a reverse
proxy, backups and upgrades, see [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md). Then connect
[Beeper](docs/BEEPER.md).

Run one copy only: two could send a message twice.

## Look around with made-up data

A demo with no sign-in and nothing real:

```bash
docker compose -f compose.demo.yaml up --build
```

Or with Node 22.17 or newer:

```bash
npm install
npm run dev:sample
```

Then open http://localhost:5173. Practice mode turns off Beeper, Google, sending and the timers.

## Settings

The ones most installs need. [.env.example](.env.example) lists them all.

| Setting              | What it is for                                                 |
| -------------------- | -------------------------------------------------------------- |
| `BETTER_AUTH_URL`    | The app's address. `https`, unless it is `localhost`           |
| `ORIGIN`             | The same address again, for the Node server                    |
| `BETTER_AUTH_SECRET` | At least 32 random characters. Signs sessions and seals tokens |
| `DATABASE_URL`       | A Postgres server. Without it, data is kept in `YAP_DATA_DIR`  |
| `OIDC_*`             | Sign in through your own provider instead of a password        |
| `OWNER_EMAIL`        | With a provider: the one account that may sign in              |
| `BEEPER_URL`         | Where Beeper is, if it is not on this computer or your network |
| `ADDRESS_HEADER`     | Behind a reverse proxy: the header with the caller's address   |

In a container, most secrets can come from a file instead: add `_FILE` to the name.

## Guides

- [Running it](docs/DEPLOYMENT.md)
- [Connecting Beeper](docs/BEEPER.md)
- [The full stack](docs/FULL_STACK.md): Docker Compose with Matrix, WhatsApp and Postgres
- [Kubernetes](docs/KUBERNETES.md)
- [Your own Matrix server](docs/MATRIX.md), experimental
- [Contacts](docs/CONTACTS.md)
- [Notifications](docs/NOTIFICATIONS.md)
- [Android app](docs/ANDROID.md)
- [Automations](docs/AUTOMATIONS.md)
- [AI agents (MCP)](docs/MCP.md)
- [Scheduled messages](docs/SCHEDULING.md)

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Report security problems privately:
[SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE). What it is built on is listed in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
