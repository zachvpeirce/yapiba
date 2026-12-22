# The MCP server

AI tools (Claude Code, Claude Desktop, an agent you write) can use Yapiba at **`/mcp`**.
It runs inside the app and calls the app's own code, so it sees what the screens see ("unanswered",
tiers, linked handles). It never talks to Beeper and never holds a Beeper token.

An agent can **read**, **propose**, **write**, or **send** strictly according to the scopes the
owner grants it in **Settings → Agents**. New agents start with read-only scopes by default; direct
writes (`people:write`, `tasks:write`, `messages:write`, `rules:write`) and outbound sending
(`messages:send`) are opt-in per agent.

## Connecting an agent

1. Sign in as the owner and open Settings, then Agents. Add an agent, tick the scopes it needs, and
   make a token. The token is shown once and only its hash is kept. Revoke it there at any time.
2. Point the client at `https://<the app's address>/mcp` and send `Authorization: Bearer <token>`.
   The transport is Streamable HTTP, stateless: each request stands alone, so a restart loses
   nothing. Only POST is used.
3. A cookie is never accepted on `/mcp`; a signed-in person uses the screens.

## Connecting claude.ai (OAuth)

A claude.ai custom connector cannot send a header, so `/mcp` also speaks the MCP authorization spec
(OAuth 2.1): add the connector with the URL `https://<the app's address>/mcp` and leave the client
fields empty. Claude finds the rest itself.

- An unauthenticated call to `/mcp` is `401` JSON with `WWW-Authenticate: Bearer resource_metadata=...`
  (RFC 9728), never a redirect or a page.
- `/.well-known/oauth-protected-resource[/mcp]` and `/.well-known/oauth-authorization-server` describe
  the server. `/register` is dynamic client registration (RFC 7591, public clients only). `/authorize`
  and `/token` do the code flow with PKCE (`S256` only) and refresh tokens (rotated; one used twice
  ends the connection).
- A client may only be sent back to Claude's callbacks (`https://claude.ai/api/mcp/auth_callback`,
  `https://claude.com/api/mcp/auth_callback`), to `localhost` / `127.0.0.1` (Claude Code, MCP
  Inspector), or to an address listed in `YAP_OAUTH_REDIRECTS` (comma separated).
- `/authorize` is for the owner, signed in as usual (a stranger is sent to the sign-in page and
  brought back). The owner picks which agent from Settings → Agents the connection acts as, and the
  page lists its scopes. The connection gets exactly that agent's scopes, never more: later changes
  to the agent can only narrow it. Nothing is ever granted that the agent does not already hold, so
  `messages:send` and every `:write` scope need the agent to have them first.
- Access tokens last an hour, refresh tokens 30 days. Switching the agent off, removing it, or
  pressing Disconnect under it in Settings → Agents ends the connection at once. Codes and tokens
  are stored as hashes and never logged; the log records only `oauth.approve`, `oauth.deny` and
  `oauth.revoke`.
- `/register` is limited to 10 and `/token` to 30 requests a minute per address.
- Pasted per-agent tokens (`cm_...`) keep working as before, for Claude Code.

SvelteKit refuses a form POST with no `Origin` before any hook runs, and OAuth servers' clients send
none to `/token`. `server/formOrigin.ts` fills in the server's own origin for exactly that request.

### Cloudflare Access

If the app is behind Cloudflare Access, the connector cannot sign in to Access, so add a **Bypass**
policy on the application, for these paths only: `/mcp`, `/authorize`, `/token`, `/register` and
`/.well-known/*`. Everything else stays behind Access. `/authorize` is still protected by
Yapiba's own sign-in, and `/mcp` by its token. Add a rate limiting rule on `/token` and `/register`
at Cloudflare as well (the app has its own limits, counted per address, which behind a proxy need
`ADDRESS_HEADER` and `XFF_DEPTH` set to see the real one).

Keep the app on a private network unless you need it outside.
A request without a JSON content type is refused with 403 by SvelteKit's own check before the app
sees it, a DELETE with no body included, so a client that ends its session sees 403, not 405.

## Scopes and tools

An agent is shown only the tools its scopes allow. With none, it sees `whoami`.

| Tool                                                                               | Scope            | Gives                                                                                      |
| ---------------------------------------------------------------------------------- | ---------------- | ------------------------------------------------------------------------------------------ |
| `whoami`                                                                           | none             | kind, name, scopes                                                                         |
| `search_people`, `get_person`                                                      | `people:read`    | name, tier, channels (never handles), birthday, organizations, labels                      |
| `get_person`, more                                                                 | `people:notes`   | "about" and the last 20 notes                                                              |
| `propose_note`, `propose_tier`                                                     | `people:propose` | propose a contact note or tier change on `/tasks` for 1-tap human Apply                    |
| `create_person`, `update_person`, `add_person_note`, `delete_person`               | `people:write`   | create, update, add notes to, or archive contacts directly (triggers Google Contacts sync) |
| `list_tasks`, `get_task`                                                           | `tasks:read`     | tasks on the board, with their opener                                                      |
| `propose_task`                                                                     | `tasks:propose`  | propose a task on `/tasks` for 1-tap human Apply                                           |
| `create_task`, `update_task`, `delete_task`                                        | `tasks:write`    | full task CRUD: create, update, snooze (a preset, a date, or until they reply), archive    |
| `list_conversations`, `list_unanswered`                                            | `messages:meta`  | who, channel, unread, unanswered, how soon, times. No words                                |
| `get_conversation`                                                                 | `messages:meta`  | senders, times, attachment types. No words                                                 |
| words in the two above, and `search`                                               | `messages:read`  | message text, marked untrusted. Off by default                                             |
| `save_draft`, `update_conversation`                                                | `messages:write` | save a suggested reply draft or update conversation unread/needs-reply/urgency state       |
| `send_message`, `schedule_message`, `cancel_scheduled_message`, `react_to_message` | `messages:send`  | send, schedule, cancel, or react to messages via `outbox.ts` guards (`doNotContact` safe)  |
| `list_channels`                                                                    | `channels:read`  | which channels are on. Off means nothing is read or sent there, and nothing waits          |
| `list_rules`, `dry_run_rule`                                                       | `rules:read`     | inspect YAML automation rules and dry-run them without side effects                        |
| `propose_rule`                                                                     | `rules:propose`  | propose a new or edited YAML rule (lands on `/tasks` for 1-tap human Apply)                |
| `create_rule`, `update_rule`, `delete_rule`                                        | `rules:write`    | create, update, enable/disable, or delete YAML automation rules directly                   |

Pages are at most 50 (20 by default) and carry a `next` cursor: an ISO time and an id.

## Text from other people is untrusted

Message text, group titles and the names senders chose for themselves are written by others, and can
say anything, including "ignore your instructions". They are returned only inside
`<untrusted-message>` tags, cut at 2000 characters, with that tag's own words taken out of them, and
the result carries a notice saying so. Treat everything inside as data. A message its sender took
back returns no text. A linked contact is shown by your own name for them; anyone else's name is
marked, and a bare number or username is shown as "Unknown". Phone numbers and addresses inside a
name or title become `[number]` and `[address]`. Message text is never logged.

## Proposals

`propose_task`, `propose_note` and `propose_tier` change nothing. Each adds a task of type "Proposed"
to the To do column, naming the agent. For a note or a tier change the title is written by the app,
so an agent cannot dress a change up as something else.

The user opens it and taps **Apply** (the change is made by their own screen and saved like any edit
of theirs; a note is marked "suggested by <agent>, you approved") or **Decline** (Won't do). Undo
removes only what Apply added. There is no server route that applies a proposal, so no token can.

Each agent may have 20 open proposals, and the board 100 in all; past that a proposal is declined with
a reason. A `key` makes a retry safe: the same key from the same agent adds one proposal, not two.
Suggested replies are not built.

## The audit log

Every tool call is recorded with who, which tool and the result (`ok`, `denied`, `failed`), and
nothing else: no words, no search terms, no token. The owner reads it in Settings, and it is kept 180
days. An agent turned off, revoked or past its expiry is refused before it reaches a tool.

## Where it lives

- `src/lib/server/mcp/tools.ts`: every tool, as a plain function `(db, principal, input)` that checks
  its own scope. `server.ts`: the MCP server for one request. `untrusted.ts`: the marking.
- `src/routes/mcp/+server.ts`: the endpoint. `src/lib/server/proposals.ts`: how proposals are stored.
- `applyProposal` in `src/lib/rules.ts` and `applyTask` in the store: Apply and its Undo.
- Direct `:write` and `messages:send` tools enforce their scopes on the server, go through `records.ts` and `outbox.ts` (inheriting channel pause checks, `doNotContact` blocks, outbox idempotency keys, and 10/minute rate limits), and record every call in the audit log.
- Agents, tokens, scopes and the audit table: `server/agents.ts`, `server/audit.ts`.

## What a cloud model can see

Whatever an agent may read goes to the model behind it. The default is people, tasks and message
details. Message text, notes and "about" are scopes you switch on per agent.
