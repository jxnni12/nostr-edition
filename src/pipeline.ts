/**
 * The daily run: list -> outbox fetch -> verify/dedupe/delete -> edition event -> EPUB.
 * No database: relays are the backend, the edition event is the output.
 */
import type { EventTemplate } from 'nostr-tools/pure';
import { resolveAll, resolvePubkey, type Config } from './config.js';
import {
  buildEditionTemplate, decodeListNaddr, editionArticleCoords, fetchAddressable, writersFromList,
} from './edition.js';
import { renderEpub } from './epub.js';
import type { ResolvedTheme } from './theme.js';
import {
  KIND_CURATION_SET, KIND_DELETION, KIND_LONG_FORM, KIND_PROFILE, applyDeletions, coordinate, isProtected, latestAddressable,
  latestByPubkey, parseProfile, publishedAt, tagValue, writeRelays, type NostrEvent, type Profile,
} from './nostr.js';
import { RelayClient, hintsFor, planOutbox } from './relays.js';

export interface Gathered {
  editorPubkey?: string;
  writers: string[];
  articles: NostrEvent[];
  profiles: Map<string, Profile>;
  relayLists: Map<string, NostrEvent>;
  hints: Map<string, string[]>;
  /** The editor's previous edition (same idPrefix), if found. */
  previous?: NostrEvent;
  windowStart: number;
}

const discovery = (cfg: Config) => [...cfg.indexRelays, ...cfg.fallbackRelays];

/** Verified, de-duplicated, deletion-filtered events for authors via their outbox relays. */
async function fetchClean(client: RelayClient, cfg: Config, authors: string[], relayLists: Map<string, NostrEvent>,
  filter: { since?: number; '#d'?: string[] }) {
  const plan = planOutbox(authors, relayLists, cfg.fallbackRelays, cfg.maxRelaysPerAuthor);
  const [arts, dels, profs] = await Promise.all([
    client.queryAuthors(authors, { kinds: [KIND_LONG_FORM], ...filter }, plan),
    client.queryAuthors(authors, { kinds: [KIND_DELETION], ...(filter.since ? { since: filter.since } : {}) }, plan),
    client.queryAuthors(authors, { kinds: [KIND_PROFILE] }, new Map([...plan, ...cfg.indexRelays.map(
      (r) => [r, new Set(authors)] as [string, Set<string>])])),
  ]);
  const articles = applyDeletions(latestAddressable(arts), dels).filter((e) => !isProtected(e));
  const profiles = new Map([...latestByPubkey(profs, KIND_PROFILE)].map(([pk, ev]) => [pk, parseProfile(ev)]));
  const hints = new Map(authors.map((pk) => [pk, hintsFor(pk, relayLists, cfg.fallbackRelays)]));
  return { articles, profiles, hints };
}

/** Case-insensitive NIP-12 `t` tag match. Empty `wanted` matches everything. */
export function hasAnyTag(ev: NostrEvent, wanted: string[]): boolean {
  if (!wanted.length) return true;
  const want = new Set(wanted.map((t) => t.toLowerCase()));
  return ev.tags.some((t) => t[0] === 't' && want.has((t[1] ?? '').toLowerCase()));
}

/**
 * The editor's latest edition with this idPrefix, other than the one being built (`excludeD`),
 * created before `now`. Looked up on the editor's write relays plus the configured relays.
 */
export async function previousEdition(client: RelayClient, cfg: Config, editor: string, now: number,
  excludeD?: string): Promise<NostrEvent | undefined> {
  const lists = await client.relayLists([editor], discovery(cfg));
  const relays = [...writeRelays(lists.get(editor)), ...cfg.publishRelays, ...discovery(cfg)];
  const evs = await client.query(relays, { kinds: [KIND_CURATION_SET], authors: [editor], until: now });
  return latestAddressable(evs)
    .filter((e) => (tagValue(e, 'd') ?? '').startsWith(`${cfg.idPrefix}-`) && tagValue(e, 'd') !== excludeD)
    .sort((a, b) => b.created_at - a.created_at)[0];
}

export async function gather(client: RelayClient, cfg: Config, now: number, log: (m: string) => void): Promise<Gathered> {
  const editorPubkey = cfg.editor ? await resolvePubkey(cfg.editor) : undefined;
  let writers: string[] = [];
  if (cfg.writerList) {
    const ptr = decodeListNaddr(cfg.writerList);
    const list = await fetchAddressable(client, ptr, discovery(cfg));
    if (!list) log('writer list not found on relays; using fallback authors only');
    else if (editorPubkey && list.pubkey !== editorPubkey) log('warning: writer list is not signed by the editor');
    writers = writersFromList(list);
    log(`writer list: ${writers.length} writers`);
  }
  writers = [...new Set([...writers, ...(await resolveAll(cfg.authors, log))])];
  if (!writers.length) throw new Error('no writers: set writerList and/or authors');

  const relayLists = await client.relayLists(writers, discovery(cfg));
  const floor = now - cfg.lookbackHours * 3600;
  let windowStart = floor;
  let previous: NostrEvent | undefined;
  if (editorPubkey) {
    previous = await previousEdition(client, cfg, editorPubkey, now, `${cfg.idPrefix}-${dateLabel(now, cfg.timezone)}`);
  }
  if (cfg.window === 'since-previous') {
    if (!editorPubkey) throw new Error('window "since-previous" needs `editor` set');
    if (previous) windowStart = Math.max(floor, previous.created_at);
    log(previous ? `window: since previous edition ${tagValue(previous, 'd')} (${new Date(windowStart * 1000).toISOString()})`
      : `window: no previous edition found, using the last ${cfg.lookbackHours}h`);
  }
  const alreadyRun = new Set(previous ? editionArticleCoords(previous).map(({ coord: c }) => `${c.kind}:${c.pubkey}:${c.d}`) : []);
  const { articles, profiles, hints } = await fetchClean(client, cfg, writers, relayLists, { since: windowStart });
  const picked = articles
    .filter((e) => publishedAt(e) >= windowStart && e.created_at <= now)
    .filter((e) => hasAnyTag(e, cfg.tags))
    .filter((e) => cfg.window !== 'since-previous' || !alreadyRun.has(coordinate(e)))
    .sort((a, b) => publishedAt(b) - publishedAt(a))
    .slice(0, cfg.maxArticles);
  log(`articles: ${picked.length} selected (${client.rejected} invalid events rejected)`);
  if (cfg.tags.length) log(`tag filter: ${cfg.tags.join(', ')}`);
  return { editorPubkey, writers, articles: picked, profiles, relayLists, hints, previous, windowStart };
}

export function dateLabel(now: number, tz: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(new Date(now * 1000));
}

/** Next issue number: one more than the previous edition's `issue` tag, or 1. */
export function nextIssue(previous?: { tags: string[][] }): number {
  const n = Number(previous ? tagValue(previous, 'issue') : undefined);
  return Number.isInteger(n) && n > 0 ? n + 1 : 1;
}

export interface EditionOptions {
  /** Editor's note (markdown), rendered as the first chapter. */
  note?: string;
  /** Force an issue number (otherwise derived from the previous edition when `issueNumbers` is on). */
  issue?: number;
}

export function editionFrom(g: Gathered, cfg: Config, now: number, theme: Pick<ResolvedTheme, 'title'>,
  opts: EditionOptions = {}): EventTemplate & { pubkey?: string } {
  const issue = opts.issue ?? (cfg.issueNumbers ? nextIssue(g.previous) : undefined);
  return buildEditionTemplate({
    issue, note: opts.note,
    editorPubkey: g.editorPubkey, title: theme.title, dateLabel: dateLabel(now, cfg.timezone), idPrefix: cfg.idPrefix,
    createdAt: now, articles: g.articles.map((event) => ({ event, relayHint: g.hints.get(event.pubkey)?.[0] })),
  });
}

export async function epubFor(edition: { kind: number; created_at: number; tags: string[][]; pubkey?: string },
  g: Pick<Gathered, 'articles' | 'profiles' | 'hints'>, cfg: Config, theme: ResolvedTheme): Promise<Buffer> {
  return renderEpub({
    edition, articles: new Map(g.articles.map((e) => [coordinate(e), e])), profiles: g.profiles,
    relayHints: g.hints, timezone: cfg.timezone, fetchImages: cfg.fetchImages, theme,
  });
}

/** Anyone's edition -> EPUB: fetch the 30004 by naddr, then each referenced article from its author's outbox. */
export async function collectForEdition(client: RelayClient, cfg: Config, naddr: string, log: (m: string) => void) {
  const ptr = decodeListNaddr(naddr);
  const edition = await fetchAddressable(client, ptr, discovery(cfg));
  if (!edition) throw new Error('edition not found on relays');
  const coords = editionArticleCoords(edition);
  const authors = [...new Set(coords.map((c) => c.coord.pubkey))];
  const relayLists = await client.relayLists(authors, [...discovery(cfg), ...coords.map((c) => c.relay ?? '').filter(Boolean)]);
  const g = await fetchClean(client, cfg, authors, relayLists, { '#d': [...new Set(coords.map((c) => c.coord.d))] });
  log(`edition references ${coords.length} articles; found ${g.articles.length}`);
  return { edition, ...g };
}

export async function publishTargets(client: RelayClient, cfg: Config, editor: string): Promise<string[]> {
  const lists = await client.relayLists([editor], discovery(cfg));
  return [...new Set([...writeRelays(lists.get(editor)), ...cfg.publishRelays])];
}

/** Decode an naddr for a given kind (throws a clear error otherwise). */
export function decodeNaddrOfKind(naddr: string, kind: number, what: string) {
  let ptr;
  try {
    ptr = decodeListNaddr(naddr);
  } catch {
    throw new Error(`${what} must be an naddr1... address`);
  }
  if (ptr.kind !== kind) throw new Error(`${what} must be a kind ${kind} naddr (got kind ${ptr.kind})`);
  return ptr;
}

/** One kind 30023 article by naddr, fetched from its author's outbox (verified, latest, not deleted). */
export async function collectArticle(client: RelayClient, cfg: Config, naddr: string, log: (m: string) => void) {
  const ptr = decodeNaddrOfKind(naddr, KIND_LONG_FORM, 'render-article');
  const relayLists = await client.relayLists([ptr.pubkey], [...discovery(cfg), ...ptr.relays]);
  // naddr relay hints join the fallbacks, for authors with no NIP-65 list.
  const withHints = { ...cfg, fallbackRelays: [...ptr.relays, ...cfg.fallbackRelays] };
  const g = await fetchClean(client, withHints, [ptr.pubkey], relayLists, { '#d': [ptr.identifier] });
  const article = g.articles.find((e) => tagValue(e, 'd') === ptr.identifier);
  if (!article) throw new Error('article not found on relays (or deleted, or protected)');
  log(`article: "${tagValue(article, 'title') ?? 'Untitled'}"`);
  return { article, ...g };
}

/** Render a single article to EPUB. */
export async function articleEpub(r: { article: NostrEvent } & Pick<Gathered, 'profiles' | 'hints'>, cfg: Config,
  theme: ResolvedTheme): Promise<Buffer> {
  const ev = r.article;
  const shell = {
    kind: ev.kind, pubkey: ev.pubkey, created_at: publishedAt(ev),
    tags: [['d', tagValue(ev, 'd') ?? ''], ['title', tagValue(ev, 'title') || 'Untitled'], ['a', coordinate(ev)]],
  };
  return renderEpub({
    edition: shell, articles: new Map([[coordinate(ev), ev]]), profiles: r.profiles, relayHints: r.hints,
    timezone: cfg.timezone, fetchImages: cfg.fetchImages, theme, mode: 'article',
  });
}
