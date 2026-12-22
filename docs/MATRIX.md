# Messages through your own Matrix server

Instead of Beeper, Yapiba can read and send through a Matrix server you run, with
[mautrix bridges](https://docs.mau.fi/bridges/) to your networks.

**Experimental.** Tried against a real Matrix server and WhatsApp bridge with made-up data, not
yet with the app on real chats.

**Yapiba is not affiliated with or endorsed by any network, Matrix or the bridge authors.** You
connect your own accounts under each network's terms. A network may challenge or limit an
unofficial client.

## The easy way

[FULL_STACK.md](FULL_STACK.md) sets up Yapiba, a private Matrix server, the WhatsApp bridge and
Postgres with Docker Compose. [KUBERNETES.md](KUBERNETES.md) does the same on a cluster. For one
computer without Postgres, [deploy/matrix](../deploy/matrix/README.md) does it with one script.
Then link WhatsApp in **Settings → Channels**: under **Matrix**, press **Sign in to networks**.

## With a Matrix server you already have

You need:

- A Matrix server that only you use, private and with federation off.
  [matrix-docker-ansible-deploy](https://github.com/spantaleev/matrix-docker-ansible-deploy) is
  one way to run one with bridges.
- At least one [mautrix bridge](https://docs.mau.fi/bridges/). WhatsApp is the only one tried with
  Yapiba.
- These settings in each bridge:
  - double puppeting, so what you send from your phone shows as yours;
  - `matrix.ghost_extra_profile_info: true`, so phone numbers can match your contacts;
  - `matrix.message_status_events: true`, so Yapiba learns whether a message went;
  - `encryption.allow: false`: Yapiba cannot read encrypted rooms.
- An access token for your own Matrix account. It can read and send everything: keep it secret.

## Connecting

In **Settings → Channels**, under **Message source**, choose **Matrix**. Enter the server's
address and your token, press **Test**, then **Connect**. Both are stored encrypted. The first-run
setup offers the same choice in its Messages step.

Use `https`. Plain `http` is accepted only for this computer or a private network.

The server can be named where Yapiba runs instead:

```bash
YAP_MATRIX_URL=https://matrix.example.com
YAP_MATRIX_TOKEN_FILE=/path/to/token
```

A connection made in Settings goes ahead of these.

With `YAP_ORIGIN` set, a copy of Yapiba at any other address uses neither, so a copied database
cannot reach your server. `YAP_LIVE=1` lets it anyway.

## Sending

**Off** until you switch on **Allow sending messages** in Settings → Channels, however the server
was connected. A server named in the settings above also needs `YAP_ALLOW_SEND=1`. Connecting
another server or account switches it off again.

## Starting a chat

Starting a one-to-one or group chat ([MESSAGES.md](MESSAGES.md), "Starting a chat") goes through
the bridge, so it needs **bridge sign-in** set up (below). Only the pretend server has been tried.

## Switching between Beeper and Matrix

One source is in use at a time. The one you choose stays chosen. Before switching, Yapiba says
what it will change:

- Nothing is deleted. Chats from the other source stay, with their history.
- They stop updating, and you cannot reply, react or open their files until you switch back.
- The new source's chats are separate, so one person may have a chat from each, and recent
  messages can appear twice.
- A scheduled message in an old chat is not sent. It is held for you.

Beeper's token and Matrix's are both kept, so switching back needs no new sign-in.

## Signing bridges in

**Sign in to networks**, under Matrix in Settings → Channels, offers a QR code, a pairing code or
whatever the bridge does. It needs each bridge's address and the bridges' shared
`provisioning.shared_secret`. For a server connected in Settings, press **Set up bridge sign-in**
and enter them; they are stored encrypted, and each bridge has to answer before they are saved.

They can be set where Yapiba runs instead:

```bash
YAP_MATRIX_BRIDGES=whatsapp=http://whatsapp:29318
YAP_MATRIX_PROVISIONING_SECRET_FILE=/path/to/secret
```

Without them, use [mautrix-manager](https://github.com/mautrix/manager). What you type during a
sign-in goes to the bridge and is never stored by Yapiba.

## Limits

- A new bridge sign-in brings only recent history, and more cannot be added later. Set the
  bridge's history limits before signing in.
- Unread counts from the server are not reliable.
- WhatsApp is the only bridge tried so far.
