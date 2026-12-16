#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { generateSecretKey } from 'nostr-tools/pure';
import { bytesToHex } from 'nostr-tools/utils';
import { loadConfig, resolvePubkey, type Config } from './config.js';
import { KIND_DRAFT, articleFromDraft, articlePublishTargets, fetchLatest } from './drafts.js';
import { editionNaddr } from './edition.js';
import { buildFixtures, fixtureKey, FIXTURE_NOW } from './fixtures.js';
import { MockRelay } from './mock-relay.js';
import { KIND_LONG_FORM, naddrFor, tagValue } from './nostr.js';
import { fileBaseName, sendToKindle, writeFiles } from './outputs/index.js';
import { editionUploadAndSign } from './publish.js';
import { RelayClient } from './relays.js';
import { LocalKeySigner, signerFromEnv, type Signer } from './signer.js';
import { resolveTheme } from './theme.js';
import {
  articleEpub, collectArticle, collectForEdition, dateLabel, decodeNaddrOfKind, editionFrom, epubFor, gather,
  publishTargets,
} from './pipeline.js';

const HELP = `nostr-edition: publish editions from Nostr long-form writing

Usage:
  nostr-edition build                      Curate an edition (kind 30004), render the EPUB, sign + publish
  nostr-edition render <naddr>             Render any edition (kind 30004) to EPUB
  nostr-edition render-article <naddr>     Render one article (kind 30023) to EPUB
  nostr-edition publish-draft <naddr|d>    Publish a draft (kind 30024) as an article (kind 30023)
  nostr-edition client-key                 Print a fresh NIP-46 client key (NOT your nsec)

Options:
  --config <file>    Config JSON (default: nostr-edition.config.json if present, else built-in defaults)
  --theme <file>     Theme JSON, overriding the config's theme
  --out <dir>        Output directory (default: config outputs.dir, "output")
  --name <base>      Output file base name
  --dry-run          Build and render, but sign and publish nothing
  --send-kindle      Email the EPUB to Kindle (SMTP settings from env)
  --note <file|text> Editor's note for build (markdown file, or the text itself)
  --issue <n>        Issue number for build (overrides the automatic one)
  --now <unix>       Pretend it is this time (for build)
  --fixtures         Offline demo against built-in mock relays and throwaway keys
  -h, --help         Show this help
  -v, --version      Show the version

Signing is NIP-46 only: set NOSTR_BUNKER_URL and NOSTR_CLIENT_SECRET. Your nsec never touches this tool.`;

const log = (m: string) => console.error(`[nostr-edition] ${m}`);
const njump = (naddr: string) => `https://njump.me/${naddr}`;

function version(): string {
  return (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version;
}

async function fixtureWorld(cfg: Config) {
  const a = new MockRelay({ port: 7771 });
  const b = new MockRelay({ port: 7772 });
  await a.start();
  await b.start();
  const fx = buildFixtures(a.url, b.url);
  a.seed(fx.index);
  b.seed(fx.outbox);
  Object.assign(cfg, {
    editor: fx.editorPubkey, writerList: fx.writerList, authors: [], indexRelays: [a.url],
    fallbackRelays: [a.url], publishRelays: [], fetchImages: false, blossom: { enabled: false, servers: [] },
  });
  log(`fixture mode: mock relays ${a.url} (index/fallback) and ${b.url} (one writer's outbox); throwaway keys`);
  return { stop: async () => { await a.stop(); await b.stop(); } };
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      config: { type: 'string' },
      theme: { type: 'string' },
      out: { type: 'string' },
      name: { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
      'send-kindle': { type: 'boolean', default: false },
      note: { type: 'string' },
      issue: { type: 'string' },
      now: { type: 'string' },
      fixtures: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
      version: { type: 'boolean', short: 'v', default: false },
    },
  });
  if (values.version) return console.log(version());
  const cmd = positionals[0];
  if (values.help || !cmd || cmd === 'help') return console.log(HELP);
  if (cmd === 'client-key') return console.log(bytesToHex(generateSecretKey()));
  if (!['build', 'render', 'render-article', 'publish-draft'].includes(cmd)) throw new Error(`unknown command "${cmd}" (see --help)`);

  const cfg = loadConfig(values.config ?? 'nostr-edition.config.json', !!values.config);
  if (values.theme) cfg.theme = values.theme;
  const world = values.fixtures ? await fixtureWorld(cfg) : undefined;
  const now = Number(values.now ?? (values.fixtures ? FIXTURE_NOW : Math.floor(Date.now() / 1000)));
  if (!Number.isInteger(now)) throw new Error('--now must be a unix timestamp');
  const outDir = values.out ?? cfg.outputs.dir;
  const client = new RelayClient({ log });
  // Fixture mode signs with the throwaway fixture editor key; real runs use the NIP-46 bunker.
  const getSigner = async (): Promise<Signer> =>
    values.fixtures ? new LocalKeySigner(fixtureKey('editor')) : signerFromEnv(client.pool);

  /** Non-Nostr outputs for any rendered EPUB. */
  const deliver = async (epub: Buffer, base: string, subject: string) => {
    const files = writeFiles(outDir, base, epub, cfg.outputs.kobo);
    log(`wrote ${files.join(', ')}`);
    if (values['send-kindle']) log(`sent to Kindle (${await sendToKindle(cfg.outputs.kindle, epub, `${base}.epub`, subject)})`);
  };

  try {
    if (cmd === 'publish-draft') {
      const ref = positionals[1];
      if (!ref) throw new Error('usage: publish-draft <naddr|d-tag>');
      let author: string | undefined;
      let d: string;
      let hints: string[] = [];
      if (ref.startsWith('naddr1')) {
        const p = decodeNaddrOfKind(ref, KIND_DRAFT, 'publish-draft');
        [author, d, hints] = [p.pubkey, p.identifier, p.relays];
      } else {
        d = ref;
        author = cfg.editor ? await resolvePubkey(cfg.editor) : undefined;
      }
      const signer = values['dry-run'] ? undefined : await getSigner();
      try {
        author ??= await signer?.getPublicKey();
        if (!author) throw new Error('set `editor` in the config (or pass a draft naddr) to find the draft');
        const draft = await fetchLatest(client, cfg, KIND_DRAFT, author, d, hints);
        if (!draft) throw new Error(`draft "${d}" (kind ${KIND_DRAFT}) not found on the author's relays`);
        const existing = await fetchLatest(client, cfg, KIND_LONG_FORM, author, d, hints);
        const tpl = articleFromDraft(draft, now, existing);
        log(`draft "${tagValue(draft, 'title') ?? d}" -> kind ${KIND_LONG_FORM}${existing ? ' (updating the published version)' : ''}`);
        if (!signer) {
          log('dry run: article left unsigned, nothing published');
          console.log(JSON.stringify({ ...tpl, pubkey: author }, null, 2));
          return;
        }
        if ((await signer.getPublicKey()) !== author) throw new Error('signer pubkey is not the draft author; refusing to sign');
        const signed = await signer.signEvent(tpl);
        const targets = await articlePublishTargets(client, cfg, author);
        const res = await client.publish(targets, signed);
        if (!res.ok.length) throw new Error(`no relay accepted the article (tried ${targets.join(', ')})`);
        const naddr = naddrFor(signed, res.ok);
        log(`published to ${res.ok.length}/${targets.length} relays${res.failed.length ? ` (failed: ${res.failed.join(', ')})` : ''}`);
        console.log(`nostr:${naddr}\n${njump(naddr)}`);
      } finally {
        await signer?.close?.();
      }
      return;
    }

    const theme = await resolveTheme(cfg.theme);
    mkdirSync(outDir, { recursive: true });

    if (cmd === 'render') {
      const naddr = positionals[1];
      if (!naddr) throw new Error('usage: render <naddr>');
      const r = await collectForEdition(client, cfg, naddr, log);
      await deliver(await epubFor(r.edition, r, cfg, theme), values.name ?? (tagValue(r.edition, 'd') || 'edition'),
        tagValue(r.edition, 'title') ?? theme.title);
      return;
    }

    if (cmd === 'render-article') {
      const naddr = positionals[1];
      if (!naddr) throw new Error('usage: render-article <naddr>');
      const r = await collectArticle(client, cfg, naddr, log);
      await deliver(await articleEpub(r, cfg, theme), values.name ?? fileBaseName(tagValue(r.article, 'title'), tagValue(r.article, 'd') ?? ''),
        tagValue(r.article, 'title') ?? 'Article');
      return;
    }

    // build
    const note = values.note && existsSync(values.note) ? readFileSync(values.note, 'utf8') : values.note;
    const issue = values.issue !== undefined ? Number(values.issue) : undefined;
    const g = await gather(client, cfg, now, log);
    const template = editionFrom(g, cfg, now, theme, { note, issue });
    const epub = await epubFor(template, g, cfg, theme);
    const base = values.name ?? `${cfg.idPrefix}-${dateLabel(now, cfg.timezone)}`;

    let edition: object = template;
    if (values['dry-run']) {
      log('dry run: edition left unsigned, nothing published');
    } else {
      const signer = await getSigner();
      try {
        const signed = await editionUploadAndSign({ client, cfg, signer, template, epub, editor: g.editorPubkey, log });
        const targets = await publishTargets(client, cfg, signed.pubkey);
        const res = await client.publish(targets, signed);
        log(`published edition to ${res.ok.length}/${targets.length} relays${res.failed.length ? ` (failed: ${res.failed.join(', ')})` : ''}`);
        const naddr = editionNaddr(signed, res.ok);
        console.log(`nostr:${naddr}\n${njump(naddr)}`);
        edition = signed;
      } finally {
        await signer.close?.();
      }
    }
    writeFileSync(join(outDir, `${base}.json`), JSON.stringify(edition, null, 2) + '\n');
    log(`wrote ${join(outDir, `${base}.json`)}`);
    await deliver(epub, base, tagValue(template, 'title') ?? theme.title);
  } finally {
    client.close();
    await world?.stop();
  }
}

main().catch((e) => {
  log(`error: ${(e as Error).message}`);
  process.exit(1);
});
