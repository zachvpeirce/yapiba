<!--
	Focused modal for creating a new task with Title, Description, due presets, priority,
	person, snooze, and assignee without crowding the Tasks header or board.
-->
<script lang="ts">
	import { openCalendar, openNow } from '#lib/datePicker.ts';
	import { AGENTS, ME, assigneeName } from '#lib/agents.ts';
	import { displayName } from '#lib/contact.ts';
	import { dayKey, type Snooze } from '#lib/rules.ts';
	import { addTask, data, setTaskArchived } from '#lib/store.svelte.ts';
	import type { Priority } from '#lib/types.ts';
	import { offerUndo } from '#lib/undo.svelte.ts';

	let {
		open = $bindable(false),
		oncreated
	}: {
		open: boolean;
		oncreated?: (taskId: string) => void;
	} = $props();

	const priorities: Priority[] = ['High', 'Medium', 'Low'];
	const assignees = [ME, ...AGENTS.map((a) => a.id)];

	let dialog = $state<HTMLDialogElement>();
	let titleInput = $state<HTMLInputElement>();

	let title = $state('');
	let description = $state('');
	let personId = $state('');
	let priority = $state<Priority>('Medium');
	let dueOn = $state('');
	let pickingDue = $state(false);
	let remind = $state<Snooze | ''>('');
	let assignee = $state(ME);

	const now = $derived(new Date());
	const duePresets = $derived([
		['Today', dayKey(now)],
		['Tomorrow', dayKey(now, 1)],
		['Next week', dayKey(now, 7)]
	] as const);

	const people = $derived(
		data.people
			.filter((p) => !p.archivedAt)
			.sort((a, b) => displayName(a).localeCompare(displayName(b)))
	);

	function reset() {
		title = '';
		description = '';
		personId = '';
		priority = 'Medium';
		dueOn = '';
		pickingDue = false;
		remind = '';
		assignee = ME;
	}

	$effect(() => {
		if (open) {
			dialog?.showModal();
			queueMicrotask(() => titleInput?.focus());
		} else if (dialog?.open) {
			dialog.close();
		}
	});

	function close() {
		open = false;
	}

	function submit(event: SubmitEvent) {
		event.preventDefault();
		const trimmed = title.trim();
		if (!trimmed) return;
		const id = addTask(trimmed, {
			reason: description.trim() || undefined,
			personId: personId || undefined,
			priority,
			dueOn: dueOn || undefined,
			assignee,
			remind: remind || undefined
		});
		// Archived, not removed: it may be saved by now, and nothing here deletes a task.
		offerUndo(`Task added: ${trimmed}`, () => setTaskArchived(id, true));
		reset();
		close();
		oncreated?.(id);
	}
</script>

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
<dialog
	bind:this={dialog}
	onclose={() => (open = false)}
	onclick={(e) => e.target === dialog && close()}
	aria-label="New task"
	class="anim-dialog m-auto w-[calc(100%-1.5rem)] max-w-lg overflow-hidden card p-0 text-slate-900 shadow-2xl backdrop:bg-slate-950/50 backdrop:backdrop-blur-[2px] dark:text-slate-100"
>
	<form class="flex max-h-[88dvh] flex-col" onsubmit={submit}>
		<header class="flex items-center justify-between border-b border-hairline px-4 py-3">
			<h2 class="text-sm font-extrabold tracking-tight">New task</h2>
			<button type="button" class="btn-quiet !min-h-7 !px-2" aria-label="Close" onclick={close}>
				<span>Close</span>
				<svg
					aria-hidden="true"
					viewBox="0 0 16 16"
					class="size-3.5 fill-none stroke-current stroke-2"
					stroke-linecap="round"
				>
					<path d="M4 4l8 8M12 4l-8 8" />
				</svg>
			</button>
		</header>

		<div class="min-h-0 flex-1 space-y-3.5 overflow-y-auto p-4">
			<!-- Title & Description -->
			<div class="space-y-2.5">
				<label class="block space-y-1">
					<span class="eyebrow">Title</span>
					<input
						bind:this={titleInput}
						bind:value={title}
						maxlength="500"
						class="w-full field font-semibold"
						placeholder="What needs doing?"
						required
					/>
				</label>

				<label class="block space-y-1">
					<span class="eyebrow">Description</span>
					<textarea
						bind:value={description}
						rows="3"
						maxlength="2000"
						class="field-sizing-content max-h-40 w-full resize-none field text-xs leading-relaxed"
						placeholder="Add details, context, or links (optional)…"
						onkeydown={(e) => {
							if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && title.trim()) {
								e.preventDefault();
								e.currentTarget.form?.requestSubmit();
							}
						}}></textarea>
				</label>
			</div>

			<!-- Structured task properties -->
			<div class="space-y-3 card-subtle p-3">
				<div class="grid gap-3 sm:grid-cols-2">
					<div class="space-y-1">
						<span class="eyebrow">Priority</span>
						<div class="grid grid-cols-3 gap-1" role="group" aria-label="Priority">
							{#each priorities as p (p)}
								<button
									type="button"
									class="toggle min-h-7 px-2 text-[11px] pointer-coarse:min-h-10"
									aria-pressed={priority === p}
									onclick={() => (priority = p)}
								>
									{p}
								</button>
							{/each}
						</div>
					</div>

					<label class="block space-y-1">
						<span class="eyebrow">Remind me</span>
						<select bind:value={remind} class="w-full field !py-1" aria-label="Remind me">
							<option value="">Now</option>
							<option value="later">Later today</option>
							<option value="tomorrow">Tomorrow</option>
							<option value="next-week">Next week</option>
						</select>
					</label>
				</div>

				<div class="space-y-1.5">
					<span class="eyebrow">Due</span>
					<div class="flex flex-wrap items-center gap-1.5">
						{#if dueOn || pickingDue}
							<input
								type="date"
								bind:value={dueOn}
								class="min-w-36 flex-1 field !py-1"
								aria-label="Due"
								onclick={openCalendar}
								{@attach pickingDue ? openNow : undefined}
							/>
						{/if}
						{#each duePresets as [label, key] (label)}
							<button
								type="button"
								aria-pressed={dueOn === key}
								class="toggle min-h-7 px-2 text-[11px] pointer-coarse:min-h-9"
								onclick={() => (dueOn = key)}
							>
								{label}
							</button>
						{/each}
						{#if !dueOn}
							<button
								type="button"
								class="toggle min-h-7 px-2 text-[11px] pointer-coarse:min-h-9"
								aria-pressed={pickingDue}
								aria-expanded={pickingDue}
								onclick={() => (pickingDue = !pickingDue)}
							>
								Pick date
							</button>
						{:else}
							<button
								type="button"
								class="btn-quiet min-h-7 px-1.5 text-[11px] pointer-coarse:min-h-9"
								onclick={() => {
									dueOn = '';
									pickingDue = false;
								}}
							>
								Clear
							</button>
						{/if}
					</div>
				</div>

				<div class="grid gap-3 sm:grid-cols-2">
					<label class="block space-y-1">
						<span class="eyebrow">Contact</span>
						<select bind:value={personId} class="w-full field !py-1" aria-label="Contact">
							<option value="">No contact</option>
							{#each people as p (p.id)}
								<option value={p.id}>{displayName(p)}</option>
							{/each}
						</select>
					</label>

					<label class="block space-y-1">
						<span class="eyebrow">Assigned</span>
						<select bind:value={assignee} class="w-full field !py-1" aria-label="Assigned to">
							{#each assignees as a (a)}
								<option value={a}>{assigneeName(a)}</option>
							{/each}
						</select>
					</label>
				</div>
			</div>
		</div>

		<footer
			class="flex items-center justify-between gap-2 border-t border-hairline px-4 py-3 text-[11px] muted"
		>
			<span class="max-sm:hidden">⌘↵ to save</span>
			<div class="ml-auto flex items-center gap-2">
				<button type="button" class="btn-quiet" onclick={close}>Cancel</button>
				<button class="btn-primary" disabled={!title.trim()}>Add task</button>
			</div>
		</footer>
	</form>
</dialog>
