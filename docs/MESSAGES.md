# Messages through Beeper

How Yapiba reads and sends messages: the technical notes. To set it up, see
[BEEPER.md](BEEPER.md). The headless Beeper Server has been tried less than Beeper Desktop.

## What Beeper's documentation says

Read 2026-12-07.

- There is an official headless **Beeper Server**, set up with the official
  [`beeper` CLI](https://github.com/beeper/cli). The CLI is not only a community project.
- The [Desktop API](https://developers.beeper.com/desktop-api) listens on
  `localhost:23373`. Turning on Remote Access opens it to the whole network (`0.0.0.0`), and
  no TLS is described.
- Tokens: made in Settings, Integrations, "Approved connections". Seen in the app (the docs
  do not say): each has an expiry (30 days offered by default) and an "Allow sensitive
  actions" switch for sending and changing the account. **Leave it off** for a read-only
  token. Whether the plain API refuses writes with it off has not been tried.
- A server token that expires would stop ingest, so check the longest expiry offered, and
  have the app say when the token stops working.
- History "might be limited": a newly added account may only have recent messages. No
  per-network figures are published.
- iMessage works on macOS only.
- Live updates (WebSocket) are marked experimental.
- Personal use only; networks might suspend accounts that send too much.

Not documented, so only a trial can answer: how long ids stay the same, whether accounts
linked on a desktop carry over to a server, which bridges run on a server, and whether reading
can send read receipts.

## Trying it against your own Beeper

`node scripts/beeper-trial.mjs` makes only `GET` requests to `127.0.0.1` and prints counts, dates and
field names only: no names, numbers, message text or ids. Run it yourself, as it asks for a
token; agents never read one. `node scripts/beeper-trial.mjs matching` checks how ids and contact
lists can be matched to people.

- Chat participants never carry a phone number.
- **Google Voice ids hold the phone number.** This is the only network where an id is read as one.
- WhatsApp ids are not the phone number; where the name is a number, use the name.
- Beeper's own copy can keep growing with older chats. Ingest expects old chats and messages to
  appear later.

## Reading

The first backfill is about the last 12 months. For older chats only the date of last contact is
kept, taken from the newest message. Nothing stored is ever removed for being old.

**Tables** (all with an owner):

| Table              | Holds                                                                                                    |
| ------------------ | -------------------------------------------------------------------------------------------------------- |
| `channel_identity` | channel, handle as shown, normalised handle, contact (may be empty), confirmed                           |
| `conversation`     | Beeper account and chat id, channel, direct or group, title, last activity, unread                       |
| `participant`      | conversation and identity                                                                                |
| `message`          | conversation, Beeper message id, sender, time (UTC), text, reaction, edited, deleted, attachment details |
| `ingest_state`     | per conversation: newest and oldest place reached, last success, last error                              |

- A contact's channels stay in the contact record (see Google Contacts below).
- These tables are written by the server only. The browser reads them; autosave never
  touches them.
- Media: only addresses and details are stored (see "Attachments").

**Ingest, safe to rerun:**

- Unique on owner, account, chat and message id; a repeat updates instead of adding.
- Asks for what is newer than the last place reached. Start with checking every few minutes;
  add live updates later, keeping the check to fill gaps.
- Backfill is a separate, slow, resumable pass. Older messages never change a
  conversation's state.
- A message the sender deletes shows a "deleted" marker, and **its text stays in the
  database** so the user can still read it (a tap to reveal). Ingest never overwrites stored
  text with the empty version. A message deleted before ingest first saw it may have no text
  to keep.
- Only reads: never marks read or sends. Never logs message text. (Marking read is a separate
  write: [Sync read status](#sync-read-status).)
- Message text is untrusted: shown as text, never followed.
- If the trial shows ids change after a reinstall, settle this before storing anything.

**Loading in parts:**

- Messages list: 50 conversations at a time, with filters and search done on the server.
- Search takes each word on its own, in any order ("theo & nad" finds "Nadia, Theo & Theo"):
  each word must be in the chat's title and names or in a message, with all the
  message words in one message ("michael dinner"). A word matches from the
  start of a word; numbers, addresses and unspaced scripts match anywhere (`search.ts`).
- Search results are ordered by how close the match is, then newest: one-to-one chats by name,
  groups by title, groups by who is in them, then chats that only say the words. Whole words come
  before beginnings. Chats with some words in their names and the rest in a message come above
  chats that only say them. A chat found by name alone shows its newest message. ⌘K also puts
  names first.
- A word of four letters or more that begins no name may be one letter out ("micheal"): wrong,
  missing, extra or swapped. Names only, never message text or addresses.
- A conversation: newest 50 messages, older ones on scrolling up.
- People and tasks can keep loading whole for now.
- Checked with made-up volume: thousands of conversations, one with far more than 500
  messages, on desktop and phone sizes.
- Archiving a contact leaves their chats in the Messages list, marked "Archived", so nothing
  goes missing. Restore them to reply. Agents, automations and notifications leave these chats
  out.

**Matching handles to contacts:**

- Phone numbers compared in E.164 form; other handles lowercased without `@`.
- Google Voice: take the number from the participant id. This is the only network where an
  id is read that way.
- An exact phone number matching exactly one contact links by itself.
- A name-only match, or a number on two contacts, waits for the user to confirm.
- Unknown senders do not become contacts. The conversation shows under the network's name
  for them until linked.
- A confirmed or removed link is never redone by ingest.

**Google Contacts** is the system of record when connected, synced both ways
(`GOOGLE_SYNC.md`). Chat IDs are Google custom fields, and linking a handle also reaches the
contact's channels.

### What is built

- Tables: migration `0002`. Code: `server/beeper/` (`api`, `ingest`, `link`, `connection`,
  `standin`), `server/messages.ts`, `handles.ts`, `/api/messages`.
- Ingest runs every 3 minutes while a token is set (never with practice data), for every
  account Beeper has (`src/lib/channels.ts`). Beeper's own chats are left alone.
- A number comes from the id on Google Voice only, from a name that is a number on Google
  Voice and WhatsApp, and on WhatsApp from its contact list. Elsewhere a
  username must be written on the contact, or you confirm a name match. Telegram's contact
  list is not read yet.
- The WhatsApp list is read at the start of each run, 200 at a time
  (`/v1/accounts/{id}/contacts/list`, from Beeper's API reference, read 2026-12-08). Senders
  already stored get their number then. **Tried only against the pretend Beeper:** whether the
  real list goes past the 50 seen seen in a trial, and uses the same ids as the chats, is checked
  by `node scripts/beeper-trial.mjs matching`.
- Older messages come 300 pages a run. "No older ones" is asked again a day later.
- Edits and deletions are noticed in chats that changed or were active in the last 7 days,
  in the pages read for them. Older ones are missed until live updates are added.
- A message Beeper removes altogether, instead of marking deleted, stays as it was.
- Contacts are matched during a run (every 100 chats read, and before older history) and
  again when it ends, even if Beeper stopped or is closed. The log gives counts only.
- A "Beeper did not answer" warning clears as soon as Beeper answers, not when the run ends.
- Screens read the database only. Beeper is asked by the timer, never by opening a screen.
- Read on screen here is remembered here; Beeper is never told.
- An unlinked sender has their own screen, with "Is this ...?" for suggested contacts and
  "New contact", and "Link to a contact" to search for any contact you have.
- A profile has one row for each way to reach them, including senders a network gives no
  username for (usual on Facebook; their link is kept here only, not in Google). "Remove" takes
  the handle off the contact, and it is not linked by itself again. The phone number stays on the
  contact until its own row is removed.
- "+ Channel" on a profile searches your one-to-one chats and links the one you choose.
- "Edit profile" changes a number or username. Chats that matched only the old value are
  unlinked, and ones matching the new value link, when you save.
- Saying yes adds the number to the contact's phones, so Google Contacts gets it.
- With real messages the Send button is off unless sending is set up (below).
- Tried with 3,001 made-up chats; queries timed with 200,000 messages (list about 20 ms,
  search about 0.3 s).

Not built: loading older history for one person, conversation state and
reply tasks. The chat list names at most 20 members of a group, so anyone
past that appears only once they write.

## Token and Beeper server handling

- Only the Yapiba server reads the token, from a secret file (`BEEPER_TOKEN_FILE`) or
  encrypted in the database when connected in Settings. Never in the repository, logs, chat or
  the browser.
- Agents get neither the token nor Beeper's MCP endpoint.
- The Beeper API is reachable only by Yapiba: never the internet or the local network at large.
- Beeper's data folder holds the account sessions. Treat it as a secret; one running copy only.
- A Beeper token belongs to one Beeper instance, and a headless Beeper Server cannot approve
  OAuth.

## Unanswered

The list, the Unanswered filter and the mark above the reply box all use the
same rule (`waiting` and `shape` in `server/messages.ts`; they must agree).

- A one-to-one chat waits when they spoke last. Reactions do not count. A closing "thanks" or
  "ok" does count ("How soon", below).
- It stops waiting once you write to the same contact on **another** one-to-one chat, or talk
  on a call there. Something of theirs newer than that waits again.
- A call that connected does not wait, whoever placed it. It is recognised only by its line
  giving a length ("Voice call • 54 secs", "Voice call • 1 min and 14 secs", `CALL_TAKEN` in
  `rules.ts`), as the message type is not stored. Everything else, missed calls included, waits.
- "Needs reply" set by hand holds through all of the above. "No reply needed" and "Never needs
  a reply" work as before.
- The chat does not offer "Never for them" for tiers marked close. The profile can still set
  it for anyone, and a chat already set that way still offers "Expect replies".
- A group waits too, when someone else spoke last. "No reply
  needed" lasts until anything newer arrives; "Needs reply" and "Never for group" work.
  The how-soon rules do not cover groups, writing to a member one to one does not
  answer a group, and a member's "Never needs a reply" does not silence it. Nothing said in a
  group changes a one-to-one chat.

Those wordings have been seen on a real account. A bare "Call" from them, or another wording
for an answered one, still shows the mark.

"Never for this sender" is offered on every chat with no contact, waiting or not, even one marked
"No reply needed".

## Live updates

**Tried only against the pretend Beeper.**

- Uses Beeper's [WebSocket](https://developers.beeper.com/desktop-api/websocket-experimental)
  (`ws://127.0.0.1:23373/v1/ws`) with the reading token, subscribed to every chat. Beeper calls
  it experimental, and describes no replay of what was missed.
- An event only says which chat changed. The server then reads that chat the usual way
  (`GET /v1/chats/{chatID}` and its messages). Nothing in the event is stored or logged.
- Events are gathered for 0.4 s. More than 25 chats at once means a full run instead. A long
  full run reads reported chats along the way.
- The 3-minute run stays, to fill gaps. Reconnecting also starts one. The wait before trying
  again doubles, up to a minute.
- A failed try says why in the log, once for each reason, and Settings → Channels shows whether
  changes are being heard. If the database is not there when the app starts, listening is tried
  again; the timed read starts either way.
- Open screens are told over server-sent events (`/api/messages/live`), which carries no
  data. Only a visible tab listens. The 60-second look stays too.
- Still left to the full run: older history, the WhatsApp contact list, a newly added account,
  and edits further back than the newest page.

Not known until tried for real: whether the read-only token is accepted (the server log says
"Beeper will say when something changes" if so), how fast events come, how many Beeper sends,
and whether each network sends them.

## The reply box

Send and Schedule empty the box at once, so the next message can be typed while this one is on its
way. Until Yapiba answers, it shows in the chat as "sending…" (`pending.svelte.ts`). If it fails,
the words and file go back into an empty box. If something newer is there, the failed one stays in
the chat with "Try again", which uses the same id and so cannot send twice. A second message
cannot be sent until the first is answered: the box keeps it.

## Attachments

**Tried only against the pretend Beeper.**

**Receiving.** Files are fetched when you view them and never kept here. If
Beeper loses one, it is gone here too.

- The screen asks Yapiba (`/api/messages/file`), which asks Beeper
  (`GET /v1/assets/serve`) with the reading token. The address comes from the stored message,
  never from the browser, and is never shown to it.
- A stored address that no longer works is asked for again once (Beeper says some are
  temporary).
- A received file is untrusted. Only pictures, video and sound open in the page; SVG, PDF and
  everything else is a download.
- Pictures load as you scroll to them and open larger on a tap. Video and sound load when
  played.
- Messages stored before this have fewer details until their chat is read again.

**Sending.** One file with each message, up to 25 MB, with or without words. Choose it with the
paperclip, or paste it.

- Pressing Send or Schedule gives the file to Yapiba, which writes it down (table
  `outbox_file`), uploads it (`POST /v1/assets/upload`) and sends the message with it.
- A failed upload means it certainly did not go. The words are never sent without their file.
- Scheduled messages may carry a file. The copy waits in the database.
- Copies are thrown away a day after the message is sent, cancelled or cleared.
- `node build` outside the container needs `BODY_SIZE_LIMIT=26M`.

**Voice messages.** Where a chat takes them, an empty reply box has a microphone button. Tap
it, speak, tap **Done**, play it back, then Send or Schedule. A recording goes on its own,
without words, up to 5 minutes or the chat's own shorter limit. Agents and rules cannot send one.

- There is nothing to set up. Each chat says what it accepts: Beeper in the chat's
  `capabilities`, a Matrix bridge in the room's `com.beeper.room_features`. It is read with the
  chat and kept (`conversation.voice_seconds`). A chat that says nothing shows no button.
- The browser records Opus, which is repacked from WebM into Ogg on your device
  (`src/lib/voice.ts`), not encoded again. The server reads the length from the audio.
- Beeper is told it is a `voice-note`; a Matrix message is marked as MSC3245 voice. Both are
  told `audio/ogg; codecs=opus`.
- It needs an `https` address (or `localhost`), and a browser that records Opus. A browser that
  cannot shows no button.
- A network saying it takes voice messages has not been checked against how one arrives.

Not known until tried for real: whether the read-only token may fetch files, which addresses
Beeper gives, which file types and sizes each network accepts, and whether HEIC photos show
(many browsers cannot).

## Message text

Beeper hands some text over with HTML's codes (`&quot;` and the like), as seen on a
real account. Ingest turns them into plain characters, and migration `0008` did the same for
what was already stored. Which networks do this has not been established. Names and chat
titles are left as they arrive.

Some messages are HTML (paragraphs, line breaks, lists, links), mostly seen on WhatsApp and
Instagram. They are **stored as they came** and turned into plain text when shown
(`plainText` in `plain.ts`, used by `server/messages.ts`). A link whose words differ from its
address shows both. Bold and italics are dropped. Anything else that reads `message.text`
should go through `plainText` too. Search still looks at the stored form.

## Reactions

Some networks deliver a reaction as an ordinary message ("Reacted 😊 to “…”", an iPhone's
"Liked “…”"). `isReaction` in `src/lib/rules.ts` knows these by their wording, and the app and
the classifier share it. "Questioned “…”" stays a message, since it asks something.

- They are stored with `reaction` set, exactly like Beeper's own `REACTION` type, so they do
  not move a chat in the list, preview it, answer or await anything, or turn up in search.
- Beeper counts them as unread. A chat whose only unread messages are these counts as seen.
- Rows stored earlier are marked when the app starts (`markWrittenReactions`). It looks every
  time, so wording added to the rule reaches old messages too.
- In a history each one is shown, on one line, straight after the latest earlier message in
  that chat with the words it quotes (or starting with them, where cut short with "…"). With no
  such message loaded, or nothing quoted ("Liked an image", an emoji alone), it stays at its
  own time.
- The rule goes by wording alone: a message someone types in exactly that form, such as
  `Loved "Dune"`, is taken for a reaction. It is still shown in the chat.

## Facebook Messenger history

Old history may be thin, though new messages arrive.
[Beeper says](https://help.beeper.com/en_US/chat-networks/history-import) Messenger imports up
to about 10 recent messages a chat, and end-to-end encrypted chats cannot be imported. Not
confirmed which chats are encrypted. Removing and reconnecting the network to
get more can lose what Beeper has.

## Sending

To switch it on without the Settings connection, make a **second** token in Beeper with "Allow
sensitive actions" on, save it in a file, set `BEEPER_SEND_TOKEN_FILE`, and set `YAP_ALLOW_SEND=1`.
The reading token stays as it is. Without both, the Send button is off: a copy that merely has the
token file cannot send.

- Uses `POST /v1/chats/{chatID}/messages`, at the connected Beeper's address.
- Beeper answers with a temporary id. The app then asks about that id until Beeper says
  sent or failed, for up to 2 minutes.
- Beeper has no way to ignore a repeated request, so the app never retries by itself.
  The screen shows one of: sending; "Not sent" (certain); "may or may not have gone".
- Pressing Send twice for the same words sends once. At most 10 a minute.
- Once Beeper confirms, the chat counts as answered and its reply tasks close.
- No editing or deleting. Replies and reactions are below.

Not known until tried for real:

- Whether each network reports a send status. If one does not, every message there ends as
  "may or may not have gone".
- Whether the confirmed message has the same id as in the history. If not, it could show
  twice for up to a day.
- Whether Google Voice and WhatsApp accept sends this way, and what the token permits.

Try it first with a message to yourself.

## Starting a chat

**New message** on Messages, or **Message** on a person with no chat. One search box finds three
kinds of result as you type:

- **Your chats** that match. They open; nothing is started.
- **Contacts** that match, one row for each network that can reach them.
- **People on a network**: pick a network chip (the default, All, only searches your chats and
  contacts), and Yapiba asks that network for people who are not in your contacts. A full number
  typed in, or an `@username` on a network that takes one, is offered too. The words you type go to
  your Beeper and nowhere else, and are never logged or kept.

Choose someone, and the network is set to theirs. Choose more people on the same network for a
group. Then write the first message. Nothing is made or sent until you press Send; the screen shows
the channel and everyone who will be in it first. A one-to-one chat you already have is opened
instead. A group is always a new one. Searching works over Beeper; over Matrix only contacts and
typed numbers are offered, because the bridges have no search to ask.

| Channel         | Found by          | Group name                |
| --------------- | ----------------- | ------------------------- |
| WhatsApp        | phone             | needed, up to 100 letters |
| Signal          | phone             | needed, up to 32          |
| Telegram        | phone or username | needed, up to 255         |
| Google Messages | phone             | optional                  |
| Google Voice    | phone             | none; up to 7 people      |

On every other network, start the chat in that network's own app: it shows up in Yapiba once read.

- For a contact, the number used is their main one. Someone found or typed whose number or
  username is a contact's is treated as that contact, so the marks below apply to them too.
  People who are not contacts are not saved: if they write back, link them as for any new sender.
- Only your own tap starts a chat; agents and automations cannot.
- Sending must be switched on. A paused channel, anyone marked "do not contact" or archived, and
  the limit of 10 a minute stop it.
- Neither Beeper nor a bridge can ignore a repeat, so a chat that may have been made is never tried
  again. Check the network's app before you do.
- Only creating: no adding or removing people, renaming or leaving.
- Over Matrix, bridge sign-in has to be set up ([MATRIX.md](MATRIX.md)).

**Not yet tried against a real account on either source.** The pretend servers follow Beeper's
published API (`POST /v1/chats`, `/v1/chats/start`) and the bridges' provisioning API
(`create_dm`, `create_group`); Beeper does not say which networks support them.

## Emoji shortcuts

Typing `:` and two letters in the reply box lists matching emoji, as in Slack; Up and Down move,
Return or Tab picks, Escape closes (and stays closed for that shortcut), a tap picks on a phone.
Typing the closing colon of a whole name (`:tada:`) swaps it at once. A colon only counts at the
start or after a space, so `10:30`, `:)` and links are left alone. Return still sends when no
list is open.

- Names are Slack's: the iamcal set from `emojibase-data`, joined to its emoji list. Other
  words find them too (`:happy:` finds `:smile:`). Rules and tests: `emoji.ts`, `emoji.spec.ts`.
- The data (about 600 KB) is fetched the first time a colon is typed, not with the page
  (`emojiData.ts`). Offline it is tried again next time.
- Nothing is stored or sent: the emoji is ordinary text in the draft. Not built: skin tones,
  recently used, a full picker, and shortcuts in the task and note boxes.

## How soon

By rules, with no model (`server/classify/reply.ts`; wording in `urgency.ts`).

- A waiting chat is marked **Time-sensitive** for a day when they say it is urgent or ask about
  today, and **Reply today** for two days when they ask about tomorrow or the day after. A
  sensitive subject moves it up one step. The list stays newest first.
- Worked out when a chat is read from Beeper, and again for waiting chats at each start, so a
  change of wording applies after a restart.
- Word matching, English only. It will miss some and mark some wrongly.

**Sign-offs wait.** A rule that let "ok", "sounds good" and "thanks" stop a chat
waiting hid too many messages that did want an answer. The wording stays in `signoff.ts` for
the test set. Do not bring the rule back without evidence from the decision log (below).

## The decision log

So the rules can be checked against real use after 2 to 3 months, each time the user says
whether something needs a reply, a row is added to `reply_decision` (`server/decisions.ts` and
`logDecisions` in `server/messages.ts`). Local only, and never message text.

| Column                                | Holds                                                              |
| ------------------------------------- | ------------------------------------------------------------------ |
| `action`                              | `noReply`, `needsReply`, `never` or `expect`                       |
| `how`                                 | `tap` for one chat; `bulk` for tidying old chats (not a judgement) |
| `conversation_id`, `message_at`       | the chat and its newest message then, to find the words again      |
| `contact_id`, `saved`, `tier`         | who, and how close, at the time                                    |
| `showed_waiting`, `automated`, `soon` | what the app was showing just before                               |
| `rules`                               | `RULES` in `reply.ts`; raise it whenever what waits changes        |
| `undone_at`                           | taken back, so leave it out                                        |

- "Never" set on a contact (profile or chat) is one row with the contact and no chat.
- Replies are not logged: your messages are already in `message`. So for each time they spoke
  last, the history says you replied, or marked it, or left it.
- "Left it" can also mean unseen, or answered in person. Only a mark says "no reply needed"
  for certain.
- Nothing is deleted from the log. It lives in the app's database, so moving the database
  brings it along.

## Automated senders

A one-to-one chat does not wait when it looks like a business or machine
(`server/classify/automated.ts`): a short code, how to opt out, a sign-in code, "do not reply",
a business writing about your booking or order, or only lines an app wrote.

- Never for a saved contact, or a chat you have written in or taken a call on.
- "Expect replies" beats these rules for that chat from then on, and lets what they last said
  wait again, even after "No reply needed". Undo of "never" does neither.
- Nothing is marked for good. "Needs reply" set by hand wins, and the chat says why it is quiet.
- Better to let one through than hide a person, so wording a person might use is left out.
  Toll-free numbers alone are not a rule.
- `npm run classify:senders` measures these rules against the chats you marked "never".
- A chat set to "never" that you then mark "Needs reply" waits, offers no "never" button, and
  says why.

## Receipts, links and sent messages

- Ticks on your messages (one sent, two delivered, blue two read) show on networks marked for
  receipts in `src/lib/channels.ts`, in one-to-one chats only. Two sources, the furthest wins:
  - **Beeper's own** (`receipts.ts`): read when `seen` names the other person; delivered when
    `sendStatus.deliveredToUsers` lists them; sent on `sendStatus.status` `SUCCESS`. Stored in
    `message.receipt`, and only ever moves forward. A bare `seen` (true or a time) is ignored:
    it can come on nearly every sent message, Google Voice included, and for a
    friend with receipts off, so everything showed as read (migration 0014 cleared
    what had been stored that way). `node scripts/receipt-shapes.mjs` shows what Beeper sends,
    without names, text or ids; run it yourself, as it asks for the token.
  - **They wrote back** after your message, which shows they have read it, whatever Beeper says.
    Receipts are read again with the rest of a chat that was active in the last 7 days, every
    3 minutes or when Beeper says the chat changed, and only for its newest messages.
    Your reads stay here unless you switch on [Sync read status](#sync-read-status): reading
    Beeper is all `GET` requests.
- A message you send shows under a temporary id first. When the real one is stored, the
  same-text copy within 2 minutes is removed (`dropPending` in `ingest.ts`).
- Links: `src/lib/linkify.ts` links only `http(s)://` and `www.` addresses.

## Sync read status

Settings, General. Off by default. It needs sending switched on, since it writes to the source.

- Opening an unread chat marks it read there, up to the newest message the screen had.
- "Read" and "Unread" taps follow after 30 seconds, and only if the mark still stands, so Undo
  sends nothing. A restart in that time drops it.
- A rule syncs only where its `conversation.flag` step says `sync: true`
  ([Automations](AUTOMATIONS.md)).
- The bulk tidy of old chats, automatic "seen" rules and agents' changes stay here.
- Beeper: `POST /v1/chats/{id}/read` and `/unread` (Beeper Desktop 4.2.808 or later). Matrix:
  read markers and `m.marked_unread`.
- Best effort: nothing is retried, and paused channels and practice data are never touched.
- A read receipt already sent cannot be taken back. Whether one goes out is up to Beeper and
  the network.

## Replies and reactions

Only on networks whose entry in `src/lib/channels.ts` supports them. Unknown networks do not.

- **Reply.** The arrow beside a message (hover, or tap the message on a phone) starts a reply: the
  composer shows the quoted message and the reply goes to that chat. Beeper's `replyToMessageID`
  carries it; `linkedMessageID` brings it back, so replies from others are quoted too. The quote
  is looked up in the stored messages; one not stored shows "Earlier message". Works when scheduled.
  Refused if the message is not in that chat or the channel cannot quote. Cleared when you
  change chat. Stored as `message.reply_to_id` and `outbox.reply_to_id`.
- **React.** The smiley beside a message picks one of six quick reactions; tapping a reaction
  under a message toggles yours. `reactTo` in `outbox.ts` calls Beeper's reactions endpoints
  (`POST` to add, `DELETE .../reactions/{key}` to remove). Only your tap calls it, it is not
  queued, and it needs the sending token like a message. Which reactions are yours comes from
  `participantID` matching your id in the chat (`message.my_reactions`).
- Not checked against a real Beeper yet (endpoints are from Beeper's published reference, and
  tested only against the pretend one). Try one reply and one reaction in a chat with a
  friend first. Some bridges may not support removing a reaction.
- Practice mode: replies show and reactions toggle in the browser only.
