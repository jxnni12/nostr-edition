import { describe, expect, it } from 'vitest';
import { finalizeEvent, getEventHash, verifyEvent } from 'nostr-tools/pure';
import { hexToBytes } from 'nostr-tools/utils';
import {
  applyDeletions, latestAddressable, latestByPubkey, publishedAt, verifyStrict, writeRelays, type NostrEvent,
} from '../src/nostr.js';
import { fixtureKey, fixturePubkey } from '../src/fixtures.js';

const sk = (s: string) => hexToBytes(fixtureKey(s));
const art = (who: string, d: string, t: number, extra: string[][] = []) =>
  finalizeEvent({ kind: 30023, created_at: t, content: `body ${d} ${t}`, tags: [['d', d], ...extra] }, sk(who)) as NostrEvent;

describe('verification', () => {
  it('accepts a valid event', () => expect(verifyStrict(art('a', 'x', 100))).toBe(true));

  it('rejects tampered content', () => {
    expect(verifyStrict({ ...art('a', 'x', 100), content: 'changed' })).toBe(false);
  });

  it('rejects tampered content even with a recomputed id', () => {
    const ev = { ...art('a', 'x', 100), content: 'changed' };
    ev.id = getEventHash(ev);
    expect(verifyStrict(ev)).toBe(false);
  });

  it('rejects tampered tags and a swapped signature', () => {
    const a = art('a', 'x', 100);
    const b = art('a', 'y', 100);
    expect(verifyStrict({ ...a, tags: [['d', 'other']] })).toBe(false);
    expect(verifyStrict({ ...a, sig: b.sig })).toBe(false);
  });

  it('rejects impersonation (pubkey swapped, id recomputed)', () => {
    const ev = { ...art('impostor', 'x', 100), pubkey: fixturePubkey('victim') };
    ev.id = getEventHash(ev);
    expect(verifyStrict(ev)).toBe(false);
  });

  it('is not fooled by a cached verification flag on a mutated object', () => {
    const ev = art('a', 'x', 100);
    expect(verifyEvent(ev)).toBe(true); // nostr-tools caches this on the object
    ev.content = 'mutated after verification';
    expect(verifyStrict(ev)).toBe(false);
  });

  it('rejects malformed input', () => {
    for (const bad of [null, 1, {}, { id: 'x' }, { ...art('a', 'x', 1), kind: 'nope' }]) expect(verifyStrict(bad)).toBe(false);
  });
});

describe('addressable events', () => {
  it('keeps only the latest version per (pubkey, d)', () => {
    const out = latestAddressable([art('a', 'x', 100), art('a', 'x', 300), art('a', 'x', 200)]);
    expect(out).toHaveLength(1);
    expect(out[0].created_at).toBe(300);
  });

  it('keeps same d from different authors', () => {
    expect(latestAddressable([art('a', 'x', 1), art('b', 'x', 1)])).toHaveLength(2);
  });

  it('latest profile wins', () => {
    const p1 = finalizeEvent({ kind: 0, created_at: 1, content: '{"name":"old"}', tags: [] }, sk('a')) as NostrEvent;
    const p2 = finalizeEvent({ kind: 0, created_at: 2, content: '{"name":"new"}', tags: [] }, sk('a')) as NostrEvent;
    expect(latestByPubkey([p2, p1], 0).get(p1.pubkey)?.content).toContain('new');
  });

  it('uses published_at over created_at (NIP-23)', () => {
    expect(publishedAt(art('a', 'x', 500, [['published_at', '100']]))).toBe(100);
    expect(publishedAt(art('a', 'x', 500))).toBe(500);
  });
});

describe('NIP-09 deletions', () => {
  const del = (who: string, tags: string[][], t: number) =>
    finalizeEvent({ kind: 5, created_at: t, content: '', tags }, sk(who)) as NostrEvent;

  it('honours "a" deletions for all versions up to the deletion time', () => {
    const a1 = art('a', 'x', 100);
    const d = del('a', [['a', `30023:${a1.pubkey}:x`]], 150);
    expect(applyDeletions([a1], [d])).toHaveLength(0);
    const a2 = art('a', 'x', 200); // republished after the deletion
    expect(applyDeletions([a2], [d])).toHaveLength(1);
  });

  it('honours "e" deletions of a specific event', () => {
    const a1 = art('a', 'x', 100);
    expect(applyDeletions([a1], [del('a', [['e', a1.id]], 150)])).toHaveLength(0);
  });

  it("ignores deletions signed by someone else", () => {
    const a1 = art('a', 'x', 100);
    expect(applyDeletions([a1], [del('b', [['e', a1.id]], 150), del('b', [['a', `30023:${a1.pubkey}:x`]], 150)])).toHaveLength(1);
  });
});

describe('NIP-65', () => {
  it('reads write relays (unmarked or "write"), not "read"', () => {
    const ev = finalizeEvent({ kind: 10002, created_at: 1, content: '', tags: [
      ['r', 'wss://both.example'], ['r', 'wss://w.example/', 'write'], ['r', 'wss://r.example', 'read'], ['r', 'https://bad']] }, sk('a')) as NostrEvent;
    expect(writeRelays(ev)).toEqual(['wss://both.example', 'wss://w.example']);
  });
});
