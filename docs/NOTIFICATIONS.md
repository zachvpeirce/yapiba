# Notifications

Everything here is under **Settings → Notifications**, and is chosen for each browser or device.

## While Yapiba is open

- a sound;
- a mark in the tab title;
- a desktop notification (needs `https` or `localhost`, and your permission);
- which messages alert you;
- quiet hours, in your time zone (**Settings → General**).

A tab in the background looks for new messages every 30 seconds. Sounds play only after you have
clicked or typed in the tab, because browsers require it.

## When Yapiba is closed

Turn on **Notify this device**. There is one notification per chat.

It also tells you about these, each of which you can turn off for each device:

| What                 | When                                                      |
| -------------------- | --------------------------------------------------------- |
| Unsent scheduled one | Held, refused or never confirmed. It stays on screen      |
| Task due today       | From 8 in the morning. Not one you typed in that same day |
| Snooze ending        | When your task comes back                                 |
| Birthday             | From 8 in the morning, unless they are "do not contact"   |

- An unsent scheduled message is told within about a minute. If it may have gone, it says to
  check the chat before sending again. Ones you send by tapping Send are not included, and refused
  or unconfirmed ones more than a day old are not either.
- Only tasks assigned to you. Several of one kind at once make one notification.
- Quiet hours hold these back until they end, unsent messages too. Nothing is dropped for that,
  except a snooze that ended more than a day ago.
- With previews off they name no person or task. The message's text is never sent.
- A browser or phone set up today is not told about what came up before it, except unsent scheduled messages.

- Your Yapiba needs an `https` address. On iPhone or iPad, add it to the Home Screen first.
- It follows your choices on the screen. The message text shows only with previews on.
- It goes through your browser maker's push service, encrypted so only your device can read it.
- A new message more than 30 minutes old when read is not pushed.
- Practice data never sends notifications.

**Tried with made-up data, not yet on a real phone.** On Android, see [ANDROID.md](ANDROID.md).

## Your devices

The same screen lists your devices. **Sign out** ends that device's sign-in, for a lost phone.
Signing out on a device also ends its notifications.

To end every sign-in at once, use **Settings → Security → Sign out everywhere**. With your own
sign-in provider, end the lost device's session there too, or it can sign straight back in.
