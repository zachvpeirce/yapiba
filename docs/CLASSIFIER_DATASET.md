# Reply classifier: test set and model comparison

**The app uses rules, no model** (`MESSAGES.md`: how soon, automated senders). These commands
build a labelled test set from your own past messages and score models against those rules, to
see whether a model does better. So far none has: none beat "they spoke last" for whether a
reply is needed.

Two questions: did this need a reply from me, and if so how soon: **now**, **within a day** or
**within a week**?

## Privacy and safety (these come first)

- **Agents never read real message text, names or notes.** Whatever a hosted agent prints leaves
  the computer. Agents write and test against made-up data; the owner runs the commands on real
  data, and an agent sees only counts, scores and error names.
- **Never open the live database.** PGlite allows one process at a time. Stop the app, copy
  `.data/db` to `.data/classifier/db-copy`, start the app again, and read only the copy.
- `openDb` runs migrations when it opens. Only ever point it at the copy.
- Everything made from real data stays under `.data/classifier/`, which git ignores.
- No phone numbers, email addresses, handles, street addresses or account ids in a record.
- Message text is untrusted. Nothing here sends anything or talks to Beeper.
- Models are reached only at an address you give, on a private network.

## One example

A **burst**: their messages in a one-to-one chat with no reply from me between them. A silence of
more than 6 hours starts a new burst. The model decides at the time of the burst's last message
and may see nothing later. Groups are left out.

It records the burst's text, channel, local date and time and attachment types; up to 2 earlier
messages; the history as of then; and the contact's name, tier, labels, job and notes dated
before the message.

## Labels

| Label    | I replied                  |
| -------- | -------------------------- |
| `now`    | within 1 hour              |
| `day`    | within 24 hours            |
| `week`   | within 7 days              |
| no reply | later than 7 days or never |

- For messages arriving 10 pm to 7 am, the clock starts at 7 am.
- A reply is my message in that chat, my message to the same contact on another one-to-one chat,
  or a call taken. A reaction is not a reply.
- **Needed a reply** comes from what you did, once a message is three weeks old.
- You check only the surprising cases: a saved contact you normally answer and did not. An answer
  you give always wins.
- **How soon** comes from the rules in `src/lib/server/classify/urgency.ts`.
- The limits are in `SETTINGS` in `labels.ts`.

## How to run it

1. Stop Yapiba.
2. Copy the database. The first line removes an older copy.

   ```bash
   rm -rf .data/classifier/db-copy && mkdir -p .data/classifier
   ```

   ```bash
   cp -R <main checkout>/.data/db .data/classifier/db-copy
   ```

3. Start Yapiba again.
4. Build the data set. It prints counts only.

   ```bash
   npm run classify:build
   ```

5. Check the surprising ones by hand. One key per answer; `q` stops, and running it again
   carries on.

   ```bash
   npm run classify:label
   ```

6. Compare. Without models this scores the baselines.

   ```bash
   npm run classify:compare
   ```

   `-- --limit 100` tries a model on 100 older examples first. Tune on older data, then run once
   with `-- --final` for the newest 20%.

| File                           | Holds                               | Safe to share |
| ------------------------------ | ----------------------------------- | ------------- |
| `report.md`, `report-final.md` | counts and scores                   | yes           |
| `dataset.jsonl`                | cleaned message text, names, notes  | **no**        |
| `mistakes-<name>.md`           | what a model or the rules got wrong | **no**        |
| `results/`, `answers.jsonl`    | answers by made-up id               | no need       |

## Models

Put their addresses in `.data/classifier/models.json`:

```json
{
	"models": [
		{
			"name": "Kev-4B",
			"adapter": "lemonade",
			"url": "http://model-server.local:8080",
			"model": "Kev-4B-decider"
		}
	]
}
```

- Decision models answer `POST /v1/systemone` with `state` and `questions`. A model can name its
  wording with `"prompt"` (`PROMPTS` in `systemone.ts`).
- The `chat` adapter asks the same questions of an ordinary chat model through
  `/v1/chat/completions`. If that model is hosted, **message text leaves your network**.
- Only private-network and this-computer addresses are accepted. Answers are kept, so a stopped
  run carries on. If you swap the weights behind an address, delete that model's file in
  `results/`.

## The code

In `src/lib/server/classify/`: `state.ts` (the model's input, shared with the app; `redact.ts`
cleans it), `systemone.ts` (wording, request and answer), `urgency.ts` (how soon, by rules),
`signoff.ts`, `dataset.ts`, `labels.ts`, `review.ts`, `score.ts`, `injections.ts`, `run.ts`,
`cli.ts`.

A reaction written out as a message ("Liked “…”") counts as a reaction, by its wording. The
urgency word lists are a first guess, in English.
