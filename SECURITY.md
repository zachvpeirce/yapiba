# Security

## Reporting a problem

Please report it privately, not in a public issue. Use **Security → Report a vulnerability** on
the GitHub repository.

Say what you did, what happened and which version you ran (Settings shows it). Use made-up data.
Do not send real messages, contacts or tokens.

Yapiba is a volunteer project. There is no promised response time and no bounty. Fixes go into
the latest release only.

## What Yapiba protects

- One owner signs in, with a password or through an OpenID Connect provider. A sign-in lasts until
  you sign out. **Settings → Security** signs out everywhere.
- AI agents use `/mcp` with their own tokens, and can do only what their scopes allow.
- Sending is off until you switch it on.
- Tokens and passwords saved in the app (Beeper, Matrix, Google, CardDAV, model endpoints) are
  encrypted with a key made from `YAP_ENCRYPTION_KEY`, or `BETTER_AUTH_SECRET` without one.

## What it does not protect

- **The database is not encrypted.** Messages, contacts and notes are readable by anyone who can
  read the database, its files or its backups. Use disk encryption.
- Someone with a shell on the server can set a new password and read everything.
- A token sent to Beeper or Matrix over plain `http` is not encrypted on the way. Keep that on one
  computer or a private network.
- A Matrix token can read and send everything on that account.
- What you connect can see what you give it: a hosted model, an agent with `messages:read`,
  Google Contacts.

## Running it safely

- Use `https` for any address other than `localhost`.
- Never put Beeper's API, or your bridges, on the internet.
- Keep `/readyz` off the internet.
- Run one copy only.
- Keep it up to date.

See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).
