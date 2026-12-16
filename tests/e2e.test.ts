import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { editionUploadAndSign } from '../src/publish.js';
import { editionArticleCoords, editionNaddr } from '../src/edition.js';
import { fixtureKey, FIXTURE_NOW } from '../src/fixtures.js';
import { verifyStrict } from '../src/nostr.js';
import { RelayClient } from '../src/relays.js';
import { LocalKeySigner } from '../src/signer.js';
import { collectForEdition, editionFrom, epubFor, gather, publishTargets } from '../src/pipeline.js';
import { THEME, startWorld, silent, type World } from './helpers.js';

let world: World | undefined;
let client: RelayClient | undefined;
afterEach(async () => {
  client?.close();
  await world?.stop();
});

async function epubText(buf: Buffer) {
  const zip = await JSZip.loadAsync(buf);
  const names = Object.keys(zip.files);
  let text = '';
  for (const n of names) if (n.endsWith('.xhtml')) text += await zip.file(n)!.async('string');
  return { zip, names, text };
}

function epubcheck(buf: Buffer): { ran: boolean; valid?: boolean; out?: string } {
  const dir = mkdtempSync(join(tmpdir(), 'epc-'));
  const f = join(dir, 'x.epub');
  writeFileSync(f, buf);
  try {
    const out = execFileSync('python3', ['-c',
      'import sys;from epubcheck import EpubCheck;r=EpubCheck(sys.argv[1]);print(r.valid);[print(m) for m in r.messages]', f],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return { ran: true, valid: out.trim().startsWith('True'), out };
  } catch {
    return { ran: false };
  }
}

describe('end to end: mock relays -> edition event -> relays -> EPUB', () => {
  it('builds, signs, publishes and re-renders the edition', async () => {
    world = await startWorld();
    client = new RelayClient();
    const cfg = world.cfg;

    // 1. Curate from relays.
    const g = await gather(client, cfg, FIXTURE_NOW, silent);
    const titles = g.articles.map((e) => e.tags.find((t) => t[0] === 'title')?.[1]);
    expect(titles).toEqual(world.fx.expectTitles); // newest first
    for (const bad of ['Measure Twice (OLD DRAFT)', 'Stale Article (too old)', 'Retracted Article',
      'Old Essay (edited today)', 'Protected Article', 'Tampered Article', 'Impersonated Article']) {
      expect(titles).not.toContain(bad);
    }

    // 2. Edition = NIP-51 curation set, signed by the editor (throwaway fixture key here).
    const template = editionFrom(g, cfg, FIXTURE_NOW, THEME);
    expect(template.kind).toBe(30004);
    expect(editionArticleCoords(template)).toHaveLength(3);
    const epub = await epubFor(template, g, cfg, THEME);
    const signed = await editionUploadAndSign({ client, cfg, signer: new LocalKeySigner(fixtureKey('editor')), template,
      epub, editor: g.editorPubkey, log: silent });
    expect(verifyStrict(signed)).toBe(true);
    expect(signed.pubkey).toBe(world.fx.editorPubkey);

    // 3. Publish to the editor's NIP-65 write relays.
    const targets = await publishTargets(client, cfg, signed.pubkey);
    expect(targets).toEqual([world.a.url]);
    expect((await client.publish(targets, signed)).ok).toEqual([world.a.url]);

    // 4. A fresh client renders the edition from its naddr alone.
    client.close();
    client = new RelayClient();
    const r = await collectForEdition(client, cfg, editionNaddr(signed, [world.a.url]), silent);
    expect(r.edition.id).toBe(signed.id);
    const rendered = await epubFor(r.edition, r, cfg, THEME);
    const { names, text, zip } = await epubText(rendered);

    expect(await zip.file('mimetype')!.async('string')).toBe('application/epub+zip');
    expect(names[0]).toBe('mimetype');
    for (const t of world.fx.expectTitles) expect(text).toContain(t.replace(/,/g, ','));
    expect(text).toContain('Fixture Carpenter'); // author names from kind 0 (latest)
    expect(text).not.toContain('Old Name');
    expect(text).not.toContain('OLD DRAFT');
    expect(text).not.toContain('<script');
    expect(text).toContain('[A chart that will not load]');
    expect(text).toContain('nostr:naddr1');
    expect(text).toContain('Lightning address: carpenter@example.com');
    expect(text).toContain('has not published a Lightning address'); // hiker
    expect(names.filter((n) => /qr-naddr-\d\.png$/.test(n))).toHaveLength(3);
    expect(names.filter((n) => /qr-ln-\d\.png$/.test(n))).toHaveLength(2);
    expect(names).toContain('OEBPS/images/cover.png');

    const check = epubcheck(rendered);
    if (check.ran) expect(check.valid, check.out).toBe(true);
    else console.warn('EPUBCheck not available; skipped validation');
  });

  it('refuses to sign when the signer is not the configured editor', async () => {
    world = await startWorld();
    client = new RelayClient();
    const g = await gather(client, world.cfg, FIXTURE_NOW, silent);
    const template = editionFrom(g, world.cfg, FIXTURE_NOW, THEME);
    await expect(editionUploadAndSign({ client, cfg: world.cfg, signer: new LocalKeySigner(fixtureKey('impostor')),
      template, epub: Buffer.from(''), editor: g.editorPubkey, log: silent })).rejects.toThrow(/does not match/);
  });
});
