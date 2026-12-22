# Google Contacts two-way sync

Google Contacts is the system of record. Tests use a
pretend Google (`src/lib/server/google/standin.ts`).
API facts are from the People API and OAuth pages on developers.google.com, read 2026-12-07.

Every Google contact appears in People; edits are written to Google
automatically; tier, notes, "about" and "do not contact" stay in Yapiba.

## Who owns what

| Data                                                                      | Lives in             |
| ------------------------------------------------------------------------- | -------------------- |
| Names, nickname, phones, emails, addresses, work, links, birthday, labels | Google, synced       |
| Chat IDs (WhatsApp, Instagram, Messenger, Signal, Telegram)               | Google custom fields |
| Tier, notes, "about", "do not contact", archived, tasks                   | Yapiba only          |

SMS and Email handles are already the contact's phones and emails, so they get no custom field.

## Custom fields

Google's `userDefined` key/value pairs, one per ID, for example `WhatsApp ID`,
`Instagram ID`, `Messenger ID`. Custom fields Yapiba does not know are left alone.
A hidden `clientData` entry holds the Yapiba person id, so a retried create or a rebuilt
database finds the same contact instead of adding another.

## How a sync works

1. Pull what changed (`syncToken`). The token expires after 7 days; then read everything.
2. Merge each field against the copy from the last sync. Changed on one side: take it.
   Changed on both: Google wins.
3. Push only the fields changed here, with the contact's `etag`, one contact at a time.
   A stale `etag` means read again and merge again.

Runs on the server: on a timer, shortly after an edit, and from a "Sync now" button.

## The main number

"Prefer" on the profile and "Make main" in the Send menu
are the same choice (`chooseMainNumber` in `people.ts`), and it becomes the contact's primary
number in Google. It is not one of the merged fields (`mainPhoneChange` in `google-sync.ts`):

- Chosen here, and on the Google contact: sent as `metadata.sourcePrimary`. A number that is
  not on the contact is never added for this.
- Primary changed in Google: taken here, over an earlier choice.
- Google's own pick, never changed, is not treated as a choice.

`primary` is output only and `sourcePrimary` is the writable one (People API `FieldMetadata`,
read 2026-12-08). Tested against the pretend Google. A change made in Google coming back has not been tried for real.

## Rules that stop data loss

- Google replaces a whole field on update, and our model is simpler than Google's (an address
  is one line here). So keep Google's record as received and edit only the changed items in
  it. Never rebuild a contact from Yapiba's fields.
- Never delete a Google contact.
- The first run is a preview: counts of what would be added, matched and changed. Nothing is
  written until it is accepted.
- Export the contacts from Google before the first real write.
- Match existing people on a phone number or email shared by exactly one of each. A name-only
  or ambiguous match waits for the user, and neither side is touched until then.
- Deleted in Google: archived here, never recreated. Archived here: nothing happens in Google.
- A run that would archive more than 5 people and over a fifth of those linked stops.
- Practice data (`YAP_SAMPLE`) turns sync off.
- Imported contacts start as "Dormant", so they raise no nudges until given a tier.
- "Other contacts" (people Google saved from email) are not read.

## Storage

`google_connection` and `google_contact`, written only by the server. A contact row keeps the
record as received and the copy both sides last agreed on. The `google` field on `Person` can
be changed by the browser, so sync does not use it. The refresh token is encrypted with a key
from `BETTER_AUTH_SECRET`, or `.data/google.key` on your own computer, and never reaches the
browser or an agent.

## Code

- `src/lib/google-sync.ts`: mapping, merge and matching, pure
- `src/lib/server/google/`: `api.ts` (People API), `sync.ts` (a run), `connection.ts`
  (sign-in, timer)
- `/settings/contacts` (`/people/google` goes there): connect, preview, status and "Same person?"

## Google setup

1. In Google Cloud, create a project and enable the **People API**.
2. Set up the consent screen (external) with the scope `.../auth/contacts`, then **publish** it.
   Left in "Testing", the sign-in expires every 7 days. A warning about an unverified app is
   expected (not checked).
3. Create an OAuth client of type **Web application**. Redirect URI:
   `https://<your Yapiba address>/api/google/callback`.
4. Give `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` to the server as secrets. Never put them in
   a development `.env`: a plain `npm run dev` would edit real contacts.
5. Export your contacts from Google Contacts as a backup.
6. Open People, then "Google sync".

## Not done

- Contact photos.
- Adding a person back to Google after their contact was deleted there.
- A create whose reply is lost could be repeated if a run follows before Google shows it.
