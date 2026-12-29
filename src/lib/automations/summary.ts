/**
 * Generates calm, scannable one-line plain-English summaries of YAML automations.
 */
import {
	triggersOf,
	type AutomationConfig,
	type AutomationStep,
	type AutomationTrigger
} from './schema.ts';

function describeTrigger(t: AutomationTrigger): string {
	switch (t.kind) {
		case 'message.received':
			return t.settle ? `On new message, after ${t.settle} quiet` : 'On new message';
		case 'message.sent':
			return 'When you send';
		case 'conversation.unlinked':
			return 'On unlinked sender';
		case 'person.created':
			return 'When contact added';
		case 'person.updated':
			return 'When contact updated';
		case 'task.created':
			return 'When task added';
		case 'task.status_changed':
			if (t.to?.length && t.to.every((s) => s === 'doing')) {
				return 'Never runs: there is no Doing status now';
			}
			return t.to?.length
				? `When task moves to ${t.to.filter((s) => s !== 'doing').join('/')}`
				: 'When task status changes';
		case 'task.snooze_expired':
			return 'When snooze wakes';
		case 'schedule.cron':
			return `Schedule (${t.cron})`;
		case 'contact.quiet':
			return t.byTier || t.useTierDefault ? 'Quiet past its tier’s days' : `Quiet ${t.days}+ days`;
		case 'conversation.waiting':
			return t.who === 'them' ? `Waiting on them ${t.days}+d` : `Unanswered ${t.days}+d`;
		case 'conversation.active':
			return `Chats active in the last ${t.hours}h`;
		case 'person.birthday_soon':
			return `Birthday within ${t.days}d`;
		case 'task.expired':
			return `Nudges older than ${t.days}d`;
	}
}

function collectActionLabels(steps: AutomationStep[], out: string[] = []): string[] {
	for (const s of steps) {
		switch (s.action) {
			case 'decision.ask':
				out.push(`decide (${s.agent})`);
				break;
			case 'agent.run':
				out.push(`run ${s.agent}`);
				break;
			case 'task.create':
				out.push(`${s.priority.toLowerCase()} ${s.taskType} task`);
				break;
			case 'task.close':
				out.push(`close tasks`);
				break;
			case 'task.snooze':
				out.push(`snooze task`);
				break;
			case 'task.unsnooze':
				out.push(`wake task`);
				break;
			case 'task.update':
				out.push(`update task`);
				break;
			case 'person.update':
				out.push(`update contact`);
				break;
			case 'person.note':
				out.push(`add note`);
				break;
			case 'proposal.create':
				out.push(`propose ${s.kind}`);
				break;
			case 'draft.save':
				out.push(`save draft`);
				break;
			case 'conversation.flag':
				out.push(s.priority ? 'mark priority' : s.soon ? `flag ${s.soon}` : 'flag chat');
				break;
			case 'message.send':
				out.push(`send message`);
				break;
			case 'message.schedule':
				out.push(`schedule message`);
				break;
			case 'message.react':
				out.push(`react ${s.reaction}`);
				break;
			case 'branch':
				for (const c of s.cases) collectActionLabels(c.steps, out);
				if (s.else) collectActionLabels(s.else, out);
				break;
			case 'stop':
			case 'set':
				break;
		}
	}
	return out;
}

/** One-line plain-English summary for a rule card. */
export function summarizeAutomation(config: AutomationConfig): string {
	const triggers = triggersOf(config).map(describeTrigger).join(' / ');
	const scopeParts: string[] = [];
	if (config.when.tiers?.length) scopeParts.push(config.when.tiers.join(', '));
	if (config.when.channels?.length) scopeParts.push(config.when.channels.join(', '));
	if (config.limits?.perDay) scopeParts.push(`max ${config.limits.perDay}/day`);
	const scope = scopeParts.length ? ` · ${scopeParts.join(' · ')}` : '';

	const actions = [...new Set(collectActionLabels(config.steps))];
	const pipeline =
		actions.length <= 3
			? actions.join(' → ')
			: `${actions.slice(0, 2).join(' → ')} → +${actions.length - 2} more`;

	return `${triggers}${scope} → ${pipeline || `${config.steps.length} step(s)`}`;
}
