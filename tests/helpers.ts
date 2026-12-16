
import { DEFAULT_CONFIG, type Config } from '../src/config.js';
import { buildFixtures, type FixtureSet } from '../src/fixtures.js';
import { MockRelay } from '../src/mock-relay.js';
import { resolveTheme } from '../src/theme.js';

/** The default theme, resolved once. */
export const THEME = await resolveTheme();

export const baseConfig = (): Config => structuredClone(DEFAULT_CONFIG);

export interface World { a: MockRelay; b: MockRelay; fx: FixtureSet; cfg: Config; stop: () => Promise<void> }

/** Two mock relays: A = index/fallback, B = carpenter's outbox (write) relay only. */
export async function startWorld(opts: { maxLimit?: number; blossom?: string; withoutOutboxList?: boolean } = {}): Promise<World> {
  const a = new MockRelay({ maxLimit: opts.maxLimit });
  const b = new MockRelay({ maxLimit: opts.maxLimit });
  await a.start();
  await b.start();
  const fx = buildFixtures(a.url, b.url, undefined, opts.blossom);
  a.seed(opts.withoutOutboxList ? fx.index.filter((e) => e.kind !== 10002 || e.pubkey === fx.editorPubkey) : fx.index);
  b.seed(fx.outbox);
  const cfg: Config = {
    ...baseConfig(), editor: fx.editorPubkey, writerList: fx.writerList, authors: [],
    indexRelays: [a.url], fallbackRelays: [a.url], publishRelays: [], fetchImages: false,
    blossom: { enabled: false, servers: [] },
  };
  return { a, b, fx, cfg, stop: async () => { await a.stop(); await b.stop(); } };
}

export const silent = () => {};
