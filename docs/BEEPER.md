# Connecting Beeper

Yapiba reads and sends your messages through [Beeper](https://www.beeper.com). You add your
networks (WhatsApp, Signal and so on) in Beeper. Yapiba never signs in to them itself.

**Yapiba is not affiliated with or endorsed by Beeper, Automattic or any network.** Your use of
each is under its own terms. Beeper's documentation describes its API as for personal use, and a
network may suspend an account that sends too much.

**How well this is tried:** most of it only against a pretend Beeper. Try sending with a message
to yourself first. A headless Beeper Server has had less use than Beeper Desktop.

A token or a signed-in Beeper Server opens all your chats. Keep it private, and never put
Beeper's API on the internet.

## Beeper Server in Docker

Comes with the Postgres setup ([DEPLOYMENT.md](DEPLOYMENT.md)):

```bash
docker compose -f compose.postgres.yaml --profile beeper up -d --build
```

At its first start it downloads Beeper Server from Beeper (about 1 GB), under Beeper's terms.
Then, in Yapiba, open **Settings → Channels** (with **Beeper** as the message source):

1. Enter your Beeper email, then the code Beeper emails you.
2. Verify the new device: compare emojis with another Beeper app, or enter your recovery code.

Its account sessions and keys are in the `beeper` volume. Treat it as a secret. If the app's
container is recreated, run the same `up -d` command again.

## A Beeper you already run

For Beeper Desktop or your own Beeper Server. Make an access token in Beeper's settings for its
API. Then in **Settings → Channels**, press **Connect by address and token** on the Beeper card, enter both, press
**Test**, then **Connect**. Tokens can expire; make a new one when Yapiba says it stopped working.

**The address.** On the same computer it is usually `http://127.0.0.1:23373`. From inside a
container, `127.0.0.1` means the container, so use an address of the computer Beeper runs on, and
allow remote access in Beeper. That opens Beeper's API to the whole network it is on, without
encryption, so do it only on a network you trust.

Yapiba only sends a token to this computer or a private network (`10.x`, `172.16–31.x`,
`192.168.x`, `100.64–127.x`, or private IPv6). For anything else, name the host in `BEEPER_URL`,
and use `https`.

## Sending

Sending is **off** until you switch on **Allow sending messages** in Settings → Channels. The
token needs “Allow sensitive actions” in Beeper.

## Tokens from files

Instead of saving a token in the app, set `BEEPER_TOKEN_FILE` for reading. For sending, also set
`BEEPER_SEND_TOKEN_FILE` (a second token, with sensitive actions allowed) and `YAP_ALLOW_SEND=1`.
The Docker setups do not mount these files for you.

## What to expect

- The first read goes back about 12 months. How much each network has is up to Beeper.
- Switch a channel off in Settings to stop reading and sending on it. Its history stays.
- Message text is stored in Yapiba's database. Attachments are fetched when you view them.
- Replies, reactions and read ticks depend on the network.

The technical details are in [MESSAGES.md](MESSAGES.md).
