# Yapiba Design System & UX Architecture

This document defines the visual language, information hierarchy, interaction patterns, reusable primitives, and future-automation architecture for Yapiba. It pairs the density and crispness of **Linear**, **Attio**, **Folk**, and **Superhuman** with Yapiba's core **calm, shame-free** product principles (`CLAUDE.md`).

---

## 1. Design Principles

1. **Right Information at the Right Moment (Progressive Disclosure)**
   - Show primary anchors cleanly (who, what happened, what needs attention now).
   - Keep secondary controls (filters, edit forms, closed columns, historical tokens, full participant lists, extra tasks) tucked behind crisp 1-click disclosures (`Filters`, `Edit`, `+N more`, collapsed `Done / Won't do` rail).
   - Never force the user to scan 15 always-open form inputs just to read a contact's phone number or notes.

2. **Calm, Shame-Free Clarity**
   - **No unsolicited totals** on Messages or People lists (counts appear only while actively searching or filtering).
   - **Kind wording always**: `"Due today"`, `"Was due Mar 10"`, `"Time-sensitive"` — never `"overdue"` or `"you forgot"`.
   - **Attenuated color hierarchy**: Reserve solid saturated fills for primary CTAs and the signature channel-colored **Send** button. Use soft tinted badges (`bg-*-500/12 text-*-700 dark:text-*-300`) with hairline borders for metadata chips so cards feel crisp rather than loud.
   - **One-tap safety nets**: Every one-tap close, archive, remove, unlink, or pause offers **Undo**.

3. **Frictionless Utility ("Easy" Everyday Delight)**
   - **Automatic linkification everywhere**: Every note, contact detail, website, email, phone, address, task reason, outgoing bubble, and message renders safe, clickable links (`https://`, `mailto:`, `tel:`, Maps) with one-click copy where useful.
   - **Expressive messaging**: Jumbo rendering for 1–3 emoji-only messages, quick emoji picker popover in the composer (alongside `:shortcode:` autocomplete), drag-and-drop file attachment, one-click message copy, and clean consecutive message grouping.
   - **Fast Capture & Navigation (`⌘K` / `Ctrl+K`)**: Jump to any person, task, or section, or capture a task or contact note in under 10 seconds from anywhere in the app.

4. **Desktop & Phone First-Class**
   - Desktop (`lg`+): Slim icon rail + crisp master-detail split (sticky headers on both panes) or full-width focused workspaces (Tasks, Settings).
   - Phone (`< lg`): One screen at a time with thumb-reachable bottom navigation on root/list screens (hidden inside active threads so the composer owns the bottom edge), `16px` input font size to prevent iOS zoom, and generous touch targets (`pointer-coarse:min-h-9`).

---

## 2. Token Architecture (`src/routes/layout.css` & `src/lib/style.ts`)

### Surface & Elevation Layers (Light / Dark)

Layered neutral surfaces replace flat gray backgrounds with crisp architectural depth:

| Token / Utility      | Role                                         | Light                             | Dark                            |
| -------------------- | -------------------------------------------- | --------------------------------- | ------------------------------- |
| `--surface-canvas`   | App backdrop / workspace recessed area       | `#f4f5f8` (`slate-100` cool tint) | `#090b10`                       |
| `--surface-panel`    | Primary cards, sidebars, drawers, headers    | `#ffffff`                         | `#11151e`                       |
| `--surface-subtle`   | Secondary grouped areas, hover washes, wells | `#f1f3f7`                         | `#181d29`                       |
| `--surface-elevated` | Popovers, menus, command palette, toasts     | `#ffffff` + crisp ring & shadow   | `#1a202e` + crisp ring & shadow |
| `--border-subtle`    | Hairline structural dividers & card strokes  | `rgba(15, 23, 42, 0.08)`          | `rgba(255, 255, 255, 0.08)`     |
| `--border-strong`    | Interactive fields, hover borders            | `rgba(15, 23, 42, 0.16)`          | `rgba(255, 255, 255, 0.15)`     |

### Semantic Accent System

- **Brand / Focus (`blue`)**: Active navigation, primary actions, sent message bubbles, focus rings.
- **Attention / Gentle Timing (`amber`)**: `Time-sensitive`, scheduled/held notices, Beeper warnings.
- **Task due dates**: `blue` none, `emerald` 3 days or more, `yellow` under 3 days, `red` past (`DUE` in `style.ts`). `orange` is High priority, so `red` only ever means past due.
- **Suggestions / Agents (`teal` / `sky`)**: Clearly distinguishes suggested replies (`teal`) from agent assignment (`sky`) so two different concepts never share the same color.
- **Task Type Accents**:
  - `reply` → Rose hairline stripe & soft rose tint
  - `follow-up` → Amber hairline stripe & soft amber tint
  - `reach-out` → Emerald hairline stripe & soft emerald tint
  - `identity` → Sky hairline stripe & soft sky tint
  - `own` → Blue hairline stripe & soft blue tint
  - `proposal` → Teal hairline stripe & soft teal tint
- **Channel Signature Colors (`style.ts`)**: Preserved intact for unmistakable send-destination safety (`SEND[channel].solid`) and subtle tinted channel badges (`CHANNEL[channel]`).

### Typography Scale

- **App / Page Titles**: `text-base font-extrabold tracking-tight` or `text-lg font-extrabold tracking-tight`
- **Card / Section Eyebrows**: `text-[11px] font-bold uppercase tracking-[0.06em] text-slate-500 dark:text-slate-400`
- **Primary Row Anchor**: `text-sm font-semibold` (or `font-bold` when unread)
- **Body / Message Text**: `text-sm leading-relaxed`
- **Metadata / Timestamps**: `text-[11px] tabular-nums text-slate-500 dark:text-slate-400`

---

## 3. Core Reusable Primitives (`src/lib/`)

| Primitive                              | Purpose                                                                                                                                                                                                                            |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Avatar.svelte` + `avatar.ts`          | A face and colours drawn from the name, with an initials tag. At 20px there is no face: the face colour with initials centred. Nothing is stored or fetched.                                                                       |
| `RichText.svelte` + `linkify.ts`       | Safe, zero-`{@html}` rich text renderer: `http(s)://` and `www.` links (with clean display shortening for very long URLs), `mailto:` email links, optional `tel:` links, preserving whitespace/newlines cleanly.                   |
| `CopyButton.svelte`                    | Subtle icon button that copies text to clipboard with inline check feedback (used on phones, emails, addresses, handles, messages, agent tokens, redirect URIs).                                                                   |
| `SectionCard.svelte`                   | Standardized structured card with consistent eyebrow/title, optional icon/badge, right-aligned header actions, and optional collapsible disclosure. Used across Profiles, Settings, and designed for future Automation Rule cards. |
| `EmojiPicker.svelte`                   | Lightweight, lazy-loaded (`loadEmoji()`) searchable emoji popover for the message composer & quick reactions.                                                                                                                      |
| `CommandPalette.svelte`                | Global `⌘K` / `Ctrl+K` quick-jump & fast-capture dialog (jump to people, tasks, sections; add a task or person note in < 10s from anywhere).                                                                                       |
| `taskSignals.ts`                       | Pure, tested helper deciding when a contact's task is important enough to surface in `InboxList` (due today / past due date, or created/changed recently) vs staying calmly out of the way, plus sorting active tasks by urgency.  |
| `TaskCheck.svelte`, `TaskQuick.svelte` | The done circle on a task card or row, and the snooze / won't do pair shown on hover.                                                                                                                                              |
| `ContactPicker.svelte`                 | Search box for choosing one contact by name, number or address. Use it wherever a contact is picked.                                                                                                                               |
| `datePicker.ts`                        | Opens the calendar wherever a date box is clicked.                                                                                                                                                                                 |

---

## 4. Screen-by-Screen Information Architecture

### Tasks (`/tasks` + `TaskPanel.svelte`)

- **Single-row calm header**: Title, **Board / List** view toggle, compact `Filters` popover trigger (with active filter chips + text search!), and `+ New task` primary button (opening a focused inline/popover quick-add with `N` shortcut).
- **Columns**: `To do`, `Done`, `Won't do`. On desktop `To do` takes the room left over and the closed columns can each fold into a rail. Snoozed tasks sit muted under a collapsible `Snoozed` heading at the foot of `To do`, the next to come back first.
- **Cards and rows**: one done circle, plus `Tomorrow` (snooze) and `Won't do` on hover; a touch list swipes right for done and left for snooze. The rest of a task opens in `TaskPanel`. Clean 2-level hierarchy with distinct semantic tints (agent assignment in `sky`, suggested reply in `teal`, due dates colour the card's edge and badge: `blue` none, `emerald` 3 days or more, `yellow` under 3 days, `red` past. A task's type is a plain label).
- **TaskPanel drawer**: Borderless-feel editable title, editable `reason` (renders clickable `<RichText>` when reading!), visible `opener` chip with copy/use, structured Properties card (due presets `Today`/`Tomorrow`/`Next week`/`Pick date`, the date box only once asked for; contact search), a footer with the Snooze row (presets, a date, until they reply) above Done and Won't do, and rich Contact/Chat context card (passing recent messages through `plainText()` + `<RichText>`, showing `draft.why`).

### Messages (`/messages`, `/thread/[id]`, `/group/[id]`)

- **Sticky Inbox Header (`InboxList.svelte`)**: Title with compose and `⋯` (Select chats, and Quick add on phones) icons; search; then `Unread` | `Unanswered` | `Drafted`, one at a time, each turned off by tapping it again (there is no `All`). `Drafted` covers your drafts, scheduled and suggested messages, with a second row to pick one kind, and shows the waiting words in place of the last message. A filter icon holds Direct / Groups and an icon grid of channels, shown afterwards as removable chips beside the match count. Tapping an avatar starts selecting; `Escape` closes menus, then clears the filters.
- **Smart Inbox Rows**: Clean 2-line default density (Name + time + status mark; Preview + inline channel badge), with a 3rd contextual line **only when high-signal**: `Time-sensitive` / `Reply today`, `Group`, or a **Smart Task Cue** (only when a contact has a due/past-due or recently created/updated task — never noisy on quiet threads).
- **Streamlined Chat Header**:
  - Compact single-row `PersonHeader` with inline `+ Task` quick button (no permanent 40px row!) and refined `Messages | Profile` segmented switcher.
  - **Interactive Contextual Task Strip**: Replaces the stacked raw `<p>` lines with a crisp clickable task strip showing the top active task (sorted by urgency, showing title + due cue), clicking opens `TaskPanel` directly over the chat, plus a subtle one-tap `✓` complete button (with Undo) and `+N more` expandable disclosure when multiple tasks exist.
  - Compact `GroupHeader` with collapsible participant tray (`N participants ▾`) so large groups never steal half the screen.
- **Refined Message Timeline & Composer**:
  - Grouped consecutive messages, jumbo emoji for 1–3 emoji-only messages, safe `<RichText>` in `MessageBubble` & `OutgoingBubble` & deleted-reveal, fixed click-outside/Escape reaction picker + Copy message button, fixed `AttachmentView` lightbox click-outside, composer Emoji Picker button + drag-and-drop file upload + unmistakable channel-colored `SendMenu`.

### People & Profile (`/people`, `/people/[id]`)

- **PeopleList**: Sticky search (`Enter` opens top match or triggers quick-add), subtle collapsible Tier filter chips (no total count unless searching/filtering!), deduplicated channel icons, upcoming birthday cue, and subtle active-task cue.
- **Profile**: Replaces jagged CSS masonry & wall of 15 open `<input>` boxes with a clean **2-column CSS grid (`xl:grid-cols-[1.25fr_1fr]`)** of read-first `SectionCard`s:
  - **Tasks card**: Lists the contact's open & snoozed tasks (click to open `TaskPanel`) + inline `+ Task`.
  - **Notes card**: Multiline-capable quick add + `<RichText>` notes preserving line breaks + inline edit & remove (with Undo).
  - **Contact Details card**: Clean read-first view with clickable `tel:` phones, `mailto:` emails, clickable external `https://` websites (`who.urls`), clickable Maps addresses (`who.addresses`), tinted labels, copy buttons, and a clean `Edit` toggle for the full Google-synced form (including `googleNote` rendered as `<RichText>` in read mode!).
  - **Channels & Linked Chats card**: Scannable channel rows with preferred star, copyable handle, unconfirmed CTA banner, and collapsible `+ Add channel`.
  - **Relationship & Birthday card**: Clean Tier badge/selector, `<RichText>` `about`, readable birthday countdown with expandable editor + Clear button (staying synced on reload), and toggle switches for `Do not contact` / `Never needs a reply`.
  - **Subtle Archive footer** instead of a heavy card.

### Settings (`/settings/channels`, `/settings/agents`)

- Clean grouped settings shell with section icons and mobile-friendly header (fixing mobile `Sign out` crowding).
- **Channels**: Crisp live Beeper status card with semantic dot + clean channel toggle rows.
- **Agents**: Scannable agent cards with `role="switch"` on/off toggle, copyable one-time token banner, grouped collapsible permissions summary (`3 of 8 permissions ▾`), collapsed revoked tokens (`Show N revoked`), collapsible `+ Add agent` panel, and scannable activity log.

---

## 5. Declarative YAML Automations, Local Agents & MCP Authoring

> **Architecture:** No dropdown/node workflow builder and no separate AI-rule chat UI inside Yapiba (`docs/AUTOMATIONS.md`).

1. **Declarative YAML Automations (`/settings/rules`)**
   - **Every automation rule** is a Zod-validated, comment-preserving **YAML** config (`on` triggers, `when` filters + Google CEL `expr`, `limits` caps/dedupe, and sequential conditional `steps` with `branch`, `stop`, `set`, `decision.ask`, `agent.run`, task/contact updates, drafts, proposals, and guarded outbound `message.send` / `message.schedule` / `message.react` actions).
   - **Explicit Guarded Execution**: Dry-runs never mutate or send; live outbound steps pass through `outbox.ts` guards (global send switch, channel pause state, `doNotContact`, idempotency keys, and rate limits).
   - **Calm UI**: Simple list of rules with auto-generated 1-line plain-English summaries, next run chip, `On / Off` switches, a 1-click **`Test`** dry-run drawer, inline **`YAML`** editor with live `line:col` + CEL validation, **`Runs`** trace drawer, and starter rules.

2. **Local Agents & Model Endpoints (`/settings/agents`)**
   - Reusable **Model Endpoints** (OpenAI-compatible `/v1/chat/completions` and `/v1/systemone` decision servers) with encrypted API keys (`keys.ts`), Home vs External badges, and external private-text opt-in guards.
   - Named **Local Agents** (Prompt or Decision) with explicit read-only scopes, data augmentation toggles, `<untrusted-message>` isolation, and an inline Test sandbox.

3. **Plain-English Authoring & Direct Management via MCP Agents**
   - MCP scopes (`rules:read`, `rules:propose`, `rules:write`) let external agents inspect rules, dry-run YAML, propose new/edited YAML configs (`propose_rule`) for 1-tap human approval, or manage rules directly when granted `rules:write`.

4. **Agent Proposals in the Unified Task System (MCP M4)**
   - Proposals live on the single `/tasks` board (never a second queue) and render inside `TaskPanel`, `ContextPeek`, and `Profile` via `ProposalCard.svelte` (`Before → After` diff + rationale + Apply / Decline).
