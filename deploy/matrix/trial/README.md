# Phase 0 trial

A throwaway Matrix server with the WhatsApp bridge, to answer the six questions in
[`docs/MATRIX_PLAN.md`](../../../docs/MATRIX_PLAN.md). You run it and you sign in.

## What it pulls

| Image                                     | About (compressed) |
| ----------------------------------------- | ------------------ |
| `ghcr.io/element-hq/synapse:v1.167.1`     | 106 MB             |
| `dock.mau.dev/mautrix/whatsapp:v0.2612.0` | 73 MB              |
| `ghcr.io/element-hq/element-web:v1.12.38` | 72 MB              |

Synapse is the homeserver, the bridge links to WhatsApp, and Element is the chat screen you use
to talk to the bridge. All three listen on this computer only, with federation off.

## What to know first

- The bridge becomes a **linked device** on your WhatsApp. It copies your recent chats (up to 30,
  2,000 messages each) into Docker volumes on this computer. Nothing is sent anywhere else.
- **Opening a chat in Element marks it read** on your WhatsApp. Open only the bridge bot and
  your chat with yourself.

## Steps

1. `sh deploy/matrix/trial/setup.sh`, then run the account command it prints. Pick a password
   you use nowhere else.
2. Open <http://localhost:8009> and sign in as `owner`.
3. Start a chat with `@whatsappbot:trial.localhost`, send `login qr`, and scan the code from
   WhatsApp on your phone (Settings, Linked devices, Link a device).
4. Wait about five minutes for history. The phone may need to stay open.
5. From your phone, send a message to yourself. Then, in Element, in that chat: send a message,
   reply to one, react to one, and attach a picture. Check they arrive on the phone.
6. Send `sync contacts` to the bot, wait a minute, then run `node deploy/matrix/trial/probe.mjs`
7. `docker compose -f deploy/matrix/trial/compose.yaml restart`, wait a minute, run the probe
   again.

## Trying Yapiba against it

`sh deploy/matrix/trial/try.sh` runs Yapiba at <http://localhost:5193> on your real chats,
reading only. It asks for the trial password once. With `try.sh send` you can also switch on **Allow
sending messages** in Settings → Channels and send: try it in your chat with yourself. Its data and token are in `~/.yapiba-matrix-trial`; delete that folder
when done.

## When it is over

In Element send `logout` to the bot (or remove the linked device on your phone), then delete
everything:

```sh
docker compose -f deploy/matrix/trial/compose.yaml down -v
rm -f deploy/matrix/trial/.probe-ids.json
```
