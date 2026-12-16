import { afterEach, describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { buildEditionTemplate, editionArticleCoords } from '../src/edition.js';
import { fixtureKey, FIXTURE_NOW } from '../src/fixtures.js';
import { tagValue } from '../src/nostr.js';
import { RelayClient } from '../src/relays.js';
import { LocalKeySigner } from '../src/signer.js';
import { editionFrom, epubFor, gather, nextIssue } from '../src/pipeline.js';
import { THEME, startWorld, silent, type World } from './helpers.js';

let world: World | undefined;
let client: RelayClient | undefined;
afterEach(async () => { client?.close(); await world?.stop(); world = client = undefined; });

describe('issue numbers', () => {
  it('starts at 1 and follows the previous edition', () => {
    expect(nextIssue(undefined)).toBe(1);
    expect(nextIssue({ tags: [['issue', '7']] })).toBe(8);
    expect(nextIssue({ tags: [['issue', 'seven']] })).toBe(1);
  });

  it('numbers the edition from the previous one on relays, and --issue overrides it', async () => {
    world = await startWorld();
    client = new RelayClient();
    const prev = buildEditionTemplate({ title: 'X', dateLabel: '2026-12-15', idPrefix: world.cfg.idPrefix,
      createdAt: FIXTURE_NOW - 86400, articles: [], issue: 41 });
    world.a.seed([await new LocalKeySigner(fixtureKey('editor')).signEvent(prev)]);
    const cfg = { ...world.cfg, issueNumbers: true };
    const g = await gather(client, cfg, FIXTURE_NOW, silent);
    expect(tagValue(editionFrom(g, cfg, FIXTURE_NOW, THEME), 'issue')).toBe('42');
    expect(tagValue(editionFrom(g, cfg, FIXTURE_NOW, THEME, { issue: 100 }), 'issue')).toBe('100');
    expect(tagValue(editionFrom(g, world.cfg, FIXTURE_NOW, THEME), 'issue')).toBeUndefined(); // off by default
    expect(() => buildEditionTemplate({ title: 'X', dateLabel: 'd', idPrefix: 'p', createdAt: 1, articles: [], issue: 0 }))
      .toThrow(/positive integer/);
  });
});

describe("editor's note", () => {
  it('is stored as the NIP-51 description and rendered as the first chapter', async () => {
    world = await startWorld();
    client = new RelayClient();
    const g = await gather(client, world.cfg, FIXTURE_NOW, silent);
    const tpl = editionFrom(g, { ...world.cfg, issueNumbers: true }, FIXTURE_NOW, THEME,
      { note: 'Three pieces today. **Read the hiker first.**' });
    expect(tagValue(tpl, 'description')).toBe('Three pieces today. **Read the hiker first.**');
    expect(editionArticleCoords(tpl)).toHaveLength(3);

    const zip = await JSZip.loadAsync(await epubFor(tpl, g, world.cfg, THEME));
    const note = await zip.file('OEBPS/editor-note.xhtml')!.async('string');
    expect(note).toContain('<strong>Read the hiker first.</strong>');
    const opf = await zip.file('OEBPS/content.opf')!.async('string');
    const spine = [...opf.matchAll(/<itemref idref="([^"]+)"/g)].map((m) => m[1]);
    expect(spine.slice(0, 4)).toEqual(['cover', 'contents', 'editor-note', 'article-1']);
    const contents = await zip.file('OEBPS/contents.xhtml')!.async('string');
    expect(contents).toContain('No. 1 · ');
  });

  it('is absent unless given', async () => {
    world = await startWorld();
    client = new RelayClient();
    const g = await gather(client, world.cfg, FIXTURE_NOW, silent);
    const tpl = editionFrom(g, world.cfg, FIXTURE_NOW, THEME);
    expect(tagValue(tpl, 'description')).toBeUndefined();
    const zip = await JSZip.loadAsync(await epubFor(tpl, g, world.cfg, THEME));
    expect(zip.file('OEBPS/editor-note.xhtml')).toBeNull();
  });
});
