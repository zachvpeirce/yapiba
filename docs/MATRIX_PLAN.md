# Plan: Matrix without Beeper, and an Android app

Drafted 2026-12-17, **before any of it was built**, from the bridges' documentation and source,
and from this repository. Kept as the record of the plan. For what works now, see
[MATRIX.md](MATRIX.md).

## Goal

Someone can run Yapiba with only open-source parts: their own Matrix server and the
[mautrix bridges](https://mau.fi/blog/2026-11-mautrix-release/). Beeper stays as the simpler
choice for people who want it.

## Decided, 2026-12-17

- **The server does everything that is always on.** The Android app is for signing in to
  channels and for using Yapiba. It never orchestrates and holds no bridge secret.
- Installing bridges is not the app's job. It connects to a Matrix server. Self-hosters are
  pointed to [matrix-docker-ansible-deploy](https://github.com/spantaleev/matrix-docker-ansible-deploy)
  (Docker and Ansible, no Kubernetes).

## Shape

```text
Android app or browser  →  Yapiba  →  Matrix server + bridges  →  networks
(screens, sign-in)         (only thing        (always on)
                            the app talks to)
```

Each network is optional: one bridge is enough to start.

## Why not the other choices

- **Beeper's bridge manager** works only with
  [Beeper's servers](https://github.com/beeper/bridge-manager).
- **Jasette** (AGPL) has no public API, and no Google Voice or Line was listed.
- **Mosaik** runs on a phone, and its
  [PolyForm Shield license](https://polyformproject.org/licenses/shield/1.0.0) forbids competing
  products.
- **Our own network connectors** would rebuild the bridges and need fixing with every change.

## What is known

| Subject        | What it means                                                                                                                                                    |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| History        | A standard server [cannot insert older messages](https://docs.mau.fi/bridges/general/backfill.html). New chats load recent ones: 50 by default, adjustable.      |
| Bridges        | WhatsApp, Instagram, Messenger, Telegram, Google Voice, LinkedIn, Signal, Google Messages; [Line](https://github.com/beeper/line) separately (MIT). Mostly AGPL. |
| Homeserver     | Synapse, or [Continuwuity](https://docs.mau.fi/bridges/general/registering-appservices.html). Dendrite is not supported.                                         |
| Logins         | WhatsApp: QR or code. Google Voice, LinkedIn, Meta: cookies. Meta also offers a password login.                                                                  |
| Driving logins | Bridges have an [HTTP interface](https://github.com/mautrix/go/blob/main/bridgev2/matrix/provisioning.go) for another server, with a shared secret.              |
| iMessage       | Needs a Mac, with or without Beeper. Not part of this plan.                                                                                                      |

## Design

**One backend interface, two implementations.** `server/beeper/` stays; `server/matrix/` is
added beside it.

| Today                       | On Matrix                                                               |
| --------------------------- | ----------------------------------------------------------------------- |
| `api.ts` (reads)            | Matrix client API: rooms, members, messages, media                      |
| `live.ts` (WebSocket)       | `/sync`                                                                 |
| `send.ts` (only sender)     | The same role: the only Matrix code that can send                       |
| `health.ts`                 | Each bridge's `whoami`                                                  |
| `setup.ts`, sign-in screens | Not needed. A server address, a token and each bridge's address instead |
| `standin.ts`                | A pretend Matrix server, so tests need nothing real                     |

- Yapiba signs in as the user's own Matrix account. Turn on
  [double puppeting](https://docs.mau.fi/bridges/general/double-puppeting.html), so messages sent
  from a phone show as the user's.
- The bridge login interface stays on the server. Yapiba passes each step between the app
  and the bridge, for the owner only.
- `outbox.ts` and every guard in it stay as they are. So do people, tasks and linking.

**Safety rules that change or need care**

- Beeper gives separate read and send tokens. **One Matrix token can do both**, so "only
  `send.ts` can send" rests on the code alone, with a test for it.
- Reading must not send read receipts.
- Cookies and passwords pass straight through to the bridge. Never stored or logged by
  Yapiba.
- The homeserver is private, with federation off. Message text is untrusted, as now.

## The Android app

Small: a native shell that shows the existing Yapiba screens, plus a native sign-in screen.

1. The user taps "Connect LinkedIn".
2. Yapiba asks the bridge what it needs.
3. The app opens the real site in its own window and collects only the fields the bridge names.
4. Yapiba passes them to the bridge.

Someone without the app uses the website, and
[mautrix-manager](https://github.com/mautrix/manager) for cookie logins.

Notifications in the app are a separate problem: see [NOTIFICATIONS.md](NOTIFICATIONS.md) and
[ANDROID.md](ANDROID.md).

## Phases

| Phase | Work                                                                      | Done when                                         |
| ----- | ------------------------------------------------------------------------- | ------------------------------------------------- |
| 0     | Trial: a throwaway Synapse and the WhatsApp bridge                        | The questions below are answered                  |
| 1     | Backend interface; reading from Matrix, tested against the pretend server | A real WhatsApp chat shows in Yapiba              |
| 2     | Sending, live updates, health                                             | A reply and a scheduled message arrive, sent once |
| 3     | The other bridges, one at a time, signed in with mautrix-manager          | Each wanted network reads and sends               |
| 4     | Android app, with LinkedIn as the first sign-in                           | A channel is connected without copying anything   |
| 5     | Setup guide for self-hosters                                              | A fresh install works by following the guide      |

**Phase 0 questions.** The user signs in; an agent never sees the session.

1. How far back does history go, and can the limit be raised?
2. Are phone numbers available for matching people?
3. Do messages sent from the phone show as the user's?
4. Do chat and message ids survive a restart?
5. Do replies, reactions, attachments and unread counts work?
6. Can it run beside Beeper's own WhatsApp link?

A bad answer to 1, 2 or 3 stops the plan here for a fresh decision.

### Answers, 2026-12-18

These were good enough to go on. From `deploy/matrix/trial/`, linked to a real WhatsApp account.

1. **History:** shorter than on the phone. The trial's request for more was never sent: the bridge
   needs `days_limit`, `size_mb_limit` and `storage_quota_mb` all set. The config has all three
   now, **not tried**. History is copied when linking and cannot be added later. Per chat and chats
   per login are our settings.
2. **Phone numbers:** most people have one. Nearly all ids are hidden ones (`whatsapp_lid-…`), so
   the number comes only from the profile, and a standard server gets it only with
   `matrix.ghost_extra_profile_info: true`. After turning it on, send `sync contacts`.
3. **Own messages from the phone:** show as the user's (none as the user's own ghost).
4. **Ids:** chats and messages kept theirs across a restart.
5. **Replies, reactions, attachments:** they work, sending included. **Unread does not:** the
   server's count did not match the phone's. M3 must not rely on it.
6. **Beside Beeper:** yes, both linked.

For M3: some messages are `m.notice`, sent as the other person. Many stand for real messages (view
once, a kind the bridge cannot show, albums, calls), so only the bridge bot's and
disappearing-timer lines are left out.

## Risks

- **History** is shorter than with Beeper.
- **Account checks.** Networks may challenge or limit unofficial clients. A session made on a
  phone and used from the server may be challenged; LinkedIn also expects a matching browser
  identity.
- **Google Voice** sign-in inside an app window may be refused. Not known.
- **Upkeep:** a homeserver and several bridges to update, and two backends to maintain.

## To settle

- **Moving existing data.** Chat ids change between backends, so stored history needs matching
  up or starting over.
- Whether OIDC sign-in works inside the Android app.
- Where the Android code lives, and how the app is distributed.
