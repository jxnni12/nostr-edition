import { afterEach, describe, expect, it } from 'vitest';
import * as nip19 from 'nostr-tools/nip19';
import { buildEditionTemplate } from '../src/edition.js';
import { fixtureKey, fixturePubkey, FIXTURE_NOW } from '../src/fixtures.js';
import { tagValue, type NostrEvent } from '../src/nostr.js';
import { RelayClient } from '../src/relays.js';
import { LocalKeySigner } from '../src/signer.js';
import { gather } from '../src/pipeline.js';
import { startWorld, silent, type World } from './helpers.js';

let world: World | undefined;
let client: RelayClient | undefined;
afterEach(async () => { client?.close(); await world?.stop(); world = client = undefined; });

const titles = (evs: NostrEvent[]) => evs.map((e) => tagValue(e, 'title'));

/** A previous edition by the fixture editor, `hoursAgo` before FIXTURE_NOW, listing `articles`. */
async function previousEditionEvent(w: World, hoursAgo: number, articles: NostrEvent[]) {
  const t = FIXTURE_NOW - hoursAgo * 3600;
  const tpl = buildEditionTemplate({ title: 'X', dateLabel: '2026-12-15', idPrefix: w.cfg.idPrefix, createdAt: t,
    articles: articles.map((event) => ({ event })) });
  return new LocalKeySigner(fixtureKey('editor')).signEvent(tpl);
}

describe('sources', () => {
  it('takes writers from npubs alone (no list)', async () => {
    world = await startWorld();
    client = new RelayClient();
    const cfg = { ...world.cfg, writerList: '', authors: [nip19.npubEncode(fixturePubkey('economist'))] };
    const g = await gather(client, cfg, FIXTURE_NOW, silent);
    expect(g.writers).toEqual([fixturePubkey('economist')]);
    expect(titles(g.articles)).toEqual(['Small Is Sturdy']);
  });

  it('filters by t tag, case-insensitively', async () => {
    world = await startWorld();
    client = new RelayClient();
    const g = await gather(client, { ...world.cfg, tags: ['mountains'] }, FIXTURE_NOW, silent);
    expect(titles(g.articles)).toEqual(['First Tracks Before Dawn']);
  });

  it('window "since-previous" starts at the previous edition and skips what it already ran', async () => {
    world = await startWorld();
    client = new RelayClient();
    // Everything from the last 24h, to find the events to put in the previous edition.
    const all = await gather(client, world.cfg, FIXTURE_NOW, silent);
    const sturdy = all.articles.find((e) => tagValue(e, 'title') === 'Small Is Sturdy')!;
    // Previous edition 2h ago that already ran "Small Is Sturdy" (published exactly 2h ago).
    world.a.seed([await previousEditionEvent(world, 2, [sturdy])]);

    const g = await gather(client, { ...world.cfg, window: 'since-previous' }, FIXTURE_NOW, silent);
    expect(g.previous).toBeDefined();
    expect(g.windowStart).toBe(FIXTURE_NOW - 2 * 3600);
    expect(titles(g.articles)).toEqual(['Measure Twice, Publish Once']);
  });

  it('window "since-previous" falls back to lookbackHours when there is no previous edition', async () => {
    world = await startWorld();
    client = new RelayClient();
    const g = await gather(client, { ...world.cfg, window: 'since-previous' }, FIXTURE_NOW, silent);
    expect(g.previous).toBeUndefined();
    expect(g.windowStart).toBe(FIXTURE_NOW - 24 * 3600);
    expect(g.articles).toHaveLength(3);
  });

  it('window "since-previous" never reaches back further than lookbackHours', async () => {
    world = await startWorld();
    client = new RelayClient();
    world.a.seed([await previousEditionEvent(world, 100, [])]);
    const g = await gather(client, { ...world.cfg, window: 'since-previous' }, FIXTURE_NOW, silent);
    expect(g.windowStart).toBe(FIXTURE_NOW - 24 * 3600);
  });
});
