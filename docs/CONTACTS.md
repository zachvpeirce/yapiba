# Contacts

Yapiba has its own contacts. Add people on the **People** screen. Each can have channels, notes,
a birthday, a tier and "about". You can also import a vCard file. CardDAV and Google Contacts sync
are optional.

## Tiers

Tiers say how close someone is. Rename them, recolour them or add your own under **Settings →
Contacts**. New contacts from Google start as Dormant.

## Phone numbers

Choose your **Phone country** under **Settings → General**. Without it, a number written without
a country code (`+…`) is not matched to anyone.

## Import and export

Under **Settings → Contacts → Exports** you can import a `.vcf` file, such as an export from a
phone or an address book, and export all your contacts as a vCard file or as CSV.

The CSV uses Google Contacts' column names, one row for each person. Archived people are left out,
as are tiers, notes and chat rules. A value a spreadsheet would run as a formula starts with `'`.

An import shows a preview first. It adds people and fills gaps: nothing you already have is
overwritten. Where it cannot tell whether two entries are the same person, it asks.

## CardDAV

Two-way sync with Nextcloud, Radicale, Fastmail, iCloud and others. Under **Settings → Contacts →
CardDAV**, give the address, user name and password (an app password, if your service has them).

- You see a preview first. Nothing changes until you accept it.
- Tiers and notes stay in Yapiba.
- Yapiba never deletes a card.
- It checks every 5 minutes, and after you edit.
- The address must be `https`, unless the server is on your own network.

## Google Contacts

Two-way sync. When connected, Google is the system of record for names, numbers, addresses and
birthdays. Tiers, notes, "about" and tasks stay in Yapiba and are never sent to Google.

- The first run is a preview. Nothing is written until you accept it.
- Export your contacts from Google before that.
- Yapiba never deletes a Google contact.

You need your own Google Cloud OAuth client. The steps are in
[GOOGLE_SYNC.md](GOOGLE_SYNC.md#google-setup).

## Linking chats to people

A phone number that matches exactly one contact links by itself. A matching name waits for you to
confirm it. You can link or unlink any sender by hand.

## Backups

**Settings → General → Download backup** saves your people and their linked chats, with tasks and
settings. See [DEPLOYMENT.md](DEPLOYMENT.md#backups).
