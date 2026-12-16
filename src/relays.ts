/**
 * Relay access: a thin layer over nostr-tools' SimplePool that
 *  - verifies every event itself (one explicit, tested choke point),
 *  - paginates per relay with `until`,
 *  - implements the NIP-65 outbox model (read authors from their write relays).
 */
import { SimplePool, useWebSocketImplementation } from 'nostr-tools/pool';
import type { Filter } from 'nostr-tools/filter';
import WebSocket from 'ws';
import {
  KIND_RELAY_LIST, latestByPubkey, normalizeRelay, verifyStrict, writeRelays, type NostrEvent,
} from './nostr.js';

/**
 * nostr-tools closes a still-connecting socket on its connection timeout and then sets
 * `onerror = null`. The `ws` package reports that close as an async 'error' event, which
 * with no listener left crashes Node. A permanent no-op listener keeps a dead relay a
 * logged failure instead of a crash. (Found on the first live run: relay.nostr.band.)
 */
class SafeWebSocket extends WebSocket {
  constructor(...args: ConstructorParameters<typeof WebSocket>) {
    super(...args);
    this.on('error', () => {});
  }
}

useWebSocketImplementation(SafeWebSocket);

export interface QueryOptions { pageSize?: number; maxPages?: number; maxWait?: number }

export class RelayClient {
  readonly pool: SimplePool;
  rejected = 0;
  /** Relays that could not be connected to during this client's lifetime. */
  readonly unreachable = new Set<string>();
  log: (msg: string) => void;

  constructor(opts: { log?: (m: string) => void } = {}) {
    this.pool = new SimplePool();
    // SimplePool's constructor doesn't take this option, but the pool reads the property.
    this.pool.onRelayConnectionFailure = (raw: string) => {
      const url = normalizeRelay(raw) ?? raw;
      if (this.unreachable.has(url)) return;
      this.unreachable.add(url);
      this.log(`relay ${url} unreachable, skipped`);
    };
    // Accept everything at the socket layer; verifyStrict() below is the single gate,
    // so rejections are counted and tested rather than silently dropped.
    this.pool.verifyEvent = () => true;
    this.log = opts.log ?? (() => {});
  }

  /** Query each relay independently, paginating backwards with `until`. */
  async query(relays: string[], filter: Filter, opts: QueryOptions = {}): Promise<NostrEvent[]> {
    // A filter `limit` caps the events taken from each relay; otherwise paginate up to maxPages.
    const cap = filter.limit ?? Infinity;
    const pageSize = Math.min(opts.pageSize ?? 200, cap);
    const maxPages = opts.maxPages ?? 20;
    const byId = new Map<string, NostrEvent>();
    const urls = [...new Set(relays.map((r) => normalizeRelay(r)).filter((r): r is string => !!r))];
    await Promise.all(urls.map(async (url) => {
      let until = filter.until;
      let taken = 0;
      for (let page = 0; page < maxPages; page++) {
        let batch: NostrEvent[];
        try {
          batch = await this.pool.querySync([url], { ...filter, limit: pageSize, ...(until ? { until } : {}) },
            { maxWait: opts.maxWait ?? 8000 });
        } catch (e) {
          this.log(`relay ${url} failed: ${(e as Error).message}`);
          return;
        }
        let fresh = 0;
        let oldest = Infinity;
        for (const ev of batch) {
          oldest = Math.min(oldest, ev.created_at);
          if (byId.has(ev.id)) continue;
          if (!verifyStrict(ev)) {
            this.rejected++;
            this.log(`rejected invalid event ${String((ev as { id?: unknown }).id).slice(0, 12)} from ${url}`);
            continue;
          }
          byId.set(ev.id, ev);
          fresh++;
          if (++taken >= cap) return;
        }
        if (batch.length < pageSize || fresh === 0) return;
        until = oldest; // inclusive; the `fresh` check stops loops on timestamp ties
      }
    }));
    return [...byId.values()];
  }

  async publish(relays: string[], ev: NostrEvent): Promise<{ ok: string[]; failed: string[] }> {
    const urls = [...new Set(relays.map((r) => normalizeRelay(r)).filter((r): r is string => !!r))];
    const results = await Promise.allSettled(this.pool.publish(urls, ev));
    const ok: string[] = [];
    const failed: string[] = [];
    results.forEach((r, i) => (r.status === 'fulfilled' ? ok : failed).push(urls[i]));
    return { ok, failed };
  }

  /** Fetch NIP-65 relay lists for pubkeys from discovery relays. */
  async relayLists(pubkeys: string[], discoveryRelays: string[]): Promise<Map<string, NostrEvent>> {
    if (!pubkeys.length) return new Map();
    const evs = await this.query(discoveryRelays, { kinds: [KIND_RELAY_LIST], authors: pubkeys });
    return latestByPubkey(evs, KIND_RELAY_LIST);
  }

  /**
   * Outbox model: group authors by their write relays (max `perAuthor` each),
   * query each relay only for its authors. Authors without a relay list use the fallback relays.
   */
  async queryAuthors(pubkeys: string[], filter: Omit<Filter, 'authors'>, plan: Map<string, Set<string>>,
    opts: QueryOptions = {}): Promise<NostrEvent[]> {
    const all = await Promise.all([...plan].map(([relay, authors]) =>
      this.query([relay], { ...filter, authors: [...authors].filter((a) => pubkeys.includes(a)) }, opts)));
    const byId = new Map<string, NostrEvent>();
    for (const ev of all.flat()) if (pubkeys.includes(ev.pubkey)) byId.set(ev.id, ev);
    return [...byId.values()];
  }

  close(): void {
    this.pool.destroy();
  }
}

/** Pure outbox planner: relay URL -> set of authors to ask it for. */
export function planOutbox(pubkeys: string[], relayLists: Map<string, NostrEvent>, fallback: string[],
  perAuthor = 3): Map<string, Set<string>> {
  const plan = new Map<string, Set<string>>();
  const add = (relay: string, pk: string) => {
    if (!plan.has(relay)) plan.set(relay, new Set());
    plan.get(relay)!.add(pk);
  };
  const fb = fallback.map((r) => normalizeRelay(r)).filter((r): r is string => !!r);
  for (const pk of pubkeys) {
    const writes = writeRelays(relayLists.get(pk)).slice(0, perAuthor);
    for (const r of writes.length ? writes : fb) add(r, pk);
  }
  return plan;
}

/** Relays to cite in naddr hints: the author's write relays, else the fallbacks. */
export function hintsFor(pubkey: string, relayLists: Map<string, NostrEvent>, fallback: string[]): string[] {
  const w = writeRelays(relayLists.get(pubkey));
  return (w.length ? w : fallback).slice(0, 2);
}
