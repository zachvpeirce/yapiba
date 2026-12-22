<!--
	Send and everything about how: the button says where it will go, in that channel's colour,
	and the arrow beside it picks another channel or number, or a later time. Picking never
	sends. It sits inside the composer's form.
-->
<script lang="ts">
	import { tick } from 'svelte';
	import { isPaused } from '#lib/channels.svelte.ts';
	import ChannelIcon from '#lib/ChannelIcon.svelte';
	import { e164 } from '#lib/handles.ts';
	import { chooseMainNumber, type ChannelChoice } from '#lib/people.ts';
	import { ago } from '#lib/rules.ts';
	import { channelSend } from '#lib/style.ts';
	import type { Conversation, Person } from '#lib/types.ts';

	let {
		target,
		choices,
		who,
		disabled,
		sample = false,
		onpick,
		onlater
	}: {
		target: Conversation;
		choices: ChannelChoice[];
		who?: Person;
		disabled: boolean;
		sample?: boolean;
		onpick: (c: Conversation) => void;
		onlater?: () => void;
	} = $props();

	let open = $state(false);
	let root = $state<HTMLElement>();
	let menu = $state<HTMLElement>();
	let toggle = $state<HTMLButtonElement>();

	async function toggleMenu() {
		open = !open;
		if (open) {
			await tick();
			menu?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
		}
	}

	const off = $derived(isPaused(target.channel));
	// From a chat that cannot be sent in, even one other place is worth offering.
	const several = $derived(choices.reduce((n, c) => n + c.chats.length, 0) > (target.away ? 0 : 1));
	const hasMenu = $derived(several || !!onlater || sample);
	const item =
		'flex min-h-9 pointer-coarse:min-h-11 w-full min-w-0 cursor-pointer items-center gap-2 rounded-lg px-2.5 text-left text-xs font-semibold hover:bg-slate-100 disabled:cursor-default disabled:opacity-50 dark:hover:bg-slate-800';

	function pick(c: Conversation) {
		open = false;
		onpick(c);
	}

	function keydown(event: KeyboardEvent) {
		if (event.key !== 'Escape' || !open) return;
		open = false;
		toggle?.focus();
	}
</script>

<svelte:window
	onkeydown={keydown}
	onpointerdown={(event) => {
		if (open && !root?.contains(event.target as Node)) open = false;
	}}
/>

<div bind:this={root} class="relative flex shrink-0 gap-px text-white">
	<button
		class={[
			'min-h-10 flex-1 cursor-pointer pr-4 pl-3.5 text-xs font-bold shadow-xs transition-[background-color,filter,transform] duration-150 ease-out hover:brightness-110 active:not-disabled:scale-[0.96] disabled:cursor-default disabled:opacity-55 motion-reduce:active:scale-100',
			hasMenu ? 'rounded-l-lg' : 'rounded-lg',
			channelSend(target.channel).solid
		]}
		disabled={disabled || off}
	>
		<ChannelIcon
			channel={target.channel}
			text={off ? `${target.channel} is paused` : `Send on ${target.channel}`}
			bare
		/>
	</button>
	{#if hasMenu}
		<button
			bind:this={toggle}
			type="button"
			class={[
				'inline-flex min-h-10 min-w-9 cursor-pointer items-center justify-center rounded-r-lg px-2 shadow-xs transition-[background-color,filter] duration-200 hover:brightness-110',
				channelSend(target.channel).solid,
				(disabled || off) && 'opacity-85'
			]}
			aria-label="Channel and timing"
			aria-expanded={open}
			onclick={toggleMenu}
		>
			<svg
				aria-hidden="true"
				viewBox="0 0 16 16"
				class={[
					'size-3.5 fill-none stroke-current stroke-[2.2] transition-transform duration-150',
					open && 'rotate-180'
				]}
				stroke-linecap="round"
				stroke-linejoin="round"
			>
				<path d="M4 6.5 8 10.5 12 6.5" />
			</svg>
		</button>
	{/if}

	{#if open}
		<div
			bind:this={menu}
			class="anim-popover absolute right-0 bottom-full z-20 mb-1.5 max-h-[50vh] w-72 max-w-[85vw] overflow-y-auto card p-1.5 text-slate-900 shadow-xl dark:text-slate-100"
		>
			{#if several}
				<p class="px-2.5 py-1 eyebrow">Send on</p>
				<ul aria-label="Send on">
					{#each choices as choice (choice.channel)}
						{#if choice.chats.length === 1}
							<li>
								<button
									type="button"
									class={item}
									aria-pressed={choice.main.id === target.id}
									disabled={isPaused(choice.channel)}
									onclick={() => pick(choice.main)}
								>
									<ChannelIcon channel={choice.channel} text={choice.channel} bare tinted />
									{#if choice.main.id === target.id}
										<svg
											aria-hidden="true"
											viewBox="0 0 16 16"
											class="ml-auto size-3.5 fill-none stroke-current stroke-[2.2] text-blue-600 dark:text-blue-400"
											stroke-linecap="round"
											stroke-linejoin="round"
										>
											<path d="M3.5 8.5 6.5 11.5 12.5 4.5" />
										</svg>
									{/if}
								</button>
							</li>
						{:else}
							<li class="px-2.5 pt-2 text-[11px] font-bold muted">
								<ChannelIcon channel={choice.channel} text={choice.channel} bare tinted />
							</li>
							{#each choice.chats as c (c.id)}
								<li class="flex items-center gap-1 pl-2">
									<button
										type="button"
										class={item}
										aria-pressed={c.id === target.id}
										disabled={isPaused(c.channel)}
										onclick={() => pick(c)}
									>
										<span class="truncate">{c.handle ?? 'Unknown'}</span>
										{#if c.id === choice.main.id}
											<span title="Main number" class="text-amber-500">
												★<span class="sr-only">Main</span>
											</span>
										{/if}
										<span
											class="ml-auto flex shrink-0 items-center text-[11px] font-normal muted tabular-nums"
										>
											{#if c.id === target.id}
												<svg
													aria-hidden="true"
													viewBox="0 0 16 16"
													class="size-3.5 fill-none stroke-current stroke-[2.2] text-blue-600 dark:text-blue-400"
													stroke-linecap="round"
													stroke-linejoin="round"
												>
													<path d="M3.5 8.5 6.5 11.5 12.5 4.5" />
												</svg>
											{:else if c.lastAt}
												{ago(c.lastAt, new Date())}
											{/if}
										</span>
									</button>
									{#if who && c.id !== choice.main.id && e164(c.handle ?? '')}
										<button
											type="button"
											class="btn-quiet min-h-7 shrink-0 pointer-coarse:min-h-10"
											onclick={() => chooseMainNumber(who, c.handle!, c.channel)}
										>
											Make main
										</button>
									{/if}
								</li>
							{/each}
						{/if}
					{/each}
				</ul>
			{/if}
			{#if onlater}
				<button
					type="button"
					class={[item, several && 'mt-1 border-t border-hairline pt-1.5']}
					disabled={disabled || off}
					onclick={() => {
						open = false;
						onlater();
					}}
				>
					Schedule for later…
				</button>
			{:else if sample}
				<button
					type="button"
					class={[item, several && 'mt-1 border-t border-hairline pt-1.5']}
					disabled
				>
					Schedule for later (connect Beeper)
				</button>
			{/if}
		</div>
	{/if}
</div>
