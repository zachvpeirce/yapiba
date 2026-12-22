<script lang="ts">
	import { tick, untrack } from 'svelte';
	import { afterNavigate, goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { clock } from '#lib/clock.svelte.ts';
	import AddTask from '#lib/AddTask.svelte';
	import ChannelIcon from '#lib/ChannelIcon.svelte';
	import ChosenFile from '#lib/ChosenFile.svelte';
	import ContextPeek from '#lib/ContextPeek.svelte';
	import EmojiPicker from '#lib/EmojiPicker.svelte';
	import EmojiSuggest from '#lib/EmojiSuggest.svelte';
	import GroupHeader from '#lib/GroupHeader.svelte';
	import GroupPicker from '#lib/GroupPicker.svelte';
	import LinkPrompt from '#lib/LinkPrompt.svelte';
	import MessageBubble from '#lib/MessageBubble.svelte';
	import OutgoingBubble from '#lib/OutgoingBubble.svelte';
	import { dropPending, pendingOn, setPending, type Pending } from '#lib/pending.svelte.ts';
	import PersonHeader from '#lib/PersonHeader.svelte';
	import QuoteBlock from '#lib/QuoteBlock.svelte';
	import RichText from '#lib/RichText.svelte';
	import RuleOrigin from '#lib/RuleOrigin.svelte';
	import ScheduleBox from '#lib/ScheduleBox.svelte';
	import SendMenu from '#lib/SendMenu.svelte';
	import SoloHeader from '#lib/SoloHeader.svelte';
	import SourceLines from '#lib/SourceLines.svelte';
	import StatusMark from '#lib/StatusMark.svelte';
	import TaskPanel from '#lib/TaskPanel.svelte';
	import VoiceRecorder from '#lib/VoiceRecorder.svelte';
	import type { VoiceFile } from '#lib/voice.ts';
	import { isPaused } from '#lib/channels.svelte.ts';
	import { replyChat } from '#lib/replyChat.ts';
	import { displayName } from '#lib/contact.ts';
	import { closeShortcode, findTrigger, insert, search, type Emoji } from '#lib/emoji.ts';
	import { loadEmoji } from '#lib/emojiData.ts';
	import { MAX_FILE } from '#lib/files.ts';
	import type { ChatPage, Outgoing } from '#lib/inbox.ts';
	import { groupHref } from '#lib/links.ts';
	import {
		askAgain,
		askCancelSend,
		askChat,
		askClearSend,
		askReact,
		askReschedule,
		askRestoreSend,
		askSchedule,
		askSend,
		askSendWaiting,
		askUpload,
		fresh,
		outboxFileUrl
	} from '#lib/messages.svelte.ts';
	import {
		channelChoices,
		LIVE_MESSAGE_LIMIT,
		mergeMessages,
		timeline,
		trimMessageWindow,
		unseenSends
	} from '#lib/people.ts';
	import { placeFor } from '#lib/place.ts';
	import { dayText, dueState, dueText, offersNever } from '#lib/rules.ts';
	import { findTier } from '#lib/tiers.ts';
	import {
		answered,
		clearUnsent,
		data,
		expectReplies,
		hasDraft,
		isUnanswered,
		isUnread,
		markRead,
		neverReplies,
		person,
		releaseUnread,
		seen,
		send,
		setNeverReplies,
		setStatus,
		setUnsent,
		skipReply,
		unsent
	} from '#lib/store.svelte.ts';
	import { DUE } from '#lib/style.ts';
	import { sync } from '#lib/sync.svelte.ts';
	import { activeContactTasks } from '#lib/taskSignals.ts';
	import { supportsReactions, supportsReplies } from '#lib/channels.ts';
	import {
		type Channel,
		type Conversation,
		type Message,
		type Quote,
		type Task
	} from '#lib/types.ts';
	import { offerUndo } from '#lib/undo.svelte.ts';

	releaseUnread();

	let { id = '', groupId }: { id?: string; groupId?: string } = $props();

	const who = $derived(groupId ? undefined : person(id));
	const single = $derived(groupId ?? (who ? undefined : id));

	const asked = page.url.searchParams.get('chat') ?? '';
	const screen = untrack(() => groupId ?? id);
	// A link to a message starts afresh, not where you last were.
	const before = page.url.searchParams.has('message') ? undefined : placeFor(screen).chat;

	const now = $derived(clock.now);

	let filter = $state<'all' | Channel>(before?.filter ?? 'all');
	const kept = untrack(() => unsent[screen]);
	let picked = $state(kept?.conversationId ?? before?.picked ?? untrack(() => groupId) ?? asked);
	let text = $state(kept?.text ?? '');
	let file = $state.raw<VoiceFile | undefined>(kept?.file);
	let chooser = $state<HTMLInputElement>();
	let scroller = $state<HTMLElement>();
	let box = $state<HTMLTextAreaElement>();

	// Compact header states: progressive disclosure for tasks, add-task, context peek, and emoji picker
	let addingTask = $state(false);
	let expandAllTasks = $state(false);
	let openTaskId = $state<string | null>(null);
	let showEmojiPicker = $state(false);
	let draggingFile = $state(false);
	let highlightedId = $state<string | null>(null);
	let scrolledUp = $state(false);
	let composerWash = $state(false);
	let composerWashTimer: ReturnType<typeof setTimeout> | undefined;
	let freshSentIds = $state<string[]>([]);
	let completingTaskIds = $state<string[]>([]);
	let peekOpen = $state(
		typeof localStorage === 'undefined' ? true : localStorage.getItem('yap:context-peek') !== '0'
	);

	function flashComposer() {
		composerWash = false;
		clearTimeout(composerWashTimer);
		requestAnimationFrame(() => {
			composerWash = true;
			composerWashTimer = setTimeout(() => (composerWash = false), 700);
		});
	}

	function markFreshSent(msgId: string) {
		freshSentIds = [...freshSentIds, msgId];
		setTimeout(() => {
			freshSentIds = freshSentIds.filter((x) => x !== msgId);
		}, 600);
	}

	function togglePeek() {
		peekOpen = !peekOpen;
		try {
			localStorage.setItem('yap:context-peek', peekOpen ? '1' : '0');
		} catch {
			// Ignore storage restrictions.
		}
	}

	// ":smi" in the reply box offers emoji, as in Slack.
	let emojiIndex = $state.raw<Emoji[]>([]);
	let caret = $state(0);
	let emojiActive = $state(0);
	let emojiClosed = $state<number>();
	const trigger = $derived(findTrigger(text, caret));
	const emojiChoices = $derived(
		trigger && trigger.start !== emojiClosed ? search(emojiIndex, trigger.query) : []
	);
	$effect(() => {
		if (trigger && !emojiIndex.length)
			loadEmoji().then(
				(loaded) => (emojiIndex = loaded),
				() => {}
			);
	});

	let shown = $state.raw<ChatPage | undefined>(before?.shown);
	let failed = $state(false);
	let loadingOlder = $state(false);
	let asking = 0;

	const question = () => {
		if (single) return { conversation: single };
		const only = shown?.conversations
			.filter((c) => c.kind === 'direct' && c.channel === filter)
			.map((c) => c.id);
		return { person: id, only: filter === 'all' ? undefined : only };
	};

	async function load(again = false) {
		const mine = ++asking;
		try {
			const got = await askChat(untrack(question));
			if (mine !== asking) return;
			seen(got.conversations);
			const had = again ? untrack(() => shown) : undefined;
			const gap = got.older && had?.messages.length && got.messages[0].at > had.messages.at(-1)!.at;
			const follow = !again || nearEnd();
			if (had && !gap) {
				const merged = mergeMessages(had.messages, got.messages);
				const windowed = follow
					? trimMessageWindow(merged, had.older)
					: { messages: merged, older: had.older };
				shown = { ...got, older: windowed.older, messages: windowed.messages };
			} else {
				shown = got;
			}
			failed = false;
			if (follow) await toEnd();
		} catch {
			if (mine === asking) failed = true;
		}
	}

	async function loadOlder() {
		const first = shown?.messages[0];
		if (!shown?.older || !first || loadingOlder) return;
		loadingOlder = true;
		const mine = asking;
		try {
			const got = await askChat({ ...question(), before: { at: first.at, id: first.id } });
			if (mine !== asking) return;
			const from = scroller ? scroller.scrollHeight - scroller.scrollTop : 0;
			shown = { ...shown, older: got.older, messages: mergeMessages(got.messages, shown.messages) };
			await tick();
			if (scroller) scroller.scrollTop = scroller.scrollHeight - from;
		} catch {
			failed = true;
		} finally {
			loadingOlder = false;
		}
	}

	const nearEnd = () =>
		!scroller || scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 80;

	async function toEnd(smooth = false) {
		if (shown && shown.messages.length > LIVE_MESSAGE_LIMIT) {
			const windowed = trimMessageWindow(shown.messages, shown.older);
			shown = { ...shown, older: windowed.older, messages: windowed.messages };
		}
		await tick();
		if (scroller) {
			if (smooth) {
				const reduced =
					typeof matchMedia !== 'undefined' &&
					matchMedia('(prefers-reduced-motion: reduce)').matches;
				scroller.scrollTo({
					top: scroller.scrollHeight,
					behavior: reduced ? 'auto' : 'smooth'
				});
			} else {
				scroller.scrollTop = scroller.scrollHeight;
			}
			scrolledUp = false;
		}
	}

	let returning = !!before;
	$effect(() => {
		void filter;
		untrack(() => {
			if (returning && scroller) scroller.scrollTop = before?.top ?? scroller.scrollHeight;
			load(returning);
			returning = false;
		});
	});

	// The keyboard opening, or a growing reply box, shortens the list. A browser keeps the top
	// line still, which would hide the newest messages: keep the bottom line still instead.
	$effect(() => {
		const list = scroller;
		if (!list) return;
		let height = list.clientHeight;
		const resized = new ResizeObserver(() => {
			const lost = height - list.clientHeight;
			height = list.clientHeight;
			// Growing at the very end, the browser has already moved the list itself.
			if (lost > 0 || list.scrollHeight - list.scrollTop - list.clientHeight > 1) {
				list.scrollTop += lost;
			}
		});
		resized.observe(list);
		return () => resized.disconnect();
	});

	let top = before?.top;
	function scrolled() {
		if (!scroller) return;
		markStuck();
		const distFromBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
		scrolledUp = distFromBottom > 220;
		top = nearEnd() ? undefined : scroller.scrollTop;
		if (scroller.scrollTop < 200) loadOlder();
	}
	$effect(() => () => {
		if (shown) placeFor(screen).chat = { shown, filter, picked, top };
	});
	$effect(() => {
		if (fresh.tick) untrack(() => shown && load(true));
	});

	const conversations = $derived(shown?.conversations ?? []);
	const byId = $derived(new Map(conversations.map((c) => [c.id, c])));
	const group = $derived(conversations.find((c) => c.id === single && c.kind === 'group'));
	const solo = $derived(conversations.find((c) => c.id === single && c.kind === 'direct'));
	const direct = $derived(conversations.filter((c) => c.kind === 'direct'));
	const groups = $derived(single ? [] : conversations.filter((c) => c.kind === 'group'));
	let showGroups = $state(false);

	$effect(() => {
		if (!groupId && byId.get(asked)?.kind === 'group') {
			goto(`${resolve('/group/[id]', { id: asked })}${page.url.search}`, { replaceState: true });
		}
		const linked = solo && person(solo.participantIds[0]);
		if (solo && linked) {
			// With the rest of the address, so a linked message is still found.
			goto(
				`${resolve('/thread/[id]', { id: linked.id })}${page.url.search || `?chat=${encodeURIComponent(solo.id)}`}`,
				{
					replaceState: true
				}
			);
		}
	});

	const messages = $derived(
		mergeMessages(
			shown?.messages ?? [],
			data.sent.filter((m) => {
				const c = byId.get(m.conversationId);
				if (!c) return false;
				if (filter !== 'all') return c.kind === 'direct' && c.channel === filter;
				return !!single || c.kind === 'direct';
			})
		)
	);
	const items = $derived(timeline(messages, filter === 'all' ? groups : [], !!shown?.older));
	const fromPeople = $derived(page.url.pathname.startsWith(resolve('/people')));

	const targets = $derived(group ? [group] : solo ? [solo] : direct);
	// A draft stays on its channel: only the owner moves it.
	const target = $derived(replyChat(targets, picked, !!(text || file)) ?? group);

	const choices = $derived(
		channelChoices(
			direct.filter((c) => !c.away),
			who
		)
	);
	const choiceOf = (c: Conversation) => choices.find((x) => x.channel === c.channel);
	const otherNumber = (c: Conversation) => {
		const choice = c.kind === 'direct' ? choiceOf(c) : undefined;
		return choice && choice.main.id !== c.id ? (c.handle ?? 'another number') : undefined;
	};
	function replyIn(c: Conversation) {
		picked = c.id;
		box?.focus();
	}

	const inView = $derived(
		targets.filter((c) => single || filter === 'all' || c.channel === filter)
	);
	const waiting = $derived(inView.filter(isUnanswered));
	const never = $derived(inView.length > 0 && inView.every(neverReplies));

	function neverAgain() {
		const chat = inView[0];
		setNeverReplies(chat, true);
		offerUndo(who ? `No replies expected for ${displayName(who)}` : 'No replies expected', () =>
			setNeverReplies(chat, false)
		);
	}

	// A draft pins the chat it is in. So does an old chat giving way to another, or the first
	// keystroke would go back to it.
	$effect(() => {
		const gaveWay = targets.find((c) => c.id === picked)?.away;
		if ((text || file || gaveWay) && target) picked = target.id;
	});

	$effect(() => {
		if (!shown) return;
		if ((text.trim() || file) && target) {
			setUnsent(screen, { conversationId: target.id, text, file });
		} else clearUnsent(screen);
	});

	const drafts = $derived(
		data.drafts.filter((d) => {
			const c = byId.get(d.conversationId);
			if (!c) return false;
			if (filter !== 'all') return c.kind === 'direct' && c.channel === filter;
			return !!single || c.kind === 'direct';
		})
	);

	// Active tasks sorted by urgency so the most important one surfaces cleanly.
	const tasks = $derived(who ? activeContactTasks(data.tasks, data.people, who.id, now) : []);
	const visibleTasks = $derived(expandAllTasks ? tasks : tasks.slice(0, 1));
	const hiddenTaskCount = $derived(Math.max(0, tasks.length - visibleTasks.length));
	const openerTask = $derived(tasks.find((t) => t.opener));

	function fill(words: string) {
		text = words;
		box?.focus();
		flashComposer();
	}

	function useDraft(draft: (typeof drafts)[number]) {
		picked = draft.conversationId;
		if (draft.id) {
			data.drafts = data.drafts.filter((d) => d !== draft);
			void fetch(`/api/drafts/${draft.id}`, {
				method: 'PATCH',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ status: 'used' })
			});
		}
		fill(draft.text);
	}

	function dismissDraft(removed: (typeof drafts)[number]) {
		const idx = data.drafts.indexOf(removed);
		if (idx >= 0) data.drafts = data.drafts.filter((d) => d !== removed);
		if (removed.id) {
			void fetch(`/api/drafts/${removed.id}`, {
				method: 'PATCH',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ status: 'dismissed' })
			});
		}
		offerUndo('Dismissed suggested reply', () => {
			if (idx >= 0) {
				const at = Math.min(idx, data.drafts.length);
				data.drafts = [...data.drafts.slice(0, at), removed, ...data.drafts.slice(at)];
			}
			if (removed.id) {
				void fetch(`/api/drafts/${removed.id}`, {
					method: 'PATCH',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ status: 'pending' })
				});
			}
		});
	}

	// The task stays; only its suggested wording goes.
	function dismissOpener(id: string, words: string) {
		const set = (value: string | undefined) => {
			const found = data.tasks.find((t) => t.id === id);
			if (found) found.opener = value;
		};
		set(undefined);
		offerUndo('Dismissed suggested reply', () => set(words));
	}

	function quickComplete(task: Task, event: MouseEvent) {
		event.stopPropagation();
		const id = task.id;
		if (completingTaskIds.includes(id)) return;
		const beforeState = { status: task.status, snoozedUntil: task.snoozedUntil };
		const title = task.title;
		const reduced =
			typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
		const finishNow = () => {
			completingTaskIds = completingTaskIds.filter((x) => x !== id);
			setStatus(id, 'done');
			offerUndo(
				`Done: ${title}`,
				() => {
					const found = data.tasks.find((t) => t.id === id);
					if (found) Object.assign(found, beforeState);
				},
				{ tone: 'done' }
			);
		};
		if (reduced) {
			finishNow();
		} else {
			completingTaskIds = [...completingTaskIds, id];
			setTimeout(finishNow, 220);
		}
	}

	$effect(() => {
		const onScreen = new Set(
			items.flatMap((i) => (i.kind === 'message' ? [i.message.conversationId] : []))
		);
		const read = conversations.filter((c) => onScreen.has(c.id));
		untrack(() => markRead(read));
	});

	const dayOf = (at: Date) => dayText(at, now);

	/**
	 * The timeline cut into runs, one per day and per channel switch. Each run has its own header,
	 * which stays at the top while you scroll through it and is pushed away by the next one.
	 */
	const runs = $derived.by(() => {
		const found: {
			key: string;
			newDay: boolean;
			newChannel: boolean;
			entries: { item: (typeof items)[number]; at: number }[];
		}[] = [];
		const seen = new Map<string, number>();
		for (const [index, item] of items.entries()) {
			const prev = items[index - 1];
			const newDay = !prev || dayOf(prev.at) !== dayOf(item.at);
			const newChannel =
				item.kind === 'message' &&
				(prev?.kind !== 'message' || prev.message.conversationId !== item.message.conversationId);
			if (newDay || newChannel) {
				// Counted rather than keyed by first message, so loading earlier ones keeps the run.
				const name = `${dayOf(item.at)} ${item.kind === 'message' ? item.message.conversationId : item.conversation.id}`;
				const n = seen.get(name) ?? 0;
				seen.set(name, n + 1);
				found.push({ key: `${name} ${n}`, newDay, newChannel, entries: [] });
			}
			found.at(-1)!.entries.push({ item, at: index });
		}
		return found;
	});

	/** A header at the top names its day, even when the day began further up. */
	function markStuck() {
		if (!scroller) return;
		const edge = scroller.getBoundingClientRect().top;
		for (const header of scroller.querySelectorAll('[data-run-header]')) {
			header.toggleAttribute('data-stuck', header.getBoundingClientRect().top - edge < 1);
		}
	}

	$effect(() => {
		void runs;
		tick().then(markStuck);
	});
	const senderName = (senderId: string, name?: string) => {
		const sender = person(senderId);
		return sender ? (sender.name.given ?? displayName(sender)) : name;
	};

	const GROUP_WINDOW_MS = 5 * 60_000;
	function sameGroup(a: (typeof items)[number] | undefined, b: (typeof items)[number] | undefined) {
		if (!a || !b || a.kind !== 'message' || b.kind !== 'message') return false;
		if (a.message.reaction || b.message.reaction) return false;
		return (
			a.message.conversationId === b.message.conversationId &&
			a.message.senderId === b.message.senderId &&
			dayOf(a.at) === dayOf(b.at) &&
			Math.abs(b.at.getTime() - a.at.getTime()) <= GROUP_WINDOW_MS
		);
	}

	function show(value: 'all' | Channel) {
		filter = value;
		if (!text && !file) picked = choices.find((c) => c.channel === value)?.main.id ?? '';
	}

	function showSent(to: string) {
		if (!single && filter !== 'all' && filter !== byId.get(to)?.channel) filter = 'all';
	}

	function keydown(event: KeyboardEvent) {
		if (emojiChoices.length && !event.isComposing) {
			const last = emojiChoices.length - 1;
			if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
				event.preventDefault();
				const step = event.key === 'ArrowDown' ? 1 : -1;
				emojiActive =
					emojiActive + step < 0 ? last : emojiActive + step > last ? 0 : emojiActive + step;
				return;
			}
			if ((event.key === 'Enter' && !event.shiftKey) || event.key === 'Tab') {
				event.preventDefault();
				pickEmoji(emojiChoices[Math.min(emojiActive, last)]);
				return;
			}
			if (event.key === 'Escape') {
				event.preventDefault();
				emojiClosed = trigger?.start;
				return;
			}
		}
		if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
		event.preventDefault();
		box?.form?.requestSubmit();
	}

	function track() {
		caret = box?.selectionStart ?? 0;
	}

	function typed(event: Event) {
		track();
		emojiActive = 0;
		if (!(event as InputEvent).inputType?.startsWith('insert') || !box) return;
		const edit = closeShortcode(emojiIndex, box.value, caret);
		if (edit) setBox(edit.text, edit.caret);
	}

	function pickEmoji(emoji: Emoji) {
		if (!trigger) return;
		const edit = insert(text, caret, trigger, emoji);
		setBox(edit.text, edit.caret);
		box?.focus();
	}

	function insertCharAtCaret(char: string) {
		const start = box?.selectionStart ?? text.length;
		const end = box?.selectionEnd ?? start;
		const next = `${text.slice(0, start)}${char}${text.slice(end)}`;
		showEmojiPicker = false;
		setBox(next, start + char.length);
		box?.focus();
	}

	async function setBox(words: string, at: number) {
		text = words;
		caret = at;
		await tick();
		box?.setSelectionRange(at, at);
	}

	const outgoing = $derived(unseenSends(shown?.outgoing ?? [], shown?.messages ?? []));
	// The server may list one before it has answered for it.
	const pending = $derived(
		pendingOn(screen).filter((p) => byId.has(p.to) && !shown?.outgoing?.some((o) => o.id === p.id))
	);
	const canAttach = $derived(sync.canSend && !sync.sample);
	/** Why the recording in the box cannot go as things stand. */
	const voiceHeld = $derived(
		!file?.voice || !target
			? ''
			: !target.voiceSeconds
				? `${target.channel} cannot take a voice message. Pick another channel, or remove it.`
				: file.voice.seconds > target.voiceSeconds + 1
					? `That is too long for ${target.channel}. Pick another channel, or record a shorter one.`
					: text.trim()
						? 'A voice message goes on its own. Remove it or the words.'
						: ''
	);

	function attach(chosen: File | undefined) {
		if (!chosen || !canAttach) return;
		if (chosen.size > MAX_FILE) {
			sendProblem = 'That file is over 25 MB. Send it from your usual app.';
		} else if (!chosen.size) sendProblem = 'That file is empty.';
		else {
			file = chosen;
			sendProblem = '';
		}
		box?.focus();
	}

	function paste(event: ClipboardEvent) {
		const pasted = event.clipboardData?.files[0];
		if (!pasted || !canAttach) return;
		event.preventDefault();
		attach(pasted);
	}

	function dropFile(event: DragEvent) {
		if (!canAttach) return;
		event.preventDefault();
		draggingFile = false;
		const dropped = event.dataTransfer?.files[0];
		if (dropped) attach(dropped);
	}

	/** Over the header and the panel too, so a file dropped there attaches, not opens. */
	function overFiles(event: DragEvent) {
		if (canAttach && event.dataTransfer?.types.includes('Files')) {
			event.preventDefault();
			draggingFile = true;
		}
	}

	function leaveFiles(event: DragEvent) {
		if (event.currentTarget === event.target) draggingFile = false;
	}

	let sending = $state(false);
	let sendProblem = $state('');
	let attempt: { id: string; to: string; text: string; file?: File } | undefined;

	let replying = $state.raw<Message>();
	const replyId = () => replying?.id ?? '';

	$effect(() => {
		if (replying && target && target.id !== replying.conversationId) replying = undefined;
	});

	const canTalk = $derived(sync.canSend || sync.sample);
	const channelOf = (m: Message) => byId.get(m.conversationId)?.channel;
	const canReplyTo = (m: Message) =>
		canTalk &&
		!m.deleted &&
		!m.reaction &&
		supportsReplies(channelOf(m)) &&
		!byId.get(m.conversationId)?.away &&
		!isPaused(channelOf(m));
	const canReactTo = (m: Message) =>
		canTalk &&
		!m.deleted &&
		!m.reaction &&
		supportsReactions(channelOf(m)) &&
		!byId.get(m.conversationId)?.away &&
		!isPaused(channelOf(m));

	function replyTo(m: Message) {
		replying = m;
		picked = m.conversationId;
		box?.focus();
	}

	function quoteOf(m: Message): Quote {
		const sender = m.senderId === 'me' ? undefined : senderName(m.senderId, m.senderName);
		return {
			id: m.id,
			mine: m.senderId === 'me',
			senderId: m.senderId,
			...(sender && { senderName: sender }),
			text: (m.text || (m.attachments?.length ? 'Attachment' : '')).slice(0, 200),
			...(m.deleted && { deleted: true })
		};
	}

	let practice = $state<Record<string, string[]>>({});
	let reactProblem = $state('');

	async function react(m: Message, key: string, on: boolean) {
		reactProblem = '';
		if (sync.sample) {
			const had = practice[`${m.conversationId}\n${m.id}`] ?? m.myReactions ?? [];
			practice[`${m.conversationId}\n${m.id}`] = on ? [...had, key] : had.filter((k) => k !== key);
			return;
		}
		try {
			const { refused } = await askReact(m.conversationId, m.id, key, on);
			if (refused) reactProblem = refused;
			await load(true);
		} catch {
			reactProblem = 'No answer from Yapiba. Try the reaction again.';
		}
	}

	function shownWith(m: Message): Message {
		const mine = practice[`${m.conversationId}\n${m.id}`];
		if (!mine) return m;
		const others = (m.reactions ?? []).filter((k) => !(m.myReactions ?? []).includes(k));
		return { ...m, myReactions: mine, reactions: [...others, ...mine] };
	}

	let highlightTimer: ReturnType<typeof setTimeout> | undefined;
	function jump(targetId: string) {
		const found = scroller?.querySelector(`[data-message="${CSS.escape(targetId)}"]`);
		if (!found) return;
		found.scrollIntoView({ block: 'center', behavior: 'smooth' });
		highlightedId = targetId;
		clearTimeout(highlightTimer);
		highlightTimer = setTimeout(() => (highlightedId = null), 1400);
	}

	/** Brings a linked message into view, loading back to it if need be. */
	async function reveal(messageId: string) {
		for (let page = 0; page < 40; page++) {
			if (shown?.messages.some((m) => m.id === messageId) || !shown?.older) break;
			const had = shown.messages.length;
			await loadOlder();
			if (shown.messages.length === had) break;
		}
		await tick();
		jump(messageId);
	}

	let wanted = $state<string | null>(null);
	// Every navigation, so the same link works twice.
	afterNavigate(() => {
		wanted = page.url.searchParams.get('message');
		// It may be on a channel that is filtered out.
		if (wanted && filter !== 'all') {
			shown = undefined;
			filter = 'all';
		}
	});
	$effect(() => {
		const id = wanted;
		if (!id || !shown) return;
		wanted = null;
		// After the list has settled at its end.
		untrack(() => tick().then(() => reveal(id)));
	});

	function attemptFor(to: string, key: string, chosen: File | undefined) {
		key = `${replyId()}\n${key}`;
		if (!attempt || attempt.to !== to || attempt.text !== key || attempt.file !== chosen) {
			attempt = { id: crypto.randomUUID(), to, text: key, file: chosen };
		}
		return attempt;
	}

	const unconfirmed = new Set<string>();
	const byMessage = $derived(new Map(messages.map((m) => [m.id, m])));

	$effect(() => {
		for (const o of shown?.outgoing ?? []) {
			if (o.state === 'sent' && unconfirmed.delete(o.id)) {
				untrack(() => answered(o.conversationId));
			}
		}
	});

	const lookSoon = () => [1500, 5000, 15_000].forEach((ms) => setTimeout(askAgain, ms));

	let alive = true;
	$effect(() => () => {
		alive = false;
	});

	/** Takes what is in the box, so it is free for the next message while this one goes. */
	function take(to: string, when?: Date) {
		const words = text.trim();
		const chosen = file;
		const key = when ? `${words}\n${when.getTime()}` : words;
		const { id: sendId } = attemptFor(to, key, chosen);
		const item: Pending = {
			id: sendId,
			screen,
			to,
			words,
			file: chosen,
			replyTo: replying?.id,
			when,
			at: new Date()
		};
		const quoted = replying;
		text = '';
		file = undefined;
		replying = undefined;
		showSent(to);
		deliver(item, quoted);
	}

	/** A failed one goes back in the box, unless something newer is being written there. */
	function failedToGo(item: Pending, problem: string, quoted?: Message, onBubble?: string) {
		if (!alive || text || file || replying) {
			const follow = nearEnd();
			const verb = item.when ? 'scheduled' : 'sent';
			setPending({ ...item, problem: onBubble ?? `Not ${verb}. ${problem}` });
			if (follow) toEnd();
			return;
		}
		dropPending(item.id);
		picked = item.to;
		text = item.words;
		file = item.file;
		replying = quoted;
		sendProblem = problem;
	}

	async function deliver(item: Pending, quoted?: Message) {
		const { id: sendId, to, words, file: chosen, replyTo, when } = item;
		sending = true;
		sendProblem = '';
		setPending({ ...item, problem: undefined });
		toEnd();
		try {
			const voice = chosen?.voice && { waveform: chosen.voice.waveform };
			if (chosen) {
				const { refused } = await askUpload(sendId, chosen);
				if (refused) return failedToGo(item, refused, quoted);
			}
			const { sent, refused } = when
				? await askSchedule(sendId, to, words, when, !!chosen, replyTo, voice)
				: await askSend(sendId, to, words, !!chosen, replyTo, voice);
			if (!sent) {
				const why = when ? 'That was not scheduled.' : 'That did not send.';
				return failedToGo(item, refused ?? why, quoted);
			}
			if (attempt?.id === sendId) attempt = undefined;
			if (sent.state === 'sending') unconfirmed.add(sent.id);
			// Shown from the answer, so it does not blink out before the chat is read again.
			if (shown) {
				const others = (shown.outgoing ?? []).filter((o) => o.id !== sent.id);
				shown = { ...shown, outgoing: [...others, sent] };
			}
			dropPending(sendId);
			if (when) askAgain();
			await load(true);
			toEnd();
			if (!when) lookSoon();
		} catch {
			failedToGo(
				item,
				when
					? 'No answer from Yapiba. Try again; it will not schedule twice.'
					: 'No answer from Yapiba. Press Send again; it will not send twice.',
				quoted,
				`No answer from Yapiba. Try again; it will not ${when ? 'schedule' : 'send'} twice.`
			);
		} finally {
			sending = false;
		}
	}

	let later = $state(false);

	function schedule(at: Date) {
		const to = target?.id;
		if (!to || (!text.trim() && !file) || voiceHeld || sending) return;
		later = false;
		take(to, at);
	}

	async function act(doing: () => Promise<{ sent?: Outgoing; refused?: string }>) {
		sendProblem = '';
		try {
			const { sent, refused } = await doing();
			if (refused) sendProblem = refused;
			if (sent?.state === 'sending') {
				unconfirmed.add(sent.id);
				lookSoon();
			}
		} catch {
			sendProblem = 'No answer from Yapiba. Try again.';
		}
		askAgain();
		await load(true);
	}

	function cancelSend(item: Outgoing) {
		act(() => askCancelSend(item.id));
		offerUndo('Scheduled message cancelled', () => act(() => askRestoreSend(item.id)));
	}

	async function editSend(item: Outgoing) {
		if (await reuse(item)) cancelSend(item);
		else sendProblem = 'The file could not be fetched, so it is still scheduled. Try again.';
	}

	async function reuse(item: Outgoing) {
		text = item.text;
		picked = item.conversationId;
		file = undefined;
		box?.focus();
		if (!item.file) return true;
		try {
			const response = await fetch(outboxFileUrl(item.id));
			if (!response.ok) throw new Error(String(response.status));
			const { name, mimeType } = item.file;
			const back: VoiceFile = new File([await response.blob()], name, { type: mimeType });
			back.voice = item.file.voice;
			file = back;
			return true;
		} catch {
			sendProblem = 'The file could not be put back. Attach it again.';
			return false;
		}
	}

	async function clearSent(item: Outgoing) {
		sendProblem = '';
		try {
			await askClearSend(item.id);
			await load(true);
		} catch {
			sendProblem = 'Could not clear that message notice. Check your connection and try again.';
		}
	}

	function submit(event: SubmitEvent) {
		event.preventDefault();
		if ((!text.trim() && !file) || voiceHeld || !target || sending) return;
		if (target.away || isPaused(target.channel)) return;
		if (!sync.sample) {
			if (sync.canSend && !isPaused(target.channel)) take(target.id);
			return;
		}
		const sentTo = target.id;
		const sentId = send(sentTo, text.trim(), replying && quoteOf(replying));
		if (sentId) markFreshSent(sentId);
		replying = undefined;
		text = '';
		showSent(sentTo);
		picked = filter === 'all' ? '' : sentTo;
		toEnd();
	}
</script>

{#snippet suggestion(card: {
	channel?: string;
	by?: string;
	text: string;
	why: string;
	dismiss: () => void;
	use: () => void;
	from?: (typeof drafts)[number];
})}
	<section
		class="mt-3 w-full max-w-[88%] self-end rounded-2xl border border-teal-500/35 bg-teal-500/8 p-3 lg:max-w-[72%] dark:bg-teal-500/12"
	>
		<p class="eyebrow !text-teal-700 dark:!text-teal-300">
			Suggested reply on {card.channel ?? 'chat'}
			{#if card.by}
				· by {card.by}
			{/if}
			· not sent
		</p>
		<p class="mt-1.5 text-[13.5px] leading-relaxed">
			<RichText text={card.text} compactUrls />
		</p>
		{#if card.from?.origin}
			<div class="mt-1.5 space-y-1.5">
				<RuleOrigin origin={card.from.origin} ruleId={card.from.ruleId} verb="Drafted" />
				{#if card.from.origin.messageIds}
					<details class="text-xs">
						<summary class="cursor-pointer muted">What it answers</summary>
						<div class="mt-1.5 space-y-1.5">
							<SourceLines
								conversationId={card.from.conversationId}
								messageIds={card.from.origin.messageIds}
								until={card.from.origin.at}
							/>
							<button
								type="button"
								class="btn-quiet min-h-7 px-2 pointer-coarse:min-h-10"
								onclick={() => reveal(card.from!.origin!.messageIds![0])}
							>
								Show in chat
							</button>
						</div>
					</details>
				{/if}
			</div>
		{/if}
		<div
			class="mt-2.5 flex flex-wrap items-center justify-end gap-1.5 border-t border-teal-500/15 pt-2"
		>
			<p class="mr-auto text-xs muted">{card.why}</p>
			<button
				type="button"
				class="btn-quiet min-h-7 pointer-coarse:min-h-10"
				onclick={card.dismiss}
			>
				Dismiss
			</button>
			<button type="button" class="btn-primary min-h-7 pointer-coarse:min-h-10" onclick={card.use}>
				Use draft
			</button>
		</div>
	</section>
{/snippet}

{#if !who && shown && !group && !solo}
	<div class="flex h-full items-center justify-center p-6">
		<p class="text-sm muted">
			Nothing here. <a
				class="font-semibold text-blue-600 underline dark:text-blue-400"
				href={resolve('/messages')}
			>
				Back to Messages
			</a>
		</p>
	</div>
{:else if !who && !group && !solo}
	<div class="mx-auto flex h-full w-full max-w-4xl items-center justify-center p-6">
		{#if failed}
			<p class="text-sm muted">
				Could not load messages. <button class="ml-2 btn" onclick={() => load()}>Try again</button>
			</p>
		{:else}
			<div class="w-full space-y-3" aria-label="Loading conversation" role="status">
				<div class="h-10 w-56 animate-pulse rounded-xl bg-slate-200 dark:bg-slate-800"></div>
				<div
					class="h-12 w-2/3 animate-pulse rounded-2xl bg-slate-200/80 dark:bg-slate-800/80"
				></div>
				<div class="ml-auto h-10 w-1/2 animate-pulse rounded-2xl bg-blue-500/20"></div>
				<div
					class="h-14 w-3/5 animate-pulse rounded-2xl bg-slate-200/80 dark:bg-slate-800/80"
				></div>
			</div>
		{/if}
	</div>
{:else}
	<!-- svelte-ignore a11y_no_static_element_interactions -->
	<div
		class="relative flex h-full min-w-0 flex-col"
		ondragover={overFiles}
		ondragleave={leaveFiles}
		ondrop={dropFile}
	>
		{#if draggingFile}
			<div
				class="anim-popover pointer-events-none absolute inset-2 z-40 flex items-center justify-center rounded-2xl border-2 border-dashed border-blue-500 bg-blue-500/10 backdrop-blur-xs"
			>
				<p
					class="flex items-center gap-2 rounded-xl bg-blue-600 px-4 py-2 text-sm font-bold text-white shadow-lg"
				>
					<svg
						aria-hidden="true"
						viewBox="0 0 24 24"
						class="size-4 fill-none stroke-current stroke-2"
						stroke-linecap="round"
						stroke-linejoin="round"
					>
						<path d="M12 15V4M7 9l5-5 5 5M4 17v2a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-2" />
					</svg>
					Drop file to attach
				</p>
			</div>
		{/if}

		<!-- The header spans the full width; the context panel opens below it. -->
		<header class="shrink-0 border-b border-hairline surface-panel px-3.5 py-2.5">
			<div class="mx-auto w-full max-w-4xl">
				{#if group}
					<GroupHeader {group} />
				{:else if who}
					<PersonHeader
						{who}
						tab="messages"
						{addingTask}
						onaddtask={() => (addingTask = !addingTask)}
						{peekOpen}
						ontogglepeek={togglePeek}
					/>
				{:else if solo}
					<SoloHeader conversation={solo} />
					{#each solo.unknown ?? [] as stranger (stranger.identityId)}
						<LinkPrompt who={stranger} />
					{/each}
				{/if}

				{#if target?.ruleMark}
					<div class="mt-1.5">
						<RuleOrigin origin={target.ruleMark} ruleId={target.ruleMark.ruleId} verb="Flagged" />
					</div>
				{/if}

				<!-- Inline quick-add task bar: hidden until + Task is clicked -->
				{#if who && !who.archivedAt}
					<div class={addingTask ? 'mt-2' : ''}>
						<AddTask
							personId={who.id}
							conversationId={target?.id}
							bind:open={addingTask}
							hideTrigger
						/>
					</div>
				{/if}

				<!-- Interactive Task Strip: compact, scannable, opens TaskPanel or marks done in 1 tap.
					 Hidden on xl+ when the Context Peek drawer is already displaying tasks beside the chat. -->
				{#if tasks.length}
					<div class={['mt-2 space-y-1', peekOpen && 'xl:hidden']}>
						{#each visibleTasks as task, idx (task.id)}
							{@const completing = completingTaskIds.includes(task.id)}
							<div
								class={[
									'flex items-center gap-1.5 rounded-lg border border-hairline bg-slate-50/90 py-1 pr-1.5 pl-2.5 text-xs transition-[border-color,opacity,background-color] duration-200 hover:border-blue-500/40 dark:bg-slate-800/50',
									completing && 'border-emerald-500/50 bg-emerald-500/10 opacity-75'
								]}
							>
								<button
									type="button"
									class="flex min-h-8 min-w-0 flex-1 cursor-pointer items-center gap-2 py-0.5 text-left pointer-coarse:min-h-10"
									aria-haspopup="dialog"
									onclick={() => (openTaskId = task.id)}
								>
									<span
										aria-hidden="true"
										class="size-2 shrink-0 rounded-full {DUE[dueState(task.dueOn, now)].dot}"
									></span>
									<span class={['truncate font-semibold', completing && 'line-through']}>
										{task.title}
									</span>
									{#if task.reason && task.reason !== task.title}
										<span class="hidden truncate muted sm:inline">· {task.reason}</span>
									{/if}
									{#if task.dueOn}
										<span
											class={[
												'ml-auto chip shrink-0 tabular-nums',
												DUE[dueState(task.dueOn, now)].chip
											]}
										>
											{dueText(task.dueOn, now)}
										</span>
									{/if}
								</button>
								<button
									type="button"
									class={[
										'relative inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md border transition-colors before:absolute before:-inset-1.5 before:content-[""] sm:size-6 pointer-coarse:size-9',
										completing
											? 'border-emerald-500 bg-emerald-500 text-white'
											: 'border-transparent text-slate-400 hover:border-emerald-500/30 hover:bg-emerald-500/12 hover:text-emerald-600 dark:hover:text-emerald-400'
									]}
									title="Mark done"
									aria-label="Mark “{task.title}” done"
									onclick={(e) => quickComplete(task, e)}
								>
									<svg
										aria-hidden="true"
										viewBox="0 0 16 16"
										class="size-3.5 fill-none stroke-current stroke-[2.2]"
										stroke-linecap="round"
										stroke-linejoin="round"
									>
										<path d="M3.5 8.5 6.5 11.5 12.5 4.5" />
									</svg>
								</button>
								{#if idx === 0 && (hiddenTaskCount > 0 || expandAllTasks) && tasks.length > 1}
									<button
										type="button"
										class="btn-quiet min-h-7 shrink-0 px-2 text-[11px] pointer-coarse:min-h-10"
										aria-expanded={expandAllTasks}
										onclick={() => (expandAllTasks = !expandAllTasks)}
									>
										<span>{expandAllTasks ? 'Less' : `+${hiddenTaskCount} more`}</span>
										<svg
											aria-hidden="true"
											viewBox="0 0 16 16"
											class={[
												'size-3 fill-none stroke-current stroke-2 transition-transform duration-150',
												expandAllTasks && 'rotate-180'
											]}
											stroke-linecap="round"
											stroke-linejoin="round"
										>
											<path d="M4 6.5 8 10.5 12 6.5" />
										</svg>
									</button>
								{/if}
							</div>
						{/each}
					</div>
				{/if}

				<!-- Channel filter & groups switcher (only when person has multiple channels or groups) -->
				{#if !single && (choices.length > 1 || groups.length)}
					<div
						class="relative mt-2 flex max-w-full items-center gap-1 overflow-x-auto"
						role="group"
						aria-label="Show channel"
					>
						{#each ['all' as const, ...choices.map((c) => c.channel)] as chip (chip)}
							<button
								aria-pressed={filter === chip}
								class="toggle !min-h-7 !px-2.5 text-[11px]"
								onclick={() => show(chip)}
							>
								{#if chip === 'all'}
									All channels
								{:else}
									<ChannelIcon channel={chip} text={chip} bare tinted={filter !== chip} />
								{/if}
							</button>
						{/each}
						{#if groups.length}
							{@const unread = groups.filter(isUnread).length}
							<button
								class="toggle !min-h-7 !px-2.5 text-[11px] pointer-coarse:!min-h-9"
								aria-expanded={showGroups}
								onclick={() => (showGroups = !showGroups)}
							>
								<span>Groups ({groups.length}){unread ? ` · ${unread} unread` : ''}</span>
								<svg
									aria-hidden="true"
									viewBox="0 0 16 16"
									class={[
										'size-3 fill-none stroke-current stroke-2 transition-transform duration-150',
										showGroups && 'rotate-180'
									]}
									stroke-linecap="round"
									stroke-linejoin="round"
								>
									<path d="M4 6.5 8 10.5 12 6.5" />
								</svg>
							</button>
						{/if}
					</div>
				{/if}
				{#if showGroups && who}
					<GroupPicker {groups} personId={who.id} />
				{/if}
			</div>
		</header>

		<!-- Below the header: the conversation and the composer, with the context
		 panel opening beside them and narrowing only this row. -->
		<div class="flex min-h-0 min-w-0 flex-1">
			<main class="relative flex min-h-0 min-w-0 flex-1 flex-col">
				<!-- Scrollable Message Timeline -->
				<div
					bind:this={scroller}
					class="relative min-h-0 flex-1 overflow-y-auto overscroll-contain px-3.5 py-3"
					onscroll={scrolled}
				>
					<div class="mx-auto flex w-full max-w-4xl flex-col gap-0.5">
						{#if shown?.older}
							<button class="mb-2 btn self-center" disabled={loadingOlder} onclick={loadOlder}>
								{loadingOlder ? 'Loading…' : 'Show earlier messages'}
							</button>
						{/if}
						{#if failed}
							<p class="self-center text-xs" role="status">
								Could not load messages.
								<button class="ml-1 btn !min-h-7" onclick={() => load()}>Try again</button>
							</p>
						{/if}
						{#each runs as run (run.key)}
							{@const first = run.entries[0].item}
							{@const channel =
								first.kind === 'message' ? byId.get(first.message.conversationId)! : undefined}
							<div class="flex flex-col gap-0.5">
								<div
									data-run-header
									class="group/run pointer-events-none sticky -top-3 z-10 flex items-center gap-2.5 py-2"
								>
									<span
										class="h-px flex-1 bg-slate-200/80 group-data-stuck/run:invisible dark:bg-slate-800/80"
									></span>
									<div
										class="flex items-center gap-1.5 rounded-full border border-hairline surface-panel px-2.5 py-0.5 group-data-stuck/run:shadow-sm"
									>
										<span
											class={[
												'text-[11px] font-semibold muted',
												!run.newDay && 'hidden group-data-stuck/run:inline'
											]}
										>
											{dayOf(first.at)}
										</span>
										{#if channel && !single}
											<ChannelIcon channel={channel.channel} text={channel.channel} />
											{#if otherNumber(channel)}
												<span class="text-[11px] muted">{otherNumber(channel)}</span>
											{/if}
										{/if}
									</div>
									<span
										class="h-px flex-1 bg-slate-200/80 group-data-stuck/run:invisible dark:bg-slate-800/80"
									></span>
								</div>
								{#each run.entries as { item, at }, index (item.kind === 'message' ? `${item.message.conversationId} ${item.message.id}` : item.conversation.id)}
									{@const prev = items[at - 1]}
									{@const next = items[at + 1]}
									{@const message = item.kind === 'message' ? item.message : undefined}
									{@const conversation =
										item.kind === 'message'
											? byId.get(item.message.conversationId)!
											: item.conversation}
									{#if !message}
										<a
											class="my-2 flex max-w-full items-center gap-2 self-center rounded-xl border border-dashed border-slate-300 surface-panel px-3 py-1.5 text-xs transition-colors hover:border-blue-500 dark:border-slate-700"
											href={groupHref(conversation.id, id, fromPeople)}
										>
											<ChannelIcon channel={conversation.channel} bare tinted />
											<span class="muted">Group chat</span>
											<span class="truncate font-semibold">{conversation.title ?? 'Group'}</span>
											{#if isUnread(conversation)}<StatusMark status="unread" />{/if}
											{#if conversation.scheduled}<StatusMark status="scheduled" />{/if}
											{#if hasDraft(conversation.id)}
												<StatusMark status="drafted" />
											{:else if data.drafts.some((d) => d.conversationId === conversation.id)}
												<StatusMark status="suggested" />
											{/if}
											<span aria-hidden="true" class="muted">›</span>
										</a>
									{:else}
										<MessageBubble
											message={shownWith(message)}
											groupedTop={index > 0 && sameGroup(prev, item)}
											groupedBottom={sameGroup(item, next)}
											highlighted={highlightedId === message.id}
											fresh={freshSentIds.includes(message.id)}
											source={shown?.source}
											quoteName={message.replyTo &&
											!message.replyTo.mine &&
											message.replyTo.senderId
												? senderName(message.replyTo.senderId, message.replyTo.senderName)
												: undefined}
											onreply={canReplyTo(message) ? () => replyTo(message) : undefined}
											onreact={canReactTo(message)
												? (key, on) => react(message, key, on)
												: undefined}
											onjump={jump}
											onMine={item.kind === 'message' && item.on
												? item.on.senderId === 'me'
												: undefined}
											from={conversation.kind === 'group' && message.senderId !== 'me'
												? senderName(message.senderId, message.senderName)
												: undefined}
										/>
									{/if}
								{/each}
							</div>
						{:else}
							{#if !shown && !failed}
								<!-- Calm alternating bubble skeletons while loading -->
								<div aria-hidden="true" class="my-4 space-y-3">
									<div class="anim-skeleton flex justify-start">
										<div class="h-10 w-56 rounded-2xl border border-hairline surface-panel"></div>
									</div>
									<div class="anim-skeleton flex justify-end" style:animation-delay="120ms">
										<div class="h-9 w-44 rounded-2xl bg-blue-500/15"></div>
									</div>
									<div class="anim-skeleton flex justify-start" style:animation-delay="240ms">
										<div class="h-12 w-64 rounded-2xl border border-hairline surface-panel"></div>
									</div>
								</div>
							{:else if shown}
								<p class="my-10 text-center text-xs muted">
									{#if target?.lastAt}
										Last in touch {dayOf(target.lastAt)}. Older history is not loaded.
									{:else}
										No messages here yet.
									{/if}
								</p>
							{/if}
						{/each}

						{#each outgoing as item (item.id)}
							<OutgoingBubble
								{item}
								source={shown?.source}
								quote={item.replyToId && byMessage.get(item.replyToId)
									? quoteOf(byMessage.get(item.replyToId)!)
									: item.replyToId
										? { id: item.replyToId, mine: false, text: '' }
										: undefined}
								canSend={sync.canSend}
								onreuse={() => reuse(item)}
								onclear={() => clearSent(item)}
								onsend={() => act(() => askSendWaiting(item.id))}
								onmove={(at) => act(() => askReschedule(item.id, at))}
								oncancel={() => cancelSend(item)}
								onedit={() => editSend(item)}
							/>
						{/each}

						{#each pending as item (item.id)}
							<OutgoingBubble
								item={{
									id: item.id,
									conversationId: item.to,
									text: item.words,
									at: item.at,
									state: item.problem ? 'failed' : 'sending',
									problem: item.problem
								}}
								quote={item.replyTo && byMessage.get(item.replyTo)
									? quoteOf(byMessage.get(item.replyTo)!)
									: undefined}
								local={{
									fileName: item.file?.voice ? 'Voice message' : item.file?.name,
									scheduling: !!item.when,
									busy: sending,
									onretry: () => deliver(item, byMessage.get(item.replyTo ?? '')),
									ondismiss: () => dropPending(item.id)
								}}
								canSend={sync.canSend}
							/>
						{/each}

						{#each drafts as draft (draft.id ?? draft.conversationId)}
							{@render suggestion({
								channel: byId.get(draft.conversationId)?.channel,
								by: draft.by,
								from: draft,
								text: draft.text,
								why: draft.why,
								dismiss: () => dismissDraft(draft),
								use: () => useDraft(draft)
							})}
						{/each}

						{#if openerTask?.opener && target && !who?.archivedAt && !text && !file}
							{@const words = openerTask.opener}
							{@render suggestion({
								channel: target.channel,
								text: words,
								why: openerTask.title,
								dismiss: () => dismissOpener(openerTask.id, words),
								use: () => fill(words)
							})}
						{/if}
					</div>
				</div>

				{#if scrolledUp}
					<div class="pointer-events-none relative z-20 flex justify-center">
						<button
							type="button"
							class="anim-popover pointer-events-auto absolute bottom-2 inline-flex cursor-pointer items-center gap-1 rounded-full border border-hairline surface-panel px-3 py-1.5 text-xs font-semibold text-slate-700 shadow-md transition-colors hover:border-blue-500/60 hover:text-blue-700 dark:text-slate-200 dark:hover:text-blue-300"
							onclick={() => toEnd(true)}
						>
							<svg
								aria-hidden="true"
								viewBox="0 0 16 16"
								class="size-3.5 fill-none stroke-current stroke-2"
								stroke-linecap="round"
								stroke-linejoin="round"
							>
								<path d="M8 3v10M4 9.5 8 13.5 12 9.5" />
							</svg>
							Latest
						</button>
					</div>
				{/if}

				<!-- Composer Footer: no outline around reply area, destination unmistakable on Send button -->
				<footer class="shrink-0 border-t border-hairline surface-panel px-3.5 py-2.5">
					<div class="mx-auto w-full max-w-4xl">
						{#if who?.archivedAt}
							<p class="py-1 text-center text-xs muted">
								Restore {displayName(who)} to reply.
								{#if waiting.length}
									<button class="ml-1 btn !min-h-7" onclick={() => skipReply(waiting)}>
										No reply needed
									</button>
								{/if}
							</p>
						{:else if !target}
							<p class="py-1 text-center text-xs muted">
								{#if failed}
									Could not load this chat.
									<button class="ml-1 btn !min-h-7" onclick={() => load()}>Try again</button>
								{:else if shown}
									No direct chat to reply in yet.
								{:else}
									Loading…
								{/if}
							</p>
						{:else}
							{#if waiting.length}
								<div
									class="mb-2 flex flex-wrap items-center gap-1.5 rounded-lg bg-amber-500/8 px-2.5 py-1.5 text-xs dark:bg-amber-500/10"
								>
									<span
										class="mr-auto flex items-center gap-1.5 font-semibold text-amber-800 dark:text-amber-200/90"
									>
										<StatusMark status="unanswered" decorative />
										Unanswered
									</span>
									<button class="btn !min-h-7" onclick={() => skipReply(waiting)}>
										No reply needed
									</button>
									{#if never}
										<span class="order-last w-full text-[11px] muted">
											Already set to never. Waiting because you marked it “Needs reply”.
										</span>
									{:else if offersNever(who && findTier(data.tierSettings, who.tier))}
										<button class="btn-quiet !min-h-7" onclick={neverAgain}>
											{who ? 'Never for them' : group ? 'Never for group' : 'Never for this sender'}
										</button>
									{/if}
								</div>
							{:else if never}
								<p class="mb-2 flex flex-wrap items-center justify-center gap-2 text-xs muted">
									{who
										? 'Replies are never expected for them.'
										: 'Replies are never expected here.'}
									<button class="btn !min-h-7" onclick={() => expectReplies(inView[0])}>
										Expect replies
									</button>
								</p>
							{:else if !who && !group && inView.length}
								<div class="mb-1.5 flex flex-wrap items-center justify-end gap-x-2 text-xs">
									{#if inView[0].automated}
										<span class="mr-auto muted">Looks automated, so no reply is expected.</span>
										<button class="btn !min-h-7" onclick={() => expectReplies(inView[0])}>
											Expect replies
										</button>
									{/if}
									<button class="btn-quiet !min-h-7" onclick={neverAgain}>
										Never for this sender
									</button>
								</div>
							{/if}

							<form onsubmit={submit}>
								{#if group}
									<p class="mb-1.5 text-center text-xs font-semibold">
										Replying to group <span class="font-bold">{target.title}</span>
									</p>
								{:else if otherNumber(target)}
									<p
										class="mb-1.5 text-center text-xs font-semibold text-amber-700 dark:text-amber-300"
										role="status"
									>
										To {otherNumber(target)}, not the main number
									</p>
								{/if}
								{#if replying}
									<div class="mb-1.5 flex items-start gap-1">
										<div class="min-w-0 flex-1">
											<QuoteBlock
												quote={quoteOf(replying)}
												name={quoteOf(replying).senderName}
												onjump={() => jump(replying!.id)}
											/>
										</div>
										<button
											type="button"
											class="btn-quiet size-7 !min-h-7 shrink-0 !p-0 pointer-coarse:size-9 pointer-coarse:!min-h-9"
											aria-label="Stop replying to this message"
											onclick={() => (replying = undefined)}
										>
											<svg
												aria-hidden="true"
												viewBox="0 0 16 16"
												class="size-3.5 fill-none stroke-current stroke-2"
												stroke-linecap="round"
											>
												<path d="M4 4l8 8M12 4l-8 8" />
											</svg>
										</button>
									</div>
								{/if}
								{#if reactProblem}
									<p
										class="mb-1.5 text-xs font-semibold text-rose-600 dark:text-rose-400"
										role="status"
									>
										{reactProblem}
									</p>
								{/if}
								{#if file}
									<ChosenFile {file} onremove={() => (file = undefined)} />
								{/if}

								<div class="flex flex-col gap-2 sm:flex-row sm:items-end">
									<div class="relative flex min-w-0 items-end gap-1.5 sm:flex-1">
										{#if canAttach}
											<input
												bind:this={chooser}
												type="file"
												class="hidden"
												onchange={(event) => {
													attach(event.currentTarget.files?.[0]);
													event.currentTarget.value = '';
												}}
											/>
											<button
												type="button"
												class="btn min-h-10 min-w-10 shrink-0 !px-0"
												aria-label="Attach a file"
												title="Attach a file (or drag & drop)"
												onclick={() => chooser?.click()}
											>
												<svg
													aria-hidden="true"
													viewBox="0 0 24 24"
													class="size-4 fill-none stroke-current stroke-2"
													stroke-linecap="round"
													stroke-linejoin="round"
												>
													<path
														d="M20 11l-8.5 8.5a5 5 0 0 1-7-7L13 4a3.5 3.5 0 0 1 5 5l-8.5 8.5a2 2 0 0 1-3-3L14 7"
													/>
												</svg>
											</button>
										{/if}

										<button
											type="button"
											class="btn min-h-10 min-w-10 shrink-0 !px-0"
											aria-label="Insert emoji"
											aria-expanded={showEmojiPicker}
											title="Insert emoji (or type :shortcode)"
											onclick={() => (showEmojiPicker = !showEmojiPicker)}
										>
											<svg
												aria-hidden="true"
												viewBox="0 0 24 24"
												class="size-4 fill-none stroke-current stroke-2"
												stroke-linecap="round"
												stroke-linejoin="round"
											>
												<circle cx="12" cy="12" r="9" />
												<path d="M8 14.5a5 5 0 0 0 8 0M9 9.5h.01M15 9.5h.01" />
											</svg>
										</button>

										{#if showEmojiPicker}
											<EmojiPicker
												align="left"
												onpick={insertCharAtCaret}
												onclose={() => (showEmojiPicker = false)}
											/>
										{/if}

										<textarea
											bind:this={box}
											bind:value={text}
											onkeydown={keydown}
											oninput={typed}
											onkeyup={track}
											onclick={track}
											onblur={() => (emojiClosed = undefined)}
											onpaste={paste}
											disabled={!!file?.voice && !text}
											placeholder={file?.voice ? 'Sent on its own' : undefined}
											aria-autocomplete="list"
											aria-controls={emojiChoices.length ? 'emoji-choices' : undefined}
											aria-activedescendant={emojiChoices.length
												? `emoji-choices-${emojiActive}`
												: undefined}
											rows="1"
											aria-label="Message on {target.channel}"
											class={[
												'field-sizing-content max-h-32 min-h-10 min-w-0 flex-1 resize-none field',
												composerWash && 'anim-composer-wash'
											]}></textarea>
										{#if canAttach}
											<VoiceRecorder
												longest={target.voiceSeconds}
												offered={!!target.voiceSeconds &&
													!target.away &&
													!isPaused(target.channel) &&
													!text &&
													!file}
												onrecorded={(recorded) => {
													file = recorded;
													sendProblem = '';
												}}
												onproblem={(problem) => (sendProblem = problem)}
											/>
										{/if}
										{#if emojiChoices.length}
											<EmojiSuggest
												id="emoji-choices"
												choices={emojiChoices}
												active={Math.min(emojiActive, emojiChoices.length - 1)}
												onpick={pickEmoji}
											/>
										{/if}
									</div>
									<SendMenu
										{target}
										choices={group || solo ? [] : choices}
										{who}
										sample={sync.sample}
										disabled={!(sync.sample || sync.canSend) ||
											!!target.away ||
											sending ||
											!!voiceHeld ||
											(!text.trim() && !file)}
										onpick={replyIn}
										onlater={sync.canSend && !sync.sample && !target.away
											? () => (later = true)
											: undefined}
									/>
								</div>
							</form>

							{#if voiceHeld}
								<p
									class="mt-1.5 text-center text-xs font-semibold text-amber-700 dark:text-amber-300"
									role="status"
								>
									{voiceHeld}
								</p>
							{/if}

							<!-- Outside the form so Return in the time box never sends. -->
							{#if later && (text.trim() || file)}
								<ScheduleBox
									confirm="Schedule on {target.channel}"
									busy={sending}
									onpick={schedule}
									onclose={() => (later = false)}
								/>
							{/if}
						{/if}

						{#if sendProblem}
							<p
								class="mt-1.5 text-center text-xs font-semibold text-rose-600 dark:text-rose-400"
								role="status"
							>
								{sendProblem}
							</p>
						{/if}
						{#if target?.away}
							<p class="mt-1.5 text-center text-[11px] muted" role="status">
								This chat is from a source that is not connected now, so nothing can be sent in it.
							</p>
						{/if}
						{#if isPaused(target?.channel)}
							<p class="mt-1.5 text-center text-[11px] muted" role="status">
								{target?.channel} is paused, so nothing goes out on it. Pick another channel, or turn
								it on in Settings.
							</p>
						{/if}
						{#if sync.sample || !sync.canSend}
							<p class="mt-1 text-center text-[11px] muted">
								{sync.sample
									? 'Practice mode. Nothing is sent.'
									: 'Sending is switched off. Reply in your usual app.'}
							</p>
						{/if}
					</div>
				</footer>
			</main>

			{#if who && peekOpen}
				<ContextPeek
					{who}
					conversationId={target?.id}
					{now}
					onclose={togglePeek}
					onopentask={(tid) => (openTaskId = tid)}
				/>
			{/if}
		</div>
	</div>

	{#if openTaskId}
		{#key openTaskId}
			<TaskPanel taskId={openTaskId} onclose={() => (openTaskId = null)} />
		{/key}
	{/if}
{/if}
