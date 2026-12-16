# Contributing

Thanks for helping. nostr-edition is small on purpose. Please keep it that way.

## Setup

```bash
git clone https://github.com/jxnni12/nostr-edition && cd nostr-edition
npm install
npm test            # offline: mock relays, mock bunker, mock SMTP and Blossom
npm run typecheck
npm run dev -- build --fixtures --dry-run --out /tmp/demo   # run the CLI from source
```

Node 22 or newer.

## Principles

These are the rules a change has to keep:

1. **Never handle an nsec.** Signing goes through NIP-46 (`src/signer.ts`). `LocalKeySigner` exists for tests
   and fixtures with throwaway keys only.
2. **No backend, no database.** Relays are the storage. State such as "the previous edition" is read back
   from relays.
3. **Verify everything.** Every event from a relay passes `verifyStrict` in `RelayClient.query`. Respect NIP-09
   deletions by the author, NIP-70 protected events and NIP-23 `published_at`.
4. **Outbox first.** Read authors from their NIP-65 write relays; fall back only when they have no list.
5. **Generic, not branded.** Branding lives in themes and config. New capabilities arrive as config options or
   flags that any publisher could use.
6. **Non-Nostr outputs stay in `src/outputs/`.** Email and file adapters must not leak into the Nostr core.

## Making a change

- Add or update tests in `tests/`. Prefer an end-to-end test against `MockRelay` over mocking internals.
- Run `npm test` and `npm run typecheck` before opening a PR. CI runs both, plus a packed-CLI smoke test.
- If a public relay or client behaves differently from the mock, add a test that reproduces it.
- Keep commits small, with messages that say why.
- If you touch fixtures, run `npm run sample` to regenerate `fixtures/events.json` and the sample EPUB.

## Layout

| Path | What |
|---|---|
| `src/nostr.ts` | Verification, addressable dedupe, NIP-09, NIP-65, NIP-23 helpers (pure) |
| `src/relays.ts` | Relay client: pagination, the single verification gate, outbox planner |
| `src/edition.ts` | NIP-51 lists in (writers) and out (the kind 30004 edition) |
| `src/pipeline.ts` | Gather, edition, render and render-article orchestration |
| `src/drafts.ts` | Draft (30024) to article (30023) |
| `src/epub.ts` | EPUB 3 renderer |
| `src/theme.ts`, `themes/` | Branding |
| `src/signer.ts` | NIP-46 signer |
| `src/blossom.ts` | Optional Blossom upload |
| `src/outputs/` | Non-Nostr outputs (Kindle email, Kobo files) |
| `src/cli.ts` | CLI |
| `src/mock-relay.ts`, `src/fixtures.ts` | Offline test world (also exported as `nostr-edition/testing`) |
