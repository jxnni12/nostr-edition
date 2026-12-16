# nostr-edition

Publish editions from Nostr long-form writing. An edition can be curated from many writers (a daily paper)
or made from one author's own work (a personal paper).

The edition is itself a Nostr event: a signed NIP-51 curation set (kind 30004) that lists articles by address.
Any Nostr client can open it. The EPUB, with a zap QR code after every article, is one way to read it. Email to
Kindle and a Kobo file are optional extras. There is no server and no database: relays are the backend.

```
writers (NIP-51 list / npubs / NIP-05) ──► NIP-65 outbox lookup ──► kind 30023 articles (+ kind 5 deletions, kind 0 profiles)
                                                                       verify · latest per d · drop deleted · filter by t / window
                                                                                    │
                      kind 30004 edition (issue no., editor's note) ◄───────────────┘
                              signed via NIP-46
                     │                 │                    │
              any Nostr client    EPUB renderer ──► Blossom (optional, sha256 on the edition)
                                       │
                          outputs/: email to Kindle · Kobo file
```

## Quick start (60 seconds, offline)

```bash
npx nostr-edition build --fixtures --dry-run --out demo
open demo/edition-*.epub          # or drop it on your e-reader
```

`--fixtures` runs against built-in mock relays with throwaway keys, so you can see the output before you set up
anything.

Before the first npm release, run from a clone instead:

```bash
git clone https://github.com/jxnni12/nostr-edition && cd nostr-edition
npm install && npm run dev -- build --fixtures --dry-run --out demo
```

Against real relays, with no signing and nothing published:

```bash
cat > nostr-edition.config.json <<'JSON'
{ "authors": ["npub1...", "someone@example.com"], "lookbackHours": 168 }
JSON
npx nostr-edition build --dry-run
```

To publish, add `editor` (your npub or NIP-05) and set up a NIP-46 signer (see [Signing](#signing-nip-46)),
then run without `--dry-run`. The command prints the edition's `naddr` and an njump.me link.

## Commands

| Command | Does |
|---|---|
| `build` | Gathers articles, builds the edition (kind 30004), renders the EPUB, signs and publishes |
| `render <naddr>` | Renders any edition (yours or someone else's) to EPUB |
| `render-article <naddr>` | Renders one article (kind 30023) to EPUB, with zap QR codes |
| `publish-draft <naddr\|d-tag>` | Publishes a draft (kind 30024) as an article (kind 30023) with the same d-tag, via NIP-46 |
| `client-key` | Prints a fresh NIP-46 client key for this app (not your nsec) |

| Flag | Meaning |
|---|---|
| `--config <file>` | Config JSON (default `nostr-edition.config.json` if present, else built-in defaults) |
| `--theme <file>` | Theme JSON, overriding the config's theme |
| `--out <dir>` / `--name <base>` | Output directory and file base name |
| `--dry-run` | Build and render, but sign and publish nothing |
| `--send-kindle` | Email the EPUB to Kindle (any EPUB command) |
| `--note <file\|text>` | Editor's note for `build`: the first chapter, stored as the edition's NIP-51 `description` |
| `--issue <n>` | Issue number for `build` (otherwise automatic when `issueNumbers` is on) |
| `--now <unix>` | Build as if it were this time |
| `--fixtures` | Offline demo world |

## Config

Every key is optional. Unset keys use the defaults in [`src/config.ts`](src/config.ts).

| Key | Default | |
|---|---|---|
| `editor` | | Your NIP-05, npub or hex. The signer must match it. Needed for `since-previous` and issue numbers |
| `writerList` | | `naddr` of a NIP-51 people list (30000), follow pack (39089) or contact list (3) |
| `authors` | `[]` | npubs, NIP-05s or hex keys, added to the list (or used alone) |
| `tags` | `[]` | Only include articles with one of these `t` tags (case-insensitive) |
| `window` | `"lookback"` | `"lookback"`: the last `lookbackHours`. `"since-previous"`: since your previous edition (at most `lookbackHours`), skipping articles it already ran |
| `lookbackHours` | `24` | |
| `maxArticles` | `10` | |
| `timezone` | `"UTC"` | For the edition date and article dates |
| `idPrefix` | `"edition"` | Editions use the d-tag `<idPrefix>-YYYY-MM-DD` |
| `issueNumbers` | `false` | Number each edition as the previous edition's `issue` + 1 |
| `theme` | default | Path to a theme JSON (relative to the config) or an inline theme |
| `indexRelays` | purplepag.es, … | Where relay lists, profiles and lists are looked up |
| `fallbackRelays` | damus, nos.lol, primal | For authors with no NIP-65 list |
| `publishRelays` | `[]` | Extra relays to publish to (your NIP-65 write relays are always used) |
| `maxRelaysPerAuthor` | `3` | |
| `fetchImages` | `true` | Embed remote JPEG/PNG/GIF images (≤ 3 MB) in the EPUB |
| `blossom` | off | `{ "enabled": true, "servers": [...] }` uploads the EPUB and adds `imeta` to the edition |
| `outputs` | | `{ "dir", "kobo", "kindle": { SMTP host/port and env var names } }` |

Examples: [a curated multi-writer daily](examples/curated-daily/nostr-edition.config.json) and
[a single-author paper](examples/single-author/nostr-edition.config.json) with its own theme.

### Themes

Branding is a theme, not code:

```json
{
  "title": "The Daily Relay",
  "subtitle": "Long-form writing from Nostr",
  "coverImage": "cover.jpg",
  "css": "paper.css",
  "footer": "Until tomorrow. *Zap the writers you enjoyed.*",
  "language": "en"
}
```

Paths are relative to the theme file. `css` is appended after the [default theme](themes/default/style.css), so it
only needs the rules it changes. Without `coverImage` a clean text cover is generated. `footer` is markdown and
appears at the end of the edition.

## Signing (NIP-46)

nostr-edition never asks for or handles an nsec. It signs through a remote signer ("bunker").

1. Keep your key in an always-on bunker (nsec.app, nsecBunker, or self-hosted). A phone signer such as Amber works
   only while the phone is awake.
2. Run `npx nostr-edition client-key` to get a key for this app's client identity. It is not your nsec.
3. Set `NOSTR_BUNKER_URL` (the `bunker://…` URL from your signer) and `NOSTR_CLIENT_SECRET` (the client key).
   Approve the connection once in the signer. If you can, restrict it to kinds 30004, 30023 and 24242.
4. Before signing, the run checks that the bunker's pubkey matches `editor` (for drafts, the draft's author).

See [`.env.example`](.env.example).

## Outputs (non-Nostr)

`src/outputs/` (exported as `nostr-edition/outputs`) handles e-readers that can't read Nostr:

- **Kindle:** `--send-kindle` emails the EPUB. Set `SMTP_USERNAME`, `SMTP_PASSWORD`, `KINDLE_FROM_EMAIL` and
  `KINDLE_EMAIL`, and add the sender to Amazon's Approved Personal Document E-mail List.
- **Kobo:** `"outputs": { "kobo": true }` also writes a `.kepub.epub`. Or enable Blossom and open the EPUB URL
  in the Kobo browser.

To publish on a schedule, see the [GitHub Actions example](examples/github-actions/daily-edition.yml).

## Library

```ts
import { loadConfig, resolveTheme, RelayClient, gather, editionFrom, epubFor } from 'nostr-edition';

const cfg = loadConfig('nostr-edition.config.json');
const theme = await resolveTheme(cfg.theme);
const client = new RelayClient();
const g = await gather(client, cfg, Math.floor(Date.now() / 1000), console.error);
const edition = editionFrom(g, cfg, Math.floor(Date.now() / 1000), theme, { note: 'Hello' });
const epub = await epubFor(edition, g, cfg, theme);
client.close();
```

`nostr-edition/testing` exports `MockRelay` (an in-memory NIP-01 relay), the fixtures and a throwaway-key signer
for your own tests.

## NIPs used

| NIP | Used for |
|---|---|
| 01 | Event format, id and signature verification, REQ/EOSE, replaceable and addressable rules |
| 05 | Resolve writers and the editor from `name@domain` |
| 09 | Honour authors' deletion requests (`e` and `a`); deletions by anyone else are ignored |
| 19 / 21 | `naddr` for lists, articles and editions; `nostr:` URIs in the QR codes |
| 23 | Long-form articles (30023) and drafts (30024); `published_at` keeps edited old posts out of new editions |
| 46 | Remote signing: your nsec never touches this tool or CI |
| 51 | Input: people lists (30000), follow packs (39089). Output: the edition as a curation set (30004) with `a` tags, `description` for the editor's note |
| 57 | Zaps: the QR opens the article in a client, so zaps carry the article's `a` tag |
| 65 | Outbox model: read each writer from their write relays; publish to the signer's write relays |
| 70 | Protected articles (`["-"]`) are not redistributed |
| B7 / 92 | Optional Blossom upload of the EPUB; `imeta` (url, sha256, size, mime) on the edition |

## Limitations

- Private (encrypted) list entries are ignored; only public `p` tags count.
- Pagination stops if more than `pageSize` events on one relay share a timestamp.
- Remote images are embedded as-is (not greyscaled or resized); anything else becomes `[alt text]`.
- The Lightning QR is `lightning:<lud16>`. Most wallets accept a Lightning address there, but not all.
- Not implemented: zap splits to the editor, paid editions, read receipts.

## Licence

MIT. See [LICENSE](LICENSE). Contributions welcome: see [CONTRIBUTING.md](CONTRIBUTING.md).
