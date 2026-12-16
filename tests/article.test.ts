import { afterEach, describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { articleFromDraft, articlePublishTargets, fetchLatest, KIND_DRAFT } from '../src/drafts.js';
import { fixtureKey, fixturePubkey, FIXTURE_NOW } from '../src/fixtures.js';
import { naddrFor, tagValue, verifyStrict } from '../src/nostr.js';
import { RelayClient } from '../src/relays.js';
import { LocalKeySigner } from '../src/signer.js';
import { articleEpub, collectArticle } from '../src/pipeline.js';
import { THEME, startWorld, silent, type World } from './helpers.js';

let world: World | undefined;
let client: RelayClient | undefined;
afterEach(async () => { client?.close(); await world?.stop(); world = client = undefined; });

describe('render-article', () => {
  it("renders one article from its naddr, found via the author's outbox", async () => {
    world = await startWorld();
    client = new RelayClient();
    // Carpenter's article lives only on relay B; the naddr carries no relay hint.
    const coordEv = { kind: 30023, pubkey: fixturePubkey('carpenter'), tags: [['d', 'measure-twice']] };
    const naddr = naddrFor(coordEv as never, []);
    const r = await collectArticle(client, world.cfg, naddr, silent);
    expect(tagValue(r.article, 'title')).toBe('Measure Twice, Publish Once'); // latest revision

    const zip = await JSZip.loadAsync(await articleEpub(r, world.cfg, THEME));
    const names = Object.keys(zip.files);
    expect(names).not.toContain('OEBPS/contents.xhtml');
    expect(names).toContain('OEBPS/article-1.xhtml');
    expect(names.filter((n) => /qr-(naddr|ln)-\d\.png$/.test(n))).toHaveLength(2);
    const about = await zip.file('OEBPS/about.xhtml')!.async('string');
    expect(about).toContain('About this article');
    expect(about).toContain('nostr:naddr1');
    const opf = await zip.file('OEBPS/content.opf')!.async('string');
    expect(opf).toContain('<dc:title>Measure Twice, Publish Once</dc:title>');
    expect(opf).toContain('<dc:creator>Fixture Carpenter</dc:creator>');
  });

  it('rejects an naddr of the wrong kind', async () => {
    world = await startWorld();
    client = new RelayClient();
    await expect(collectArticle(client, world.cfg, world.fx.writerList, silent)).rejects.toThrow(/kind 30023/);
  });
});

describe('publish-draft', () => {
  it('publishes a kind 30024 draft as kind 30023 with the same d tag, keeping published_at on updates', async () => {
    world = await startWorld();
    client = new RelayClient();
    const editor = world.fx.editorPubkey;
    const draft = await fetchLatest(client, world.cfg, KIND_DRAFT, editor, 'weekend-long-read');
    expect(draft?.kind).toBe(KIND_DRAFT);

    const tpl = articleFromDraft(draft!, FIXTURE_NOW);
    expect(tpl.kind).toBe(30023);
    expect(tagValue(tpl, 'd')).toBe('weekend-long-read');
    expect(tagValue(tpl, 'title')).toBe('The Weekend Long Read');
    expect(tagValue(tpl, 't')).toBe('longread');
    expect(tagValue(tpl, 'published_at')).toBe(String(FIXTURE_NOW));
    expect(tpl.content).toBe(draft!.content);

    const signed = await new LocalKeySigner(fixtureKey('editor')).signEvent(tpl);
    expect(verifyStrict(signed)).toBe(true);
    const targets = await articlePublishTargets(client, world.cfg, editor);
    expect(targets).toEqual([world.a.url]); // the editor's NIP-65 write relay
    expect((await client.publish(targets, signed)).ok).toEqual([world.a.url]);

    // Re-publishing a later edit of the draft keeps the first publication time.
    const existing = await fetchLatest(client, world.cfg, 30023, editor, 'weekend-long-read');
    expect(existing?.id).toBe(signed.id);
    const again = articleFromDraft(draft!, FIXTURE_NOW + 3600, existing);
    expect(tagValue(again, 'published_at')).toBe(String(FIXTURE_NOW));
    expect(again.tags.filter((t) => t[0] === 'published_at')).toHaveLength(1);
  });

  it('refuses anything that is not a draft', async () => {
    world = await startWorld();
    client = new RelayClient();
    const art = await fetchLatest(client, world.cfg, 30023, fixturePubkey('economist'), 'small-is-sturdy');
    expect(() => articleFromDraft(art!, FIXTURE_NOW)).toThrow(/kind 30024/);
  });

  it('ignores a draft its author deleted (NIP-09)', async () => {
    world = await startWorld();
    client = new RelayClient();
    const editor = world.fx.editorPubkey;
    const del = await new LocalKeySigner(fixtureKey('editor')).signEvent({ kind: 5, created_at: FIXTURE_NOW, content: '',
      tags: [['a', `${KIND_DRAFT}:${editor}:weekend-long-read`]] });
    world.a.seed([del]);
    expect(await fetchLatest(client, world.cfg, KIND_DRAFT, editor, 'weekend-long-read')).toBeUndefined();
  });
});
