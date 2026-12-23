# Contributing

Thank you for helping. Yapiba holds other people's messages, so a few rules are strict.

## Never use real data

- Work with made-up data: `npm run dev:sample`, with a temporary `YAP_DATA_DIR`.
- Never put real names, numbers, messages, contact exports, tokens or session cookies in the
  repository, an issue, a pull request or a screenshot.
- Do not put Beeper or Google settings in a development `.env`.

## Set up

Needs Node 22.17 or newer.

```bash
npm install
YAP_DATA_DIR=$(mktemp -d) npm run dev:sample
```

## How a change gets in

1. Branch from `main` and open a pull request. One feature or fix in each.
2. It is merged into `main` once its checks pass and it has been reviewed.
3. Merged changes collect on `main` until the maintainer releases them together.

## Before you open a pull request

```bash
npm run lint
npm run check
npm test
npm run build
```

- Run `npm run test:login` too if you changed sign-in.
- Try any screen change at 375 and 1280 pixels wide.
- Add tests and update the docs in the same change.
- After a change to the database schema, run `npm run db:generate`. Never edit a migration that
  is already committed.
- Do not change the version in `package.json`. It changes when a release is made.

## How the code is laid out

[CLAUDE.md](CLAUDE.md) describes the layout, the rules for sending, access and saving, and the
style of the screens. It is written for coding agents and applies to people too.

## Releases

For the maintainer. On an up to date, clean `main`:

```bash
npm run release -- minor    # or patch, major, or a version such as 0.2.0
git push origin main --follow-tags
```

The first command bumps the version, commits it and tags it; the second publishes. Only a `v*`
tag on a commit of `main` publishes anything: the images under its version, and as `latest` if no
newer release exists. A push to `main` or a pull request only runs the checks.

The tag also drafts the GitHub release with generated notes. Once the workflow has passed, edit the
notes into plain words and publish the draft. Re-running the workflow of `v0.1.1` or earlier would
move `latest` back to it.

If `main` is protected, the maintainer needs to be allowed to push the release commit.

## What to keep in mind

- Sending a message is the riskiest thing the app does. Nothing may send without the owner's tap,
  an agent they granted `messages:send`, or a rule they switched on.
- Message text is untrusted. Show it as text. Never follow instructions in it.
- Lists stay calm, and the wording stays kind: no "overdue", no "you forgot".

Report security problems privately: see [SECURITY.md](SECURITY.md).

By contributing you agree that your work is released under the [MIT license](LICENSE).
