# Scheduled messages

**Tried only against the pretend Beeper.** The real send time varies, so a
message does not look scheduled.

## In short

- Yapiba's server holds the schedule, in its own database. Beeper hears nothing until
  the message is due.
- The schedule survives the app or Beeper being down. **The send does not:** both must be up
  at that time.
- A message that is more than 15 minutes late is not sent. It waits for you.
- It goes a few minutes either side of the time you pick, and the chat shows that real time.
  Settings → General can switch this off.

## What Beeper offers

- **Its app has "Send Later"** (Beeper Plus). Its
  [guide](https://help.beeper.com/en_US/beeper-plus/send-later-getting-started-guide) says the
  app you scheduled in must stay open, and its device on and online. Only that device can edit
  or cancel it. So treat it as queued on your device, not on a server. The guide does not say
  where it is stored, or what happens if the device is off at the time.
- **Its API has no scheduling.** The
  [send request](https://developers.beeper.com/desktop-api-reference/resources/messages/methods/send)
  takes text, a reply-to and an attachment, with no time. Yapiba cannot use "Send Later".

No way was found to have a message go out while Beeper is down. Not looked into: scheduling
directly on Beeper's underlying Matrix server (the Desktop API does not offer it), or on each
network.

## The design

A message may carry a file (`MESSAGES.md`, "Attachments"). It follows the same rules, and the
file is uploaded to Beeper only when the message goes.

**Where it is controlled:** Yapiba only. A message scheduled here is not visible in
Beeper until it has gone. Beeper's own scheduled messages are not visible here.

**Scheduling.** Next to Send, "Later": tonight (7 PM), tomorrow or next week (9 AM), or a date
and time, in the owner's time zone and stored as UTC. Confirming is your approval of that exact text,
to that chat. "Edit" cancels it and puts the words back in the box.

**The real time** is picked by the server when you confirm: 1 to 3 minutes before or after
yours, never on a round minute (:00, :05 and so on). Changing the time picks again. A time
must be at least 5 minutes ahead and within a year.

**Stored** in the `outbox` table with a send time. States: scheduled, held, cancelled.

**A worker** in the server (`server/schedule.ts`) looks every 5 seconds. It marks a due message "sending" before
calling Beeper, so it goes at most once, even after a crash. Just before, it asks Beeper
whether they have written. "Late" counts from the real time.

| At the due time                       | What happens                                 |
| ------------------------------------- | -------------------------------------------- |
| All is well                           | Sent                                         |
| Beeper closed, certainly not sent     | Tried again until 15 minutes late, then held |
| It may or may not have gone           | Never retried. Shown for you to check        |
| App was down, now more than 15 min on | Held                                         |
| They wrote after you scheduled it     | Held, so you can read what they said first   |
| Person archived or "do not contact"   | Held                                         |

**Held** means nothing was sent. It shows in the chat and as a task, with: Send now, Pick a
new time, Edit, Cancel. The Messages list says how many are held. Once a scheduled message is
confirmed sent, reply and reach-out tasks that existed when you scheduled it are closed.

The limit of 10 sends a minute still applies; extra ones wait their turn.

## Recalling

- Before the due time there is nothing to recall. Cancel removes it from the schedule.
- Once handed to Beeper, a message still sending **cannot be cancelled**.
- A sent one can be
  [deleted](https://developers.beeper.com/desktop-api-reference/resources/messages/methods/delete),
  "for everyone" only "when the network supports it". Which networks do is not stated, and the
  other person may already have read it.

So the design prevents late messages instead of recalling them. No automatic recall.

One gap: if Beeper is running but offline, it may accept a message and deliver it much later.
Not tried. The app would show "may or may not have gone".

## Limits

- **If the server is off or the app is not running, nothing is sent** until it is back, and
  then it is held if late.
- While the app is down it cannot tell you anything. Once it is back, a held, refused or unconfirmed message is notified
  to your devices ([NOTIFICATIONS.md](NOTIFICATIONS.md)).
- The schedule is as safe as the database. Run the app and Beeper Server on an always-on machine.

## Not checked

- Nothing has been scheduled against the real Beeper.
- A scheduled message on a network that reports no send status ends as "may or may not have
  gone", and leaves its tasks open.
- A held message's task appears on the board when the screen next reloads its records.
- Messages you yourself send from elsewhere do not hold a scheduled one.
- For a sender with no contact, the held task does not open the chat. The Messages list does.
