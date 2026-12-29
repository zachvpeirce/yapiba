/**
 * Starter YAML automation blueprints covering Yapiba's Stage 3 nudges
 * and multi-step Local Agent + Decision Model workflows.
 */

export type AutomationBlueprint = {
	id: string;
	name: string;
	category: 'relationships' | 'messages' | 'housekeeping' | 'ai-pipeline';
	summary: string;
	yaml: string;
};

export const AUTOMATION_BLUEPRINTS: AutomationBlueprint[] = [
	{
		id: 'keep-in-touch',
		name: 'Keep in touch',
		category: 'relationships',
		summary: 'Daily 8am · Your days for each tier (max 3/day) → Reach-out task',
		yaml: `# Daily keep-in-touch nudge. Set the days for each tier under byTier.
name: Keep in touch
description: Gently surface contacts you have not talked with in a while.
on:
  kind: contact.quiet
  byTier:
    Inner circle: 14
    Close: 30
    Friend: 60
    Professional: 90
    Acquaintance: 180
  cron: "0 8 * * *"
when:
  excludeDoNotContact: true
limits:
  perDay: 3
  dedupe: per-person-per-month
steps:
  - action: task.create
    taskType: reach-out
    priority: Medium
    title: "Say hi to {{person.firstName}}"
    reason: "Last talked {{context.quietDays}} days ago."
    opener: "Hi {{person.firstName}}, you came to mind. How have things been?"
`
	},
	{
		id: 'birthday-heads-up',
		name: 'Birthday heads-up',
		category: 'relationships',
		summary: 'Daily 8am · Inner circle & Close within 7 days → High-priority reach-out task',
		yaml: `name: Birthday heads-up
description: Surface upcoming birthdays for your closest people a week ahead.
on:
  kind: person.birthday_soon
  days: 7
  cron: "0 8 * * *"
when:
  tiers:
    - Inner circle
    - Close
  excludeDoNotContact: true
limits:
  dedupe: per-person-per-month
steps:
  - action: task.create
    taskType: reach-out
    priority: High
    title: "Wish {{person.firstName}} happy birthday"
    reason: "Birthday in {{context.birthdayInDays}} days."
    opener: "Happy early birthday week, {{person.firstName}}!"
`
	},
	{
		id: 'waiting-follow-up',
		name: 'Follow up on waiting threads',
		category: 'messages',
		summary: 'Daily 8am · Waiting on them 5+ days → Follow-up task',
		yaml: `name: Follow up on waiting threads
description: Catch conversations where you wrote last and 5+ days passed.
on:
  kind: conversation.waiting
  days: 5
  who: them
  cron: "0 8 * * *"
when:
  tiers:
    - Inner circle
    - Close
    - Friend
  conversationKind: direct
  excludeDoNotContact: true
limits:
  dedupe: per-last-sent
steps:
  - action: task.create
    taskType: follow-up
    priority: Medium
    title: "Check back in with {{person.firstName}}"
    reason: "Waiting {{context.waitingDays}} days on {{conversation.channel}}."
    opener: "Hi {{person.firstName}}, circling back in case this got buried."
`
	},
	{
		id: 'priority-people',
		name: 'Priority people',
		category: 'messages',
		summary:
			'On message received · Inner circle & Close → Mark priority for "priority only" alerts',
		yaml: `# "Priority only" alerts notify for chats a rule marks. List your tiers under when.tiers.
name: Priority people
description: Mark new messages from your closest tiers as priority.
on:
  kind: message.received
when:
  tiers:
    - Inner circle
    - Close
  conversationKind: direct
steps:
  - action: conversation.flag
    priority: true
`
	},
	{
		id: 'expire-stale-nudges',
		name: 'Expire 14-day nudges',
		category: 'housekeeping',
		summary: 'Daily 8am · Rule/agent reach-outs & follow-ups older than 14 days → Close gently',
		yaml: `# Prevents a guilt pile from building up
name: Expire 14-day nudges
description: Close automated reach-outs and follow-ups after 14 days so the board stays calm.
on:
  kind: task.expired
  days: 14
  sources:
    - rule
    - agent
  types:
    - reach-out
    - follow-up
  cron: "0 8 * * *"
steps:
  - action: task.close
    status: wont-do
    reason: "Expired after 14 days — will return if still relevant."
`
	},
	{
		id: 'close-reply-on-send',
		name: 'Close reply tasks when I send',
		category: 'messages',
		summary: 'On message sent · Close open reply & follow-up tasks for that person',
		yaml: `name: Close reply tasks when I send
description: Automatically close open reply and follow-up tasks once you answer.
on:
  kind: message.sent
steps:
  - action: task.close
    status: done
    types:
      - reply
      - follow-up
`
	},
	{
		id: 'ai-triage-and-draft',
		name: 'AI triage & draft reply (multi-step)',
		category: 'ai-pipeline',
		summary:
			'Unanswered for 5 minutes · Decision model → branch on urgency → Local drafter → Suggested draft',
		yaml: `# Multi-step conditional pipeline using a Decision Model + Local Drafting Agent.
# Configure local agents with slugs "reply-decider" and "warm-drafter" in Settings -> Agents.
name: AI triage and draft for close contacts
description: Score incoming messages with a decision model, branch on urgency, and prepare a suggested reply.
on:
  kind: message.received
  settle: 5m      # draft once they have been quiet this long and you have not replied
  maxWait: 15m    # but no later than this after their first unanswered message
when:
  tiers:
    - Inner circle
    - Close
  conversationKind: direct
  excludeDoNotContact: true
  excludeAutomated: true
  expr: "!message.fromMe && !message.reaction"
limits:
  dedupe: per-conversation-message
steps:
  - id: decide
    action: decision.ask
    agent: reply-decider          # Uses the questions you defined on this decider in Settings -> Agents

  - action: stop
    if: "steps.decide.needs_reply < 0.65"
    reason: "Decision model scored below reply threshold"

  - action: branch
    cases:
      - if: "steps.decide.how_soon.now >= 0.5"
        steps:
          - action: conversation.flag
            soon: now
          - action: task.create
            taskType: reply
            priority: High
            title: "Reply to {{person.firstName}}"
            reason: "Flagged time-sensitive on {{conversation.channel}}."
            dedupeKey: "reply:{{conversation.id}}"
    else:
      - action: task.create
        taskType: reply
        priority: Medium
        title: "Reply to {{person.firstName}}"
        reason: "New message on {{conversation.channel}}."
        dedupeKey: "reply:{{conversation.id}}"

  - id: draft
    action: agent.run
    agent: warm-drafter
    if: "steps.decide.needs_reply >= 0.75"

  - action: draft.save
    if: "has(steps.draft) && has(steps.draft.text) && size(steps.draft.text) > 0"
    text: "{{steps.draft.text}}"
    why: "Drafted by warm-drafter after reply-decider triage."
`
	}
];
