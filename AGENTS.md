# Yapiba agent rules

Read `CLAUDE.md` for the stack, layout, safety rules and style. The rules below apply to every
agent working here.

## Git and worktrees

- Work in your stream's worktree, `.claude/worktrees/<stream>`, on branch `claude/<stream>`, not in
  the main checkout.
- Commit once `npm run lint`, `npm run check`, `npm test` and `npm run build` pass, and screen
  changes have been checked at desktop and phone sizes.
- Ask before any push, before merging into `main`, and before removing a worktree or branch.
- Open a pull request rather than merging into `main` locally.

## Versioning

- `package.json` `"version"` is the only source of the version. Do not bump it on feature branches.
- Release on a clean `main` with `npm run release -- <patch|minor|major>`, after asking.

## Safety

- Develop with `npm run dev:sample` and a temporary `YAP_DATA_DIR`. Never use real accounts, tokens
  or messages, and never delete or move `.data/db`.
- Sends and writes by agents or automations need an explicit MCP scope or an enabled YAML rule, and
  always pass the channel and outbox guards.
- Never commit real personal data, tokens or session cookies.
