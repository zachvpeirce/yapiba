# Search

Postgres does the matching, with what comes with it: full-text search, `pg_trgm`,
`fuzzystrmatch` and `unaccent`. Nothing else runs, and nothing you type leaves your server or is
logged. Code: `server/search.ts`; the Messages list is in `server/messages.ts`.

## What every search box does

- Each word on its own, in any order ("theo & nad" finds "Nadia, Theo & Theo"). Capitals and
  accents do not count.
- A phone number is found however it is written or typed, and by part of it.

## Names

The most forgiving, closest first:

1. A whole word.
2. The start of a word.
3. Inside a word (three letters or more; any length in Chinese, Japanese and the like), or an
   address, number or detail of the contact.
4. A near spelling: one letter off (two in longer words), sounding the same ("stefan",
   "Stephen"), or sharing most of its parts. Only when nobody is called exactly what you typed,
   and never from addresses. Latin, Greek and Cyrillic only; sound-alikes Latin only.

## Messages and tasks

Words, not phrases: "Space Mountain" finds "I was in the mountains … in outer space". A word
matches from its start, and English words in their other forms. No slips are forgiven in what was
written, only in names. All the message words must be in one message.

## Limits

- Word forms ("mountain", "mountains") are English only. Other languages match as written.
- Chinese, Japanese and Thai are not split into words; what you type is looked for as it is.
- Typing `zhang wei` does not find 张伟.

## Database

Migration `0010` adds the three extensions and two stored columns on `message`, so the first
start after it takes a moment with a long history. The built-in database has the extensions. On a
Postgres server of your own, the user in `DATABASE_URL` must own the database (or have `CREATE`
on it) to add them.

Timed with 200,000 made-up messages: a Messages search takes 0.2 to 0.8 s, a people search among
3,000 under 0.1 s.
