/**
 * Event-level Nostr helpers: strict verification, addressable-event dedupe,
 * NIP-09 deletions, NIP-65 relay lists, NIP-23 metadata. Pure functions only.
 */
import { getEventHash, validateEvent, verifyEvent, type Event } from 'nostr-tools/pure';
import * as nip19 from 'nostr-tools/nip19';

export const KIND_PROFILE = 0;
export const KIND_DELETION = 5;
export const KIND_RELAY_LIST = 10002; // NIP-65
export const KIND_BLOSSOM_SERVERS = 10063; // NIP-B7 / BUD-03
export const KIND_FOLLOW_SET = 30000; // NIP-51
export const KIND_CURATION_SET = 30004; // NIP-51 (articles)
export const KIND_LONG_FORM = 30023; // NIP-23
export const KIND_FOLLOW_PACK = 39089; // follow packs, also "p"-tag lists

export type NostrEvent = Event;

export function tagValue(ev: { tags: string[][] }, name: string): string | undefined {
  return ev.tags.find((t) => t[0] === name)?.[1];
}

/**
 * Recompute the NIP-01 id and check the BIP-340 signature on a fresh copy of the
 * event, so a cached "verified" flag on a mutated object can never pass.
 */
export function verifyStrict(ev: unknown): ev is NostrEvent {
  if (!ev || typeof ev !== 'object') return false;
  const e = ev as Record<string, unknown>;
  const copy = {
    id: e.id, pubkey: e.pubkey, created_at: e.created_at, kind: e.kind,
    tags: e.tags, content: e.content, sig: e.sig,
  } as NostrEvent;
  try {
    if (!validateEvent(copy)) return false;
    if (typeof copy.id !== 'string' || typeof copy.sig !== 'string') return false;
    if (getEventHash(copy) !== copy.id) return false;
    return verifyEvent(copy);
  } catch {
    return false;
  }
}

/** Coordinate "kind:pubkey:d" for addressable events (NIP-01). */
export function coordinate(ev: NostrEvent): string {
  return `${ev.kind}:${ev.pubkey}:${tagValue(ev, 'd') ?? ''}`;
}

/** Newer wins; ties broken by lowest id (NIP-01 rule for replaceable events). */
function newer(a: NostrEvent, b: NostrEvent): boolean {
  return a.created_at > b.created_at || (a.created_at === b.created_at && a.id < b.id);
}

/** Keep only the latest version per (kind, pubkey, d). */
export function latestAddressable(events: NostrEvent[]): NostrEvent[] {
  const best = new Map<string, NostrEvent>();
  for (const ev of events) {
    const key = coordinate(ev);
    const cur = best.get(key);
    if (!cur || newer(ev, cur)) best.set(key, ev);
  }
  return [...best.values()];
}

/** Latest replaceable event (kind 0, 10002, 10063...) per pubkey. */
export function latestByPubkey(events: NostrEvent[], kind: number): Map<string, NostrEvent> {
  const best = new Map<string, NostrEvent>();
  for (const ev of events) {
    if (ev.kind !== kind) continue;
    const cur = best.get(ev.pubkey);
    if (!cur || newer(ev, cur)) best.set(ev.pubkey, ev);
  }
  return best;
}

/**
 * NIP-09: drop events that their own author asked to delete.
 * - "e" tag: that exact event id.
 * - "a" tag: every version of that coordinate with created_at <= the deletion.
 * Deletions signed by anyone other than the target's author are ignored.
 */
export function applyDeletions(events: NostrEvent[], deletions: NostrEvent[]): NostrEvent[] {
  const deletedIds = new Map<string, string>(); // id -> deleter pubkey
  const deletedCoords = new Map<string, number>(); // coord -> latest deletion time
  for (const del of deletions) {
    if (del.kind !== KIND_DELETION) continue;
    for (const t of del.tags) {
      if (t[0] === 'e' && t[1]) deletedIds.set(t[1], del.pubkey);
      if (t[0] === 'a' && t[1]) {
        const [, pk] = t[1].split(':');
        if (pk !== del.pubkey) continue; // can only delete your own
        deletedCoords.set(t[1], Math.max(deletedCoords.get(t[1]) ?? 0, del.created_at));
      }
    }
  }
  return events.filter((ev) => {
    if (deletedIds.get(ev.id) === ev.pubkey) return false;
    const until = deletedCoords.get(coordinate(ev));
    return !(until !== undefined && ev.created_at <= until);
  });
}

/** NIP-65 write relays (tags with no marker or marker "write"). */
export function writeRelays(relayList: NostrEvent | undefined): string[] {
  if (!relayList) return [];
  return relayList.tags
    .filter((t) => t[0] === 'r' && t[1] && (!t[2] || t[2] === 'write'))
    .map((t) => normalizeRelay(t[1]))
    .filter((u): u is string => !!u);
}

export function normalizeRelay(url: string): string | undefined {
  try {
    const u = new URL(url.trim());
    if (u.protocol !== 'wss:' && u.protocol !== 'ws:') return undefined;
    return u.toString().replace(/\/$/, '');
  } catch {
    return undefined;
  }
}

/** NIP-23: published_at (first publication) falls back to created_at (last edit). */
export function publishedAt(ev: NostrEvent): number {
  const p = Number(tagValue(ev, 'published_at'));
  return Number.isFinite(p) && p > 0 ? p : ev.created_at;
}

/** NIP-70 protected events are not to be republished/redistributed. */
export function isProtected(ev: NostrEvent): boolean {
  return ev.tags.some((t) => t[0] === '-');
}

export interface Profile { name?: string; display_name?: string; lud16?: string; nip05?: string; picture?: string }

export function parseProfile(ev: NostrEvent | undefined): Profile {
  if (!ev) return {};
  try {
    const p = JSON.parse(ev.content);
    return p && typeof p === 'object' ? p : {};
  } catch {
    return {};
  }
}

export function displayName(pubkey: string, profile: Profile): string {
  const n = (profile.display_name || profile.name || '').trim();
  return n || nip19.npubEncode(pubkey).slice(0, 16) + '...';
}

export function naddrFor(ev: NostrEvent, relays: string[] = []): string {
  return nip19.naddrEncode({
    kind: ev.kind, pubkey: ev.pubkey, identifier: tagValue(ev, 'd') ?? '', relays: relays.slice(0, 2),
  });
}

/** Parse "kind:pubkey:d" coordinates. */
export function parseCoordinate(a: string): { kind: number; pubkey: string; d: string } | undefined {
  const m = /^(\d+):([0-9a-f]{64}):(.*)$/.exec(a);
  return m ? { kind: Number(m[1]), pubkey: m[2], d: m[3] } : undefined;
}
