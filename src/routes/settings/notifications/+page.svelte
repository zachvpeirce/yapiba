<script lang="ts">
	import SectionCard from '#lib/SectionCard.svelte';
	import Switch from '#lib/Switch.svelte';
	import type { AlertScope, AlertTone, ReminderKind } from '#lib/alerts.ts';
	import {
		alertPrefs,
		alertState,
		copyPrefsTo,
		disablePush,
		enablePush,
		forgetDevice,
		push,
		pushSupported,
		refreshPush,
		requestBrowserPermission,
		sendTestAlert,
		signOutDevice,
		testPush
	} from '#lib/alerts.svelte.ts';
	import { timeZone } from '#lib/general.ts';
	import { onMount } from 'svelte';

	const TONES: [AlertTone, string, string][] = [
		['gentle', 'Gentle', 'Warm two-note marimba'],
		['chime', 'Chime', 'Crisp bell interval'],
		['pop', 'Pop', 'Minimal single bubble']
	];

	const SCOPES: [AlertScope, string, string][] = [
		['priority', 'Priority only', 'Chats your Priority people rule marks, and time-sensitive'],
		['direct', 'Direct chats', 'All one-to-one contacts (skips groups)'],
		['all', 'All chats', 'Direct messages and group chats']
	];

	const REMINDERS: [ReminderKind, string, string][] = [
		['unsentMessages', 'Scheduled messages that did not go', 'Held, refused or never confirmed'],
		['dueTasks', 'Tasks due today', 'Your own tasks, from 8 in the morning'],
		['snoozes', 'Snoozes ending', 'When a task of yours comes back'],
		['birthdays', 'Birthdays', 'On the day, from 8 in the morning']
	];

	async function toggleBrowser() {
		if (alertPrefs.browser) {
			alertPrefs.browser = false;
			return;
		}
		if (alertState.permission === 'granted') {
			alertPrefs.browser = true;
			return;
		}
		await requestBrowserPermission();
	}

	/** The device whose sign out is waiting for a second tap: it can't be undone. */
	let signingOut = $state<string>();

	const supported = pushSupported();
	onMount(() => void refreshPush());
</script>

<section class="max-w-2xl space-y-4">
	<div class="flex flex-wrap items-start justify-between gap-3">
		<div>
			<h2 class="text-lg font-extrabold tracking-tight">Notifications</h2>
			<p class="mt-1 text-xs leading-relaxed muted">
				Sounds, desktop alerts and tab-title marks while Yapiba is open, and notifications while it
				is closed. Choices are kept for each device.
			</p>
		</div>
		<button type="button" class="btn-primary" onclick={() => sendTestAlert('all')}>
			Send test alert
		</button>
	</div>

	{#if alertState.lastNote}
		<p
			role="status"
			class="rounded-xl border border-blue-500/30 bg-blue-500/8 px-3.5 py-2 text-xs font-semibold text-blue-800 dark:text-blue-200"
		>
			{alertState.lastNote}
		</p>
	{/if}

	<SectionCard title="Delivery">
		<div class="space-y-4">
			<!-- Audible chime -->
			<div class="space-y-2.5">
				<div class="flex items-center justify-between gap-3">
					<div>
						<p class="text-xs font-bold">Audible sound</p>
						<p class="text-[11px] muted">Plays a short chime when a new message arrives.</p>
					</div>
					<Switch
						checked={alertPrefs.sound}
						label="Audible sound"
						onchange={() => (alertPrefs.sound = !alertPrefs.sound)}
					/>
				</div>

				{#if alertPrefs.sound}
					<div class="flex flex-wrap items-center gap-1.5">
						{#each TONES as [tone, label, desc] (tone)}
							<button
								type="button"
								class="toggle !min-h-8 text-xs"
								aria-pressed={alertPrefs.soundTone === tone}
								title={desc}
								onclick={() => {
									alertPrefs.soundTone = tone;
									sendTestAlert('sound');
								}}
							>
								{label}
							</button>
						{/each}
						<button
							type="button"
							class="btn-quiet min-h-8 pr-2.5 pl-2"
							onclick={() => sendTestAlert('sound')}
						>
							<svg aria-hidden="true" viewBox="0 0 24 24" class="ml-0.5 size-3 fill-current">
								<path d="M6 4.5l14 7.5-14 7.5z" />
							</svg>
							<span>Play</span>
						</button>
					</div>
				{/if}
			</div>

			<!-- Tab title alert -->
			<div class="space-y-2.5 border-t border-hairline pt-3.5">
				<div class="flex items-center justify-between gap-3">
					<div>
						<p class="text-xs font-bold">Tab title indicator</p>
						<p class="text-[11px] muted">
							Marks your browser tab when unread messages are waiting.
						</p>
					</div>
					<Switch
						checked={alertPrefs.tabTitle}
						label="Tab title indicator"
						onchange={() => (alertPrefs.tabTitle = !alertPrefs.tabTitle)}
					/>
				</div>

				{#if alertPrefs.tabTitle}
					<div class="flex flex-wrap gap-1.5" role="group" aria-label="Tab title style">
						<button
							type="button"
							class="toggle !min-h-8 text-xs"
							aria-pressed={alertPrefs.tabStyle === 'dot'}
							onclick={() => (alertPrefs.tabStyle = 'dot')}
						>
							Calm dot (● Yapiba)
						</button>
						<button
							type="button"
							class="toggle !min-h-8 text-xs"
							aria-pressed={alertPrefs.tabStyle === 'count'}
							onclick={() => (alertPrefs.tabStyle = 'count')}
						>
							Unread count ((2) Yapiba)
						</button>
					</div>
				{/if}
			</div>

			<!-- Browser desktop notifications -->
			<div class="space-y-2.5 border-t border-hairline pt-3.5">
				<div class="flex items-center justify-between gap-3">
					<div>
						<p class="text-xs font-bold">Browser desktop notifications</p>
						<p class="text-[11px] muted">
							Shows a system notification when Yapiba is in the background. Clicking jumps straight
							to the chat.
						</p>
					</div>
					<Switch
						checked={alertPrefs.browser && alertState.permission === 'granted'}
						label="Browser desktop notifications"
						disabled={alertState.permission === 'unsupported' || alertState.permission === 'denied'}
						onchange={toggleBrowser}
					/>
				</div>

				{#if alertState.permission === 'denied'}
					<p class="text-[11px] font-medium text-amber-700 dark:text-amber-300">
						Notifications are blocked for this site in your browser settings. Allow them there to
						enable desktop alerts.
					</p>
				{:else if alertState.permission === 'unsupported'}
					<p class="text-[11px] muted">
						This browser does not support desktop notifications here (requires localhost or HTTPS).
					</p>
				{:else if alertState.permission === 'default'}
					<button type="button" class="btn !min-h-8" onclick={requestBrowserPermission}>
						Allow browser notifications
					</button>
				{/if}

				{#if (alertPrefs.browser && alertState.permission === 'granted') || push.id}
					<label class="flex cursor-pointer items-center gap-2 text-xs">
						<input type="checkbox" bind:checked={alertPrefs.showPreview} />
						<span>Show message preview in notifications (off shows sender name only)</span>
					</label>
				{/if}
			</div>
		</div>
	</SectionCard>

	<SectionCard
		title="When Yapiba is closed"
		subtitle="New messages, unsent messages, tasks and birthdays"
	>
		<div class="space-y-3">
			{#if push.practice}
				<p class="text-[11px] muted">Practice data never sends notifications.</p>
			{:else}
				<div class="flex items-center justify-between gap-3">
					<div>
						<p class="text-xs font-bold">Notify this device</p>
						<p class="text-[11px] muted">
							Follows the choices on this screen. The message itself shows only with previews on.
						</p>
					</div>
					<Switch
						checked={!!push.id}
						label="Notify this device"
						disabled={push.busy || (!push.id && !supported)}
						onchange={() => (push.id ? disablePush() : enablePush())}
					/>
				</div>
				{#if !supported && !push.id}
					<p class="text-[11px] muted">
						This browser can't receive them here. It needs an https address, and on iPhone or iPad,
						Yapiba added to the Home Screen.
					</p>
				{/if}
			{/if}

			{#if !push.practice}
				<fieldset class="space-y-1.5 border-t border-hairline pt-3">
					<legend class="sr-only">Also notify about</legend>
					<p aria-hidden="true" class="text-xs font-bold">Also notify about</p>
					{#each REMINDERS as [kind, label, desc] (kind)}
						<label class="flex cursor-pointer items-start gap-2 text-xs">
							<input type="checkbox" class="mt-0.5" bind:checked={alertPrefs[kind]} />
							<span>{label} <span class="block text-[11px] muted">{desc}</span></span>
						</label>
					{/each}
					<p class="text-[11px] muted">
						These wait for quiet hours to end. Names and titles show only with previews on.
					</p>
				</fieldset>
			{/if}

			{#if push.note}
				<p role="status" class="text-[11px] font-semibold">{push.note}</p>
			{/if}

			{#if push.devices.length}
				<ul class="divide-y border-t border-hairline divide-hairline" aria-label="Devices">
					{#each push.devices as device (device.id)}
						<li class="flex flex-wrap items-center justify-between gap-2 py-2">
							<div class="min-w-0">
								<p class="truncate text-xs font-bold">
									{device.name || 'Device'}
									{#if device.id === push.id}
										<span class="ml-1 chip bg-blue-600/10 text-blue-700 dark:text-blue-300">
											This device
										</span>
									{/if}
								</p>
								<p class="text-[11px] muted">
									{device.signedIn
										? `Through ${device.service}`
										: 'Signed out. Open Yapiba on it and sign in.'}
								</p>
							</div>
							<div class="flex flex-wrap gap-1.5">
								{#if device.id !== push.id}
									<button type="button" class="btn" onclick={() => copyPrefsTo(device)}>
										Use these choices
									</button>
								{/if}
								<button type="button" class="btn" onclick={() => testPush(device.id)}>Test</button>
								{#if device.id !== push.id && device.canSignOut}
									{#if signingOut === device.id}
										<button
											type="button"
											class="btn-primary"
											onclick={() => {
												signingOut = undefined;
												signOutDevice(device);
											}}
										>
											Confirm sign out
										</button>
										<button type="button" class="btn" onclick={() => (signingOut = undefined)}>
											Cancel
										</button>
									{:else}
										<button type="button" class="btn" onclick={() => (signingOut = device.id)}>
											Sign out
										</button>
									{/if}
								{/if}
								{#if device.id !== push.id}
									<button type="button" class="btn" onclick={() => forgetDevice(device)}>
										Remove
									</button>
								{/if}
							</div>
						</li>
					{/each}
				</ul>
			{/if}
		</div>
	</SectionCard>

	<SectionCard title="What triggers an alert">
		<div class="space-y-3.5">
			<div class="grid gap-1.5 sm:grid-cols-3" role="group" aria-label="Alert scope">
				{#each SCOPES as [scope, label, desc] (scope)}
					<button
						type="button"
						aria-pressed={alertPrefs.scope === scope}
						class={[
							'flex cursor-pointer flex-col items-start gap-0.5 rounded-xl border p-2.5 text-left transition-colors',
							alertPrefs.scope === scope
								? 'border-blue-600 bg-blue-600/8 dark:bg-blue-500/15'
								: 'border-hairline hover:border-blue-500/50'
						]}
						onclick={() => (alertPrefs.scope = scope)}
					>
						<span class="text-xs font-bold">{label}</span>
						<span class="text-[11px] leading-snug muted">{desc}</span>
					</button>
				{/each}
			</div>

			<label class="flex cursor-pointer items-center gap-2 text-xs">
				<input type="checkbox" bind:checked={alertPrefs.includeUnlinked} />
				<span>Also alert for unlinked senders (numbers not saved as a contact)</span>
			</label>

			<div class="space-y-2 border-t border-hairline pt-3">
				<div class="flex items-center justify-between gap-3">
					<div>
						<p class="text-xs font-bold">Quiet hours ({timeZone()})</p>
						<p class="text-[11px] muted">Silences chimes, popups and notifications overnight.</p>
					</div>
					<Switch
						checked={alertPrefs.quietHours}
						label="Quiet hours"
						onchange={() => (alertPrefs.quietHours = !alertPrefs.quietHours)}
					/>
				</div>
				{#if alertPrefs.quietHours}
					<div class="flex flex-wrap items-center gap-2 text-xs">
						<label class="flex items-center gap-1.5">
							<span class="muted">From</span>
							<input type="time" bind:value={alertPrefs.quietStart} class="field !py-1" />
						</label>
						<label class="flex items-center gap-1.5">
							<span class="muted">Until</span>
							<input type="time" bind:value={alertPrefs.quietEnd} class="field !py-1" />
						</label>
					</div>
				{/if}
			</div>
		</div>
	</SectionCard>

	<p class="text-[11px] leading-relaxed muted">
		Chimes play after your first click or key press in the tab (browser rule). Closed-Yapiba
		notifications need an https address and pass through your browser maker's push service,
		encrypted so only your device can read them.
	</p>
</section>
