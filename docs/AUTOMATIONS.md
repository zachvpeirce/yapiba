# Automations & Local Agents

Yapiba's automation system lets you define multi-step, conditional workflows in **YAML** and
invoke **Local Agents** (OpenAI-compatible chat/structured-output models and `/v1/systemone`
decision models) on your data, within their scopes.

## Safety & execution invariants

- **Explicit, guarded actions.** Automations can create, update, close, or snooze tasks, update
  contacts or append notes (`person.update`, `person.note`), create proposals, save reply drafts,
  flag conversations, and — when explicitly configured in a rule step — send, schedule, or react to
  messages (`message.send`, `message.schedule`, `message.react`). Outbound steps always pass through
  `src/lib/server/outbox.ts` (respecting the global send switch, paused channels, `doNotContact`,
  archived contacts, idempotency keys, and the 10/minute rate limit) and never execute during dry-runs.
- **Untrusted text isolation.** Message bodies, outsider display names, and group titles passed to
  local agents are wrapped in `<untrusted-message>` tags (or quoted via `classify/systemone.ts`
  `render()`), and the system prompt always includes the untrusted-data guard notice.
- **Encrypted keys & external privacy guard.** Model endpoint API keys are encrypted at rest via
  `src/lib/server/keys.ts` (`purpose: 'agent-provider-key'`) and never sent to the browser. External
  (non-home-network) endpoints cannot receive `messages:read` or `people:notes` unless **Allow
  private text externally** is explicitly switched on for that endpoint.
- **Leader-only & backfill-safe.** Cron schedules (`croner`, the owner's time zone) and live event hooks
  run strictly inside `runAsLeader()` in `src/hooks.server.ts`, stay off in `YAP_SAMPLE` mode, and
  never fire `message.received` on historical Beeper backfill.
- **Schedules recover.** If the rules cannot be read, such as while the database is shutting down,
  the load is tried again, from 2 seconds apart up to a minute, until it works.

## The daily rules

Kept as YAML you paste into your own rules, not built into the app. They are in `docs/automations/`, with the agents they call in `agents.md`, and are tested by
`daily.spec.ts`.

| File                | When   | Models                                             | Result                                     |
| ------------------- | ------ | -------------------------------------------------- | ------------------------------------------ |
| `commitments.yaml`  | 8pm    | `commitment-gate` (decision) → `commitment-writer` | A task for what you promised or were asked |
| `reconnect.yaml`    | 9am    | `reconnect-writer`                                 | A reach-out task with a suggested message  |
| `sort-dormant.yaml` | 8:30pm | `tier-sorter`                                      | A tier suggestion you Apply or Decline     |

The gate and the writer are paired: the decision model is cheap and errs towards yes (stops only
when both answers are under 0.35), and the LLM decides. Commitment tasks are type `own`, because
sending to someone closes their reply, follow-up and reach-out tasks.

## Waiting for a chat to settle

A `message.received` rule runs as each message arrives. Give it `settle` and it waits instead:

```yaml
on:
  kind: message.received
  settle: 5m # their newest message must be this old
  maxWait: 15m # and at the latest this long after their first unanswered one
```

- One run waits per rule and chat, about the newest message. Agents are given every message since
  your last reply (up to 100), whatever their message limit.
- Replying cancels it: a message or connected call in that chat, a send from Yapiba, or writing to
  the same contact on another one-to-one chat. A reaction does not. It is checked again when the
  run is due and before a draft is saved or a message sent.
- Times are `s`, `m` or `h`, up to 24h. Without `maxWait` it waits for as long as they keep
  writing. A run can be up to 10 seconds late.
- Waiting runs are stored (`automation_pending`), so a restart keeps them. A rule that sends is
  taken off the list before it runs, so a crash never sends twice.
- Every step waits, task and flag steps too. Keep what must be instant, such as "Priority people",
  in a rule without `settle`.

## What a rule makes

A task or proposal made from a chat keeps that chat, with or without a contact. Its panel opens it
with **Open chat**; a sender who has since been linked to a contact is shown as that contact.

Tasks, proposals, suggested drafts and flagged chats say which rule made them and when, with a
link to the run. Each keeps that itself, so once the run is gone it says the details are no longer
kept.

An item also keeps the ids of its source messages, and its panel shows the chat around them as it
was then, never newer. An item worded by an agent has only the line that agent named
([agents.md](automations/agents.md)); one worded by the rule has the message that set it off. Items
made before this have no source and show the last messages up to when they were made.

## Run details

**Settings → Rules → Runs** lists what each run did, with a link to each item. **Details** shows the
trigger and target, each step and its condition, decision scores beside the numbers the rule checks
them against, the agent, model and answer, the messages read, and why it stopped.

A run keeps message ids, never message bodies: the words are looked up when you open it, and are
gone if the message is. An agent's answer can repeat what was in a message. It is kept with the run,
cut to 1,000 characters a field and 20 fields, for 30 days or until the rule is removed. Titles,
descriptions and drafts that an agent wrote stay on their items.

## Suggested drafts

A chat holds one pending draft from each rule: a newer one replaces it, going by the message each
answers. A rule's draft is not saved if they have written since that message. Drafts you or an MCP
agent wrote are left alone.

## Sweeps

- `conversation.active` (`hours`, default 24) matches chats with anything said in that time.
  `context` has `who`, `messagesInWindow`, `mineInWindow` and `theirsInWindow`.
- `person.birthday_soon` with `limits.dedupe: per-person-per-month` counts by the birthday's month,
  not the day the rule runs, so a week that starts in the month before adds one task.
- `contact.quiet` takes `days` for everyone or `byTier` (days per tier; one left out is never
  nudged). A person's own interval wins over either. `useTierDefault`, from older rules, means the
  intervals tiers used to carry.
- `conversation.flag` with `priority: true` marks the newest message in a chat as priority, which
  "Priority only" alerts follow (`priority: false` takes it back). It marks that message only, so a
  rule on `message.received` marks each new one. The "Priority people" starter rule does this for
  the tiers you list; list yours under `when.tiers`.
- `task.snooze` takes `choice` (`later`, `tomorrow`, `next-week`), `days`, or `until`
  (`YYYY-MM-DD`). `untilReply: true` also wakes the task when they write, next week at the latest
  if no time is given.
- A task is `todo`, `done` or `wont-do`. An older rule's `doing` is read as `todo`; a
  `task.status_changed` trigger for `doing` alone never runs.
- `task.expired` skips snoozed tasks and counts its days from the latest of when the task was
  made, last moved or came back from a snooze.
- `conversation.flag` with `unread: true` or `false` marks the chat here only. Add `sync: true` to
  mark it in Beeper or Matrix too, which also needs "Sync read status" and sending switched on.
  Marking read this way may show the other person you read a message you never opened.
- `task.create` with `unlessOpen: true` adds nothing while an open task of that type is about the
  same person or chat.
- A target whose rule could only add a task it already added is skipped before any model is
  asked, and does not count towards `limits.perDay`. Nor does a run that did nothing.
- A sweep stops after three failures in a row, so an endpoint that is away is not tried for
  everyone.
- Agent prompts can use `{{today}}`, `{{augmented.tiers}}` and `{{recentlyClosed}}`. Times in
  transcripts are in the owner's time zone.

## Open-source packages

- `yaml` (`eemeli/yaml`): YAML parsing, formatting, comment preservation, and `line:col` errors.
- `@marcbachmann/cel-js`: Google Common Expression Language (sandboxed, non-Turing-complete
  conditional expressions for `when.expr`, `steps[].if`, and `branch`).
- `croner`: DST-safe cron scheduling in the owner's time zone with overlap protection (`protect: true`).
- `openai`: Official OpenAI SDK supporting any OpenAI-compatible `baseURL`, paired with Zod v4's
  `z.toJSONSchema()` for structured outputs (with JSON fallback for local runners).
- `mustache`: Logic-less `{{variable}}` templating for prompts, titles, openers, and notes.

## Where it lives

- `src/lib/automations/`: shared pure YAML schema, parser, CEL/Mustache helpers, plain-English
  summarizer, and starter blueprints.
- `src/lib/server/local-agents/`: `providers.ts` (endpoints & encrypted keys), `store.ts` (local
  agent definitions), `decision.ts` (`/v1/systemone` + chat fallback), `runner.ts` (scoped context
  augmentation & execution).
- `src/lib/server/automations/`: `store.ts` (rules & 30-day run traces), `executor.ts` (multi-step
  evaluator & dry-run), `events.ts` (async event queue), `pending.ts` (runs waiting for a chat to settle), `scheduler.ts` (`croner` + snooze expiry).
- `src/lib/server/drafts.ts`: persisted suggested reply drafts (auto-expired on newer incoming
  messages or user sends).
- Screens: `/settings/rules` (YAML editor, dry-run Test, Runs trace, Starter rules) and
  `/settings/agents` (Local Agents, Model Endpoints, MCP Access).
