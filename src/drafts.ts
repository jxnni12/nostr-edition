/**
 * Draft-to-publish: turn a NIP-23 draft (kind 30024) into the published article
 * (kind 30023) with the same d-tag, signed via the author's NIP-46 signer.
 */
import type { EventTemplate } from 'nostr-tools/pure';
import type { Config } from './config.js';
import {
  KIND_LONG_FORM, applyDeletions, latestAddressable, tagValue, writeRelays, type NostrEvent,
} from './nostr.js';
import type { RelayClient } from './relays.js';

export const KIND_DRAFT = 30024;

const discovery = (cfg: Config) => [...cfg.indexRelays, ...cfg.fallbackRelays];

/** Where an author's events live: their NIP-65 write relays, else the fallbacks; plus any hints. */
async function authorRelays(client: RelayClient, cfg: Config, pubkey: string, hints: string[] = []) {
  const lists = await client.relayLists([pubkey], [...discovery(cfg), ...hints]);
  const w = writeRelays(lists.get(pubkey));
  return { write: w, read: [...new Set([...hints, ...(w.length ? w : cfg.fallbackRelays)])] };
}

/** Latest verified, non-deleted event of `kind` by `pubkey` with d-tag `d`. */
export async function fetchLatest(client: RelayClient, cfg: Config, kind: number, pubkey: string, d: string,
  hints: string[] = []): Promise<NostrEvent | undefined> {
  const { read } = await authorRelays(client, cfg, pubkey, hints);
  const evs = await client.query(read, { kinds: [kind], authors: [pubkey], '#d': [d] });
  if (!evs.length) return undefined;
  const [byCoord, byId] = await Promise.all([
    client.query(read, { kinds: [5], authors: [pubkey], '#a': [`${kind}:${pubkey}:${d}`] }),
    client.query(read, { kinds: [5], authors: [pubkey], '#e': evs.map((e) => e.id) }),
  ]);
  const dels = [...byCoord, ...byId];
  return applyDeletions(latestAddressable(evs), dels).find((e) => e.pubkey === pubkey && tagValue(e, 'd') === d);
}

/**
 * The kind 30023 template for a draft. Keeps the draft's content and tags (title, summary,
 * image, t, ...). `published_at` (NIP-23: first publication) is kept from an already-published
 * version of the same article, else set to `now`.
 */
export function articleFromDraft(draft: NostrEvent, now: number, existing?: NostrEvent): EventTemplate {
  if (draft.kind !== KIND_DRAFT) throw new Error(`expected a kind ${KIND_DRAFT} draft, got kind ${draft.kind}`);
  const d = tagValue(draft, 'd');
  if (!d) throw new Error('draft has no d tag');
  const firstPublished = (existing && tagValue(existing, 'published_at')) || String(now);
  const tags = draft.tags.filter((t) => t[0] !== 'published_at');
  return { kind: KIND_LONG_FORM, created_at: now, content: draft.content, tags: [...tags, ['published_at', firstPublished]] };
}

/** Relays to publish an author's article to: their NIP-65 write relays plus `publishRelays`. */
export async function articlePublishTargets(client: RelayClient, cfg: Config, pubkey: string): Promise<string[]> {
  const { write } = await authorRelays(client, cfg, pubkey);
  const targets = [...new Set([...write, ...cfg.publishRelays])];
  return targets.length ? targets : cfg.fallbackRelays;
}
