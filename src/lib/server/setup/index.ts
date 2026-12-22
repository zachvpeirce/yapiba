/**
 * The steps of first-run setup. Each area says for itself whether its step is done, in
 * `server/setup/<area>.ts`, which exports `step`. A new file is picked up by being there.
 */
import { eq } from 'drizzle-orm';
import type { Db } from '../db/index.ts';
import { automationRule, modelProvider } from '../db/schema.ts';

export type SetupStep = {
	id: string;
	title: string;
	done: boolean;
	/** The screen that does it. Empty when there is nowhere to go. */
	href: string;
	optional: boolean;
};

export type SetupArea = { step(db: Db, ownerId: string): Promise<SetupStep> };

/** A step as shown: it may offer a second way, or a second screen. */
export type ShownStep = SetupStep & { also?: { title: string; href: string } };

/** The order they are shown in, by file name. A name not listed goes last. */
const ORDER = [
	'account',
	'general',
	'messages',
	'matrix',
	'contacts',
	'automations',
	'notifications'
];

const FILES = import.meta.glob<SetupArea>(['./*.ts', '!./index.ts', '!./*.spec.ts'], {
	eager: true
});

/** What stands in for an area until it has a file of its own, which then wins. */
const BUILT_IN: Record<string, SetupArea> = {
	// Nobody gets this far without signing in.
	account: {
		step: async () => ({ id: 'account', title: 'Account', done: true, href: '', optional: false })
	},
	automations: {
		step: async (db, ownerId) => {
			const rules = await db
				.select({ id: automationRule.id })
				.from(automationRule)
				.where(eq(automationRule.ownerId, ownerId))
				.limit(1);
			const models = await db
				.select({ id: modelProvider.id })
				.from(modelProvider)
				.where(eq(modelProvider.ownerId, ownerId))
				.limit(1);
			return {
				id: 'automations',
				title: 'Automations and a model',
				done: rules.length + models.length > 0,
				href: '/settings/agents',
				optional: true
			};
		}
	}
};

const found: Record<string, SetupArea> = {
	...BUILT_IN,
	...Object.fromEntries(Object.entries(FILES).map(([path, area]) => [path.slice(2, -3), area]))
};

const place = (name: string) => (ORDER.includes(name) ? ORDER.indexOf(name) : ORDER.length);

export async function setupSteps(
	db: Db,
	ownerId: string,
	areas: Record<string, SetupArea> = found
): Promise<ShownStep[]> {
	const names = Object.keys(areas).sort((a, b) => place(a) - place(b));
	const steps: ShownStep[] = await Promise.all(names.map((name) => areas[name].step(db, ownerId)));

	// Matrix is the other way to get messages, not one more thing to do.
	const messages = steps.find((step) => step.id === 'messages');
	const matrix = steps.find((step) => step.id === 'matrix');
	const automations = steps.find((step) => step.id === 'automations');
	if (automations) automations.also = { title: 'Rules', href: '/settings/rules' };
	if (!messages || !matrix) return steps;
	messages.done ||= matrix.done;
	messages.also = { title: matrix.title, href: matrix.href };
	return steps.filter((step) => step !== matrix);
}
