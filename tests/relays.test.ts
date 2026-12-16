import { afterEach, describe, expect, it } from 'vitest';
import { finalizeEvent } from 'nostr-tools/pure';
import { hexToBytes } from 'nostr-tools/utils';
import { fixtureKey, fixturePubkey, FIXTURE_NOW } from '../src/fixtures.js';
import { MockRelay } from '../src/mock-relay.js';
import { RelayClient, planOutbox } from '../src/relays.js';
import { gather } from '../src/pipeline.js';
import type { NostrEvent } from '../src/nostr.js';
import { startWorld, silent, type World } from './helpers.js';

let world: World | undefined;
let client: RelayClient | undefined;
afterEach(async () => {
  client?.close();
  await world?.stop();
  world = client = undefined;
});

describe('outbox relay selection (NIP-65)', () => {
  const rl = (who: string, tags: string[][]) =>
    finalizeEvent({ kind: 10002, created_at: 1, content: '', tags }, hexToBytes(fixtureKey(who))) as NostrEvent;

  it('plans write relays per author, fallback for authors without a list, capped', () => {
    const a = fixturePubkey('a'), b = fixturePubkey('b');
    const lists = new Map([[a, rl('a', [['r', 'wss://w1', 'write'], ['r', 'wss://r1', 'read'], ['r', 'wss://w2'], ['r', 'wss://w3'], ['r', 'wss://w4']])]]);
    const plan = planOutbox([a, b], lists, ['wss://fallback'], 3);
    expect([...plan.keys()].sort()).toEqual(['wss://fallback', 'wss://w1', 'wss://w2', 'wss://w3']);
    expect([...plan.get('wss://w1')!]).toEqual([a]);
    expect([...plan.get('wss://fallback')!]).toEqual([b]);
    expect(plan.has('wss://r1')).toBe(false);
  });

  it("finds an article that exists only on the author's write relay", async () => {
    world = await startWorld();
    client = new RelayClient();
    const g = await gather(client, world.cfg, FIXTURE_NOW, silent);
    expect(g.articles.map((e) => e.pubkey)).toContain(fixturePubkey('carpenter'));
    expect(world.b.reqCount).toBeGreaterThan(0);
  });

  it('without the NIP-65 list that article is not found (proves outbox is what found it)', async () => {
    world = await startWorld({ withoutOutboxList: true });
    client = new RelayClient();
    const g = await gather(client, world.cfg, FIXTURE_NOW, silent);
    expect(g.articles.map((e) => e.pubkey)).not.toContain(fixturePubkey('carpenter'));
  });
});

describe('relay client', () => {
  it('paginates past a relay result cap', async () => {
    const relay = new MockRelay({ maxLimit: 2 });
    await relay.start();
    const sk = hexToBytes(fixtureKey('prolific'));
    relay.seed(Array.from({ length: 7 }, (_, i) =>
      finalizeEvent({ kind: 30023, created_at: 1000 + i, content: `${i}`, tags: [['d', `p${i}`]] }, sk) as NostrEvent));
    client = new RelayClient();
    const evs = await client.query([relay.url], { kinds: [30023] }, { pageSize: 2 });
    expect(evs).toHaveLength(7);
    expect(relay.reqCount).toBeGreaterThanOrEqual(4);
    await relay.stop();
  });

  it('rejects tampered and impersonated events served by a relay', async () => {
    world = await startWorld();
    client = new RelayClient();
    const g = await gather(client, world.cfg, FIXTURE_NOW, silent);
    const titles = g.articles.map((e) => e.tags.find((t) => t[0] === 'title')?.[1]);
    expect(titles).not.toContain('Tampered Article');
    expect(titles).not.toContain('Impersonated Article');
    expect(client.rejected).toBeGreaterThanOrEqual(2);
  });

  it('survives an unreachable relay', async () => {
    client = new RelayClient();
    expect(await client.query(['ws://127.0.0.1:1'], { kinds: [1] }, { maxWait: 1000 })).toEqual([]);
  });
});
