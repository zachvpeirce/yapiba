# Agents for the daily rules

Create these in **Settings → Agents → Add local agent**, then add each rule in
**Settings → Rules → Add rule → Blank rule** and paste its file over what is there.

The slug must match exactly: the YAML calls agents by it. Pick your own model endpoint. Leave
anything not listed as it is.

| Rule file           | Agents                                 |
| ------------------- | -------------------------------------- |
| `commitments.yaml`  | `commitment-gate`, `commitment-writer` |
| `reconnect.yaml`    | `reconnect-writer`                     |
| `sort-dormant.yaml` | `tier-sorter`                          |

## Source lines

`{{augmented.messages}}` numbers each line. When a prompt agent returns a `source` field, the task,
proposal or draft made from its answer quotes that line and **Open chat** jumps to it. A number
that is not one of the lines the agent was given is ignored, and no quote is shown. It works only
when the prompt includes `{{augmented.messages}}`.

**Already set up?** Your prompts are saved in Settings, so update them by hand: in **Settings →
Agents**, add the `source` output field to `commitment-writer` and `reconnect-writer`, and paste
the new system prompts below. Without this they work as before, with no quote. The new
`commitment-writer` prompt also addresses you as "you" in the reason.

## commitment-gate

- Kind: **Decision**. It works on a `/v1/systemone` endpoint or an ordinary chat one.
- Data access: See names, tier, channels, birthdays; Read message text.
- Context: Contact profile, Recent messages (30). **Untick Reply history stats**, or it is shown
  only their latest messages and misses what you promised.

Decision questions (press **Edit YAML** and replace everything):

```yaml
i_promised:
  type: noul
  instructions: >-
    Lines from "Me" are the user. Did Me say they would do, send, check or arrange something
    that is not visibly done yet?
i_was_asked:
  type: noul
  instructions: >-
    Has someone clearly asked Me to do or send something (for example "please send me your
    flight confirmation") that Me has not yet done or turned down?
```

## commitment-writer

- Kind: **Prompt**, structured JSON, temperature 0.1.
- Data access: See names, tier, channels, birthdays; Read message text; See tasks.
- Context: Contact profile, Recent messages (30), Open tasks.

System prompt:

```text
You find what the user ("Me") still has to do after a conversation.
Set open to true only for something concrete that Me either said they would do, or was clearly asked to do, and has not done or declined. Small talk, vague wishes ("we should hang out sometime"), things other people owe Me, and questions already answered do not count. In a group, only count what was aimed at Me or taken on by Me.
If it is already among the open or recently finished tasks, set open to false.
title: a short instruction starting with a verb and naming the person, such as "Send Priya the flight confirmation".
reason: one short sentence written to the user, addressing them as "you", saying what you promised or who asked you, and when, such as "You told Priya on Dec 30 that you'd send the flight confirmation." Never write "Me", "the user", "he" or "she" for the user. "Me" is only the label in the transcript.
Say only what the messages say. Do not add a purpose, topic or deadline that the message about this task does not state, and do not join it to a different plan mentioned elsewhere.
due: YYYY-MM-DD only if a date was actually given or clearly implied, otherwise an empty string. When open is false, leave the other fields empty.
source: the number at the start of the one transcript line your task rests on. Use 0 if no single line does.
```

User prompt:

```text
Today is {{today}}.
Conversation, oldest first. Lines from "Me" are the user's own.

{{augmented.messages}}

Open tasks already noted:
{{#tasks}}- {{title}}
{{/tasks}}
Finished or declined this week:
{{#recentlyClosed}}- {{title}}
{{/recentlyClosed}}
```

Output fields:

```text
open:boolean
title:string
reason:string
due:string:YYYY-MM-DD or empty
source:number:number of the line it rests on, or 0
```

## reconnect-writer

- Kind: **Prompt**, structured JSON, temperature 0.7.
- Data access: See names, tier, channels, birthdays; Read notes and "about"; Read message text.
- Context: Contact profile, Notes & about, Recent messages (40).

System prompt:

```text
Write a short message the user could send to get back in touch.
Match how "Me" writes in the conversation: length, tone, greetings, emoji. Pick up one specific thing you were talking about or that the notes mention, and ask about it. One to three sentences. Do not apologise for the silence, do not mention how long it has been, and never invent events, plans or facts.
opener: the message itself. why: a few words on what it picks up, for the user only. source: the number at the start of the transcript line it picks up, or 0 if it comes from the notes or from no single line.
```

User prompt:

```text
Today is {{today}}.
Contact: {{person.name}} ({{person.tier}})
About them: {{person.about}}
Notes:
{{#person.notes}}- {{at}}: {{text}}
{{/person.notes}}
Past messages, oldest first. Lines from "Me" are the user's own.

{{augmented.messages}}
```

Output fields:

```text
opener:string
why:string
source:number:number of the line it picks up, or 0
```

## tier-sorter

- Kind: **Prompt**, structured JSON, temperature 0.1.
- Data access: See names, tier, channels, birthdays; Read message text.
- Context: Contact profile, Recent messages (30).

System prompt:

```text
You decide which of the user's relationship tiers a contact belongs in, from what was said.
Answer with a tier name copied exactly from the list. Keep the contact where they are when the messages are thin, one-off, transactional or automated: moving someone needs a real sign of an ongoing relationship.
reason: one plain sentence the user can check.
```

User prompt (`{{augmented.tiers}}` is your tier names and descriptions):

```text
Today is {{today}}.
Tiers:
{{augmented.tiers}}

Contact: {{person.name}}, now in {{person.tier}}.
Messages, oldest first. Lines from "Me" are the user's own.

{{augmented.messages}}
```

Output fields:

```text
tier:string
reason:string
```
