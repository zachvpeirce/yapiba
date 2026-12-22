# Yapiba on your own Matrix server

No Beeper: a private Synapse, the [mautrix WhatsApp bridge](https://docs.mau.fi/bridges/go/whatsapp/)
and Yapiba, on one computer. You need Docker.

```sh
sh deploy/matrix/setup.sh
```

It asks you to pick a password for your Matrix account. Then open <http://localhost:3000>, sign
in to Yapiba (the first visit asks for a setup code: `docker compose logs yapiba`, run in this
folder), and link WhatsApp in **Settings → Channels**: under **Matrix**, press **Sign in to networks**. Scan the QR code, or
use the pairing code. Messages arrive over the next few minutes; older history takes longer.

Run `docker compose` commands from this folder.

## Sending

Off until you turn it on, in two places: put `YAP_ALLOW_SEND=1` in a `.env` file at the top of
the repository and run `docker compose up -d`, then switch on **Allow sending messages** in
Settings → Channels.

## What to know

- **Your phone stays the main device.** WhatsApp signs out linked devices if the phone is not
  used for about two weeks.
- **One Matrix token can read and send.** Yapiba keeps it in a volume only it can read, and only
  its sending code writes with it. Do not sign in to this server from anything you do not trust.
- **Messages are not encrypted on this server.** Encrypt the disk, and back up the volumes.
- The server is private: no federation and no sign-up. Synapse and the bridge have no open port.
  To use Yapiba from elsewhere, put an https reverse proxy in front of Yapiba only, and set
  `BETTER_AUTH_URL` (see `compose.yaml` at the top of the repository).
- **The server name is permanent.** It is `matrix.localhost`; to choose another, set
  `MATRIX_SERVER_NAME` in `.env` in this folder before the first `setup.sh`.
- Synapse keeps its data in SQLite here, which is fine for one person. For several bridges or a
  very long history, use a full installation (below).
- Coming from the quickstart, your Yapiba data stays: both use the same volume.

## Other networks, or a server you already have

[matrix-docker-ansible-deploy](https://github.com/spantaleev/matrix-docker-ansible-deploy)
installs Synapse and many bridges. Point Yapiba at it with these settings:

| Setting                               | Value                                                 |
| ------------------------------------- | ----------------------------------------------------- |
| `YAP_MATRIX_URL`                      | Your server's address                                 |
| `YAP_MATRIX_TOKEN_FILE`               | A file holding your account's access token            |
| `YAP_MATRIX_BRIDGES`                  | `whatsapp=http://host:29318,signal=http://host:29328` |
| `YAP_MATRIX_PROVISIONING_SECRET_FILE` | A file holding the bridges' provisioning secret       |

All four can be typed in Settings → Channels instead. The last two are only for signing bridges in
from Yapiba, and need every bridge to share one
secret. Without them, sign bridges in with
[mautrix-manager](https://github.com/mautrix/manager).

In each bridge's config:

- [Double puppeting](https://docs.mau.fi/bridges/general/double-puppeting.html) on, or what you
  send from your phone will not show as yours.
- `matrix.ghost_extra_profile_info: true`, for phone numbers, which link chats to people.
- `matrix.message_status_events: true`, so a message that failed says so.
- `encryption.allow: false`. Yapiba cannot read encrypted rooms.

WhatsApp is the only bridge tried with Yapiba so far.
