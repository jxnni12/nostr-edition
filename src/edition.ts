/**
 * Curation in, edition out — both are plain NIP-51 lists.
 *  - Input:  the editor's follow set (kind 30000) or follow pack (39089): "p" tags = writers.
 *  - Output: a curation set (kind 30004): "a" tags = the day's articles, in order.
 */
import * as nip19 from 'nostr-tools/nip19';
import type { EventTemplate } from 'nostr-tools/pure';
import {
  KIND_CURATION_SET, KIND_FOLLOW_PACK, KIND_FOLLOW_SET, coordinate, latestAddressable, parseCoordinate,
  tagValue, type NostrEvent,
} from './nostr.js';
import type { RelayClient } from './relays.js';

export interface ListPointer { kind: number; pubkey: string; identifier: string; relays: string[] }

export function decodeListNaddr(naddr: string): ListPointer {
  const d = nip19.decode(naddr.trim());
  if (d.type !== 'naddr') throw new Error('writerList must be an naddr1... address');
  return { kind: d.data.kind, pubkey: d.data.pubkey, identifier: d.data.identifier, relays: d.data.relays ?? [] };
}

/** Fetch the latest version of an addressable list and return it (verified). */
export async function fetchAddressable(client: RelayClient, ptr: ListPointer, relays: string[]):
  Promise<NostrEvent | undefined> {
  const evs = await client.query([...ptr.relays, ...relays],
    { kinds: [ptr.kind], authors: [ptr.pubkey], '#d': [ptr.identifier] });
  return latestAddressable(evs)[0];
}

/** Writers ("p" tags) from a follow set / follow pack. Public items only. */
export function writersFromList(list: NostrEvent | undefined): string[] {
  if (!list || ![KIND_FOLLOW_SET, KIND_FOLLOW_PACK, 3].includes(list.kind)) return [];
  return [...new Set(list.tags.filter((t) => t[0] === 'p' && /^[0-9a-f]{64}$/.test(t[1] ?? '')).map((t) => t[1]))];
}

export interface EditionInput {
  editorPubkey?: string;
  title: string;
  dateLabel: string; // e.g. 2026-12-16 in the editor's timezone
  idPrefix: string;
  createdAt: number;
  articles: { event: NostrEvent; relayHint?: string }[];
  image?: string;
  /** Optional issue number, stored as an `issue` tag. */
  issue?: number;
  /** Optional editor's note (markdown), stored as the set's NIP-51 `description`. */
  note?: string;
}

/** Build the unsigned kind 30004 curation set for the day. */
export function buildEditionTemplate(inp: EditionInput): EventTemplate & { pubkey?: string } {
  const tags: string[][] = [
    ['d', `${inp.idPrefix}-${inp.dateLabel}`],
    ['title', `${inp.title} — ${inp.dateLabel}`],
    ['published_at', String(inp.createdAt)],
    ['t', 'nostr-edition'],
    ['t', 'edition'],
  ];
  if (inp.note?.trim()) tags.push(['description', inp.note.trim()]);
  if (inp.issue !== undefined) {
    if (!Number.isInteger(inp.issue) || inp.issue < 1) throw new Error('issue must be a positive integer');
    tags.push(['issue', String(inp.issue)]);
  }
  if (inp.image) tags.push(['image', inp.image]);
  for (const { event, relayHint } of inp.articles) {
    tags.push(relayHint ? ['a', coordinate(event), relayHint] : ['a', coordinate(event)]);
  }
  for (const pk of new Set(inp.articles.map((a) => a.event.pubkey))) tags.push(['p', pk]);
  return {
    kind: KIND_CURATION_SET,
    created_at: inp.createdAt,
    content: '',
    tags,
    ...(inp.editorPubkey ? { pubkey: inp.editorPubkey } : {}),
  };
}

/** The article coordinates (in order) an edition refers to, excluding provenance tags. */
export interface EditionRef { coord: { kind: number; pubkey: string; d: string }; relay?: string }

export function editionArticleCoords(edition: { tags: string[][] }): EditionRef[] {
  const out: EditionRef[] = [];
  for (const t of edition.tags) {
    if (t[0] !== 'a') continue;
    const coord = parseCoordinate(t[1] ?? '');
    if (coord && coord.kind === 30023) out.push({ coord, relay: t[2] || undefined });
  }
  return out;
}

export function editionTitle(edition: { tags: string[][] }): string {
  return tagValue(edition, 'title') ?? 'Edition';
}

export function editionNaddr(ev: NostrEvent, relays: string[]): string {
  return nip19.naddrEncode({ kind: ev.kind, pubkey: ev.pubkey, identifier: tagValue(ev, 'd') ?? '', relays: relays.slice(0, 2) });
}
