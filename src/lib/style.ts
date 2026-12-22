/** Colour carries meaning. Class names are written out so Tailwind can find them. */
import type { Channel, Priority, TaskType } from './types.ts';
import type { TierColor } from './tiers.ts';

export const TYPE: Record<TaskType, { label: string; chip: string; bar: string; dot: string }> = {
	reply: {
		label: 'Reply',
		chip: 'bg-rose-500/12 text-rose-700 ring-1 ring-inset ring-rose-500/20 dark:bg-rose-500/15 dark:text-rose-300 dark:ring-rose-400/25',
		bar: 'border-l-rose-500',
		dot: 'bg-rose-500'
	},
	'follow-up': {
		label: 'Follow up',
		chip: 'bg-amber-500/15 text-amber-800 ring-1 ring-inset ring-amber-500/25 dark:bg-amber-500/15 dark:text-amber-300 dark:ring-amber-400/25',
		bar: 'border-l-amber-400',
		dot: 'bg-amber-400'
	},
	'reach-out': {
		label: 'Reach out',
		chip: 'bg-emerald-500/12 text-emerald-700 ring-1 ring-inset ring-emerald-500/20 dark:bg-emerald-500/15 dark:text-emerald-300 dark:ring-emerald-400/25',
		bar: 'border-l-emerald-500',
		dot: 'bg-emerald-500'
	},
	identity: {
		label: 'Check',
		chip: 'bg-sky-500/12 text-sky-700 ring-1 ring-inset ring-sky-500/20 dark:bg-sky-500/15 dark:text-sky-300 dark:ring-sky-400/25',
		bar: 'border-l-sky-500',
		dot: 'bg-sky-500'
	},
	own: {
		label: 'Task',
		chip: 'bg-blue-500/12 text-blue-700 ring-1 ring-inset ring-blue-500/20 dark:bg-blue-500/15 dark:text-blue-300 dark:ring-blue-400/25',
		bar: 'border-l-blue-500',
		dot: 'bg-blue-500'
	},
	proposal: {
		label: 'Proposed',
		chip: 'bg-teal-500/12 text-teal-700 ring-1 ring-inset ring-teal-500/25 dark:bg-teal-500/15 dark:text-teal-300 dark:ring-teal-400/25',
		bar: 'border-l-teal-500',
		dot: 'bg-teal-500'
	}
};

export const CHANNEL: Record<string, string> = {
	WhatsApp:
		'bg-emerald-500/12 text-emerald-700 ring-1 ring-inset ring-emerald-500/20 dark:bg-emerald-500/15 dark:text-emerald-300',
	SMS: 'bg-blue-500/12 text-blue-700 ring-1 ring-inset ring-blue-500/20 dark:bg-blue-500/15 dark:text-blue-300',
	'Google Voice':
		'bg-teal-500/12 text-teal-700 ring-1 ring-inset ring-teal-500/20 dark:bg-teal-500/15 dark:text-teal-300',
	Instagram:
		'bg-pink-500/12 text-pink-700 ring-1 ring-inset ring-pink-500/20 dark:bg-pink-500/15 dark:text-pink-300',
	Messenger:
		'bg-indigo-500/12 text-indigo-700 ring-1 ring-inset ring-indigo-500/20 dark:bg-indigo-500/15 dark:text-indigo-300',
	Signal:
		'bg-sky-500/12 text-sky-700 ring-1 ring-inset ring-sky-500/20 dark:bg-sky-500/15 dark:text-sky-300',
	Telegram:
		'bg-cyan-500/12 text-cyan-700 ring-1 ring-inset ring-cyan-500/20 dark:bg-cyan-500/15 dark:text-cyan-300',
	Line: 'bg-lime-500/12 text-lime-800 ring-1 ring-inset ring-lime-500/25 dark:bg-lime-500/15 dark:text-lime-300',
	Email:
		'bg-orange-500/12 text-orange-700 ring-1 ring-inset ring-orange-500/20 dark:bg-orange-500/15 dark:text-orange-300',
	iMessage:
		'bg-blue-500/12 text-blue-700 ring-1 ring-inset ring-blue-500/20 dark:bg-blue-500/15 dark:text-blue-300',
	'Google Messages':
		'bg-blue-500/12 text-blue-700 ring-1 ring-inset ring-blue-500/20 dark:bg-blue-500/15 dark:text-blue-300',
	'Google Chat':
		'bg-emerald-500/12 text-emerald-700 ring-1 ring-inset ring-emerald-500/20 dark:bg-emerald-500/15 dark:text-emerald-300',
	Slack:
		'bg-purple-500/12 text-purple-700 ring-1 ring-inset ring-purple-500/20 dark:bg-purple-500/15 dark:text-purple-300',
	Discord:
		'bg-indigo-500/12 text-indigo-700 ring-1 ring-inset ring-indigo-500/20 dark:bg-indigo-500/15 dark:text-indigo-300',
	LinkedIn:
		'bg-sky-500/12 text-sky-700 ring-1 ring-inset ring-sky-500/20 dark:bg-sky-500/15 dark:text-sky-300',
	X: 'bg-slate-500/12 text-slate-700 ring-1 ring-inset ring-slate-500/25 dark:bg-slate-500/20 dark:text-slate-200'
};

const DEFAULT_CHANNEL_CHIP =
	'bg-slate-500/12 text-slate-700 ring-1 ring-inset ring-slate-500/20 dark:bg-slate-500/15 dark:text-slate-300';

export const channelChip = (channel: Channel) => CHANNEL[channel] ?? DEFAULT_CHANNEL_CHIP;

/** Subtle icon colour when rendering a bare channel glyph. */
export const CHANNEL_TEXT: Record<string, string> = {
	WhatsApp: 'text-emerald-600 dark:text-emerald-400',
	SMS: 'text-blue-600 dark:text-blue-400',
	'Google Voice': 'text-teal-600 dark:text-teal-400',
	Instagram: 'text-pink-600 dark:text-pink-400',
	Messenger: 'text-indigo-600 dark:text-indigo-400',
	Signal: 'text-sky-600 dark:text-sky-400',
	Telegram: 'text-cyan-600 dark:text-cyan-400',
	Line: 'text-lime-700 dark:text-lime-400',
	Email: 'text-orange-600 dark:text-orange-400',
	iMessage: 'text-blue-600 dark:text-blue-400',
	'Google Messages': 'text-blue-600 dark:text-blue-400',
	'Google Chat': 'text-emerald-600 dark:text-emerald-400',
	Slack: 'text-purple-600 dark:text-purple-400',
	Discord: 'text-indigo-600 dark:text-indigo-400',
	LinkedIn: 'text-sky-600 dark:text-sky-400',
	X: 'text-slate-700 dark:text-slate-300'
};

const DEFAULT_CHANNEL_TEXT = 'text-slate-600 dark:text-slate-400';

export const channelText = (channel: Channel) => CHANNEL_TEXT[channel] ?? DEFAULT_CHANNEL_TEXT;

/** The Send button takes the colour of the channel a message will go out on. */
export const SEND: Record<string, { solid: string }> = {
	WhatsApp: { solid: 'bg-green-700' },
	SMS: { solid: 'bg-blue-700' },
	'Google Voice': { solid: 'bg-teal-700' },
	Instagram: { solid: 'bg-pink-700' },
	Messenger: { solid: 'bg-indigo-600' },
	Signal: { solid: 'bg-sky-700' },
	Telegram: { solid: 'bg-cyan-700' },
	Line: { solid: 'bg-lime-700' },
	Email: { solid: 'bg-orange-700' },
	iMessage: { solid: 'bg-blue-700' },
	'Google Messages': { solid: 'bg-blue-700' },
	'Google Chat': { solid: 'bg-emerald-700' },
	Slack: { solid: 'bg-purple-700' },
	Discord: { solid: 'bg-indigo-700' },
	LinkedIn: { solid: 'bg-sky-700' },
	X: { solid: 'bg-slate-800' }
};

const DEFAULT_SEND = { solid: 'bg-slate-700' };

export const channelSend = (channel: Channel) => SEND[channel] ?? DEFAULT_SEND;

export const TIER: Record<TierColor, string> = {
	rose: 'text-rose-600 dark:text-rose-400',
	amber: 'text-amber-700 dark:text-amber-400',
	emerald: 'text-emerald-600 dark:text-emerald-400',
	teal: 'text-teal-600 dark:text-teal-400',
	sky: 'text-sky-600 dark:text-sky-400',
	blue: 'text-blue-600 dark:text-blue-400',
	violet: 'text-violet-600 dark:text-violet-400',
	slate: 'text-slate-500 dark:text-slate-400'
};

export const TIER_DOT: Record<TierColor, string> = {
	rose: 'bg-rose-500',
	amber: 'bg-amber-500',
	emerald: 'bg-emerald-500',
	teal: 'bg-teal-500',
	sky: 'bg-sky-500',
	blue: 'bg-blue-500',
	violet: 'bg-violet-500',
	slate: 'bg-slate-400'
};

export const PRIORITY: Record<Priority, string> = {
	High: 'bg-rose-500/12 text-rose-700 ring-1 ring-inset ring-rose-500/20 dark:bg-rose-500/15 dark:text-rose-300',
	Medium: 'bg-slate-500/10 text-slate-600 dark:bg-slate-500/15 dark:text-slate-300',
	Low: 'text-slate-500 dark:text-slate-400'
};

/** Distinct semantic chips so AI suggested replies and agent assignment never blur together. */
export const DRAFT_CHIP =
	'bg-teal-500/12 text-teal-700 ring-1 ring-inset ring-teal-500/25 dark:bg-teal-500/15 dark:text-teal-300';
export const AGENT_CHIP =
	'bg-sky-500/12 text-sky-700 ring-1 ring-inset ring-sky-500/25 dark:bg-sky-500/15 dark:text-sky-300';

const AVATARS = [
	'bg-teal-600',
	'bg-rose-600',
	'bg-emerald-600',
	'bg-blue-600',
	'bg-orange-600',
	'bg-amber-600',
	'bg-cyan-700'
];

/** The same name always gets the same colour. */
export function avatarColor(name: string): string {
	const sum = [...name].reduce((total, c) => total + c.charCodeAt(0), 0);
	return AVATARS[sum % AVATARS.length];
}
