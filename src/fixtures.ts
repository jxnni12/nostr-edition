/**
 * Offline fixtures, signed with THROWAWAY keys derived from public seed strings.
 * Anyone can derive these keys: never use them for anything real.
 * Article text is original placeholder copy.
 */
import { createHash } from 'node:crypto';
import * as nip19 from 'nostr-tools/nip19';
import { finalizeEvent, getEventHash, getPublicKey } from 'nostr-tools/pure';
import { hexToBytes } from 'nostr-tools/utils';
import type { NostrEvent } from './nostr.js';

export const FIXTURE_NOW = 1797426000; // Wed 16 Dec 2026 06:00 America/Vancouver (UTC-7)

export function fixtureKey(seed: string): string {
  return createHash('sha256').update(`nostr-digest-fixture::${seed}`).digest('hex');
}
export const fixturePubkey = (seed: string) => getPublicKey(hexToBytes(fixtureKey(seed)));

function sign(seed: string, kind: number, content: string, tags: string[][], created_at: number): NostrEvent {
  return finalizeEvent({ kind, content, tags, created_at }, hexToBytes(fixtureKey(seed))) as NostrEvent;
}

const ARTICLES: [string, string, string, string, number, string][] = [
  ['carpenter', 'measure-twice', 'Measure Twice, Publish Once',
    'Notes on why slow craft and permanent publishing go together.', 3600, `
Every apprentice learns the same rule on the first day: **measure twice, cut once**.
The board does not forgive a hurried cut, and neither does a permanent record.

## The workshop and the relay

A relay is a strange kind of workshop. You hand it a signed piece of work and it
keeps it exactly as you made it. Nobody can quietly plane down your edges later.

- Sign your work.
- Keep a copy.
- Let readers pay you directly.

> The tool you trust is the tool you understand.

That is the whole argument. The rest is sawdust.`],
  ['economist', 'small-is-sturdy', 'Small Is Sturdy',
    'A short placeholder essay on why distributed ownership resists shocks.', 7200, `
Large systems fail loudly. Small ones fail quietly and recover quickly.

Consider a village with twenty bakeries rather than one. When a single oven breaks,
nobody goes hungry. This is not romance; it is *redundancy*.

### Three observations

1. Ownership spread widely makes each failure smaller.
2. Local knowledge travels badly up a hierarchy.
3. Sound money lets small savers plan further ahead.

![A chart that will not load](https://example.invalid/chart.png)

The chart above is deliberately unreachable, to test that the edition degrades
gracefully when a remote image is missing.

<script>alert('this must be stripped')</script>`],
  ['hiker', 'first-tracks', 'First Tracks Before Dawn',
    'A placeholder trip report about an early morning skin up the hill.', 10800, `
The alarm went at four. Coffee, boots, headlamp, and out the door.

On the skin track the only sound was my own breathing and the squeak of cold snow.
At the ridge the sky went from black to grey to a thin line of gold.

Check the avalanche bulletin before you go. Carry a beacon, shovel and probe, and
practise with them. The mountain does not care how early you got up.`],
];

export interface FixtureSet {
  editorPubkey: string;
  writerList: string; // naddr
  index: NostrEvent[]; // goes on relay A (index + fallback)
  outbox: NostrEvent[]; // goes on relay B (carpenter's write relay only)
  expectTitles: string[];
}

/** Build the fixture world for two relays. `blossom` optionally seeds the editor's kind 10063. */
export function buildFixtures(relayA: string, relayB: string, now = FIXTURE_NOW, blossom?: string): FixtureSet {
  const day = 86400;
  const pk = (s: string) => fixturePubkey(s);
  const index: NostrEvent[] = [];
  const outbox: NostrEvent[] = [];

  // Editor: profile, NIP-65 relays, NIP-51 follow set (old + current version).
  index.push(sign('editor', 0, JSON.stringify({ name: 'Fixture Editor' }), [], now - 30 * day));
  index.push(sign('editor', 10002, '', [['r', relayA]], now - 30 * day));
  if (blossom) index.push(sign('editor', 10063, '', [['server', blossom]], now - 30 * day));
  index.push(sign('editor', 30000, '', [['d', 'writers'], ['title', 'Writers'], ['p', pk('carpenter')]],
    now - 20 * day));
  index.push(sign('editor', 30000, '', [['d', 'writers'], ['title', 'Writers'],
    ['p', pk('carpenter')], ['p', pk('economist')], ['p', pk('hiker')]], now - 10 * day));

  // Editor's draft (NIP-23 kind 30024) for the draft-to-publish helper. Drafts are never picked for editions.
  index.push(sign('editor', 30024, 'A long read, drafted through the week.\n\n## Part one\n\nPlaceholder text.',
    [['d', 'weekend-long-read'], ['title', 'The Weekend Long Read'], ['summary', 'A placeholder long read.'], ['t', 'longread']],
    now - 2 * 3600));

  // Writer profiles (carpenter has an older profile that must lose).
  index.push(sign('carpenter', 0, JSON.stringify({ name: 'Old Name' }), [], now - 9 * day));
  index.push(sign('carpenter', 0, JSON.stringify({ name: 'Fixture Carpenter', lud16: 'carpenter@example.com' }), [], now - 2 * day));
  index.push(sign('economist', 0, JSON.stringify({ name: 'Fixture Economist', lud16: 'economist@example.com' }), [], now - 2 * day));
  index.push(sign('hiker', 0, JSON.stringify({ name: 'Fixture Hiker' }), [], now - 2 * day)); // no lud16

  // Carpenter publishes only to relay B (write), reads from A. Outbox must find B.
  index.push(sign('carpenter', 10002, '', [['r', relayB, 'write'], ['r', relayA, 'read']], now - 5 * day));

  for (const [who, d, title, summary, age, body] of ARTICLES) {
    const t = now - age;
    const tags = [['d', d], ['title', title], ['summary', summary], ['published_at', String(t)], ['t', 'fixture']];
    if (who === 'carpenter') tags.push(['image', 'https://example.invalid/lead.jpg']);
    if (who === 'hiker') tags.push(['t', 'Mountains']);
    (who === 'carpenter' ? outbox : index).push(sign(who, 30023, body.trim(), tags, t));
  }
  // Older revision of measure-twice: must be replaced by the newer one.
  outbox.push(sign('carpenter', 30023, 'Early draft. This version should never appear.',
    [['d', 'measure-twice'], ['title', 'Measure Twice (OLD DRAFT)'], ['published_at', String(now - 5 * 3600)]], now - 5 * 3600));
  // Out of the 24h window.
  index.push(sign('economist', 30023, 'Stale article body.', [['d', 'stale'], ['title', 'Stale Article (too old)']], now - 3 * day));
  // Edited today but first published last week: NIP-23 published_at keeps it out.
  index.push(sign('economist', 30023, 'Old essay with a typo fix.',
    [['d', 'old-essay'], ['title', 'Old Essay (edited today)'], ['published_at', String(now - 7 * day)]], now - 1800));
  // Retracted via NIP-09 "a" deletion.
  index.push(sign('economist', 30023, 'I take it back.', [['d', 'retracted'], ['title', 'Retracted Article']], now - 4000));
  index.push(sign('economist', 5, 'retracted', [['a', `30023:${pk('economist')}:retracted`], ['k', '30023']], now - 3000));
  // A deletion by someone else targeting the hiker's article must be ignored.
  index.push(sign('impostor', 5, '', [['a', `30023:${pk('hiker')}:first-tracks`]], now - 100));
  // Tampered: valid signature, then content changed.
  const tampered = sign('hiker', 30023, 'Original body.', [['d', 'tampered'], ['title', 'Tampered Article']], now - 500);
  index.push({ ...tampered, content: 'Body altered after signing.' });
  // Impersonation: claims the hiker's pubkey, id recomputed, but signed by another key.
  const imp = sign('impostor', 30023, 'Fake.', [['d', 'impersonation'], ['title', 'Impersonated Article']], now - 600);
  const forged = { ...imp, pubkey: pk('hiker') };
  forged.id = getEventHash(forged);
  index.push(forged);
  // NIP-70 protected article: not redistributed.
  index.push(sign('hiker', 30023, 'Members only.', [['d', 'protected'], ['title', 'Protected Article'], ['-']], now - 700));

  return {
    editorPubkey: pk('editor'),
    writerList: nip19.naddrEncode({ kind: 30000, pubkey: pk('editor'), identifier: 'writers', relays: [relayA] }),
    index, outbox,
    expectTitles: ['Measure Twice, Publish Once', 'Small Is Sturdy', 'First Tracks Before Dawn'],
  };
}
