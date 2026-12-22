/**
 * How soon their messages since you last answered ask for you, by rules and with no model.
 * Whether you wrote last, and what you have marked, is settled elsewhere (`server/messages.ts`).
 * A closing "thanks" or "ok" still waits: a rule that left them out
 * hid too many messages that did want an answer.
 */
import { isReaction } from '../../rules.ts';
import type { Channel } from '../../types.ts';
import { answers, modelState, type ChatMessage } from './state.ts';
import { urgency } from './urgency.ts';

/**
 * Which rules the app waits by, written beside each decision you make (`reply_decision`). Add
 * one whenever what shows as waiting changes. 1 left sign-offs out.
 */
export const RULES = 2;

export function judge(channel: Channel, messages: ChatMessage[]) {
	const sorted = [...messages].sort((a, b) => +a.at - +b.at);
	const theirs = sorted
		.slice(sorted.findLastIndex(answers) + 1)
		.filter((m) => !m.fromMe && !isReaction(m));
	const last = theirs.at(-1);
	const state = last && modelState({ channel, messages: sorted }, last.at);
	const soon = state ? urgency(state).soon : 'week';
	return { soon: soon === 'week' ? null : soon };
}
