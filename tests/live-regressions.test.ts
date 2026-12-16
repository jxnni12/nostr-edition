/**
 * Regressions found by the first live dry run against public relays.
 */
import { createServer, type Server, type Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { finalizeEvent } from 'nostr-tools/pure';
import { hexToBytes } from 'nostr-tools/utils';
import { fixtureKey } from '../src/fixtures.js';
import { MockRelay } from '../src/mock-relay.js';
import type { NostrEvent } from '../src/nostr.js';
import { RelayClient } from '../src/relays.js';

let server: Server | undefined;
const sockets: Socket[] = [];
afterEach(async () => {
  for (const s of sockets) s.destroy();
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  server = undefined;
});

/** Accepts TCP connections and never answers the WebSocket handshake (like a dead relay behind a load balancer). */
async function blackHole(): Promise<string> {
  server = createServer((s) => { sockets.push(s); });
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()));
  return `ws://127.0.0.1:${(server.address() as { port: number }).port}`;
}

describe('live relay regressions', () => {
  it('a relay that never completes the handshake times out without crashing the process', async () => {
    const url = await blackHole();
    const logs: string[] = [];
    const client = new RelayClient({ log: (m) => logs.push(m) });
    try {
      const evs = await client.query([url], { kinds: [1], limit: 1 }, { maxWait: 500 });
      expect(evs).toEqual([]);
      // ...and is reported, once, rather than silently returning nothing.
      expect([...client.unreachable]).toEqual([url]);
      expect(logs.filter((l) => l.includes('unreachable'))).toHaveLength(1);
      // Give any late 'error' event from the socket a chance to fire.
      await new Promise((r) => setTimeout(r, 300));
    } finally {
      client.close();
    }
  });

  it("a filter's limit caps the events taken from each relay instead of paginating past it", async () => {
    const relay = new MockRelay();
    await relay.start();
    const client = new RelayClient();
    try {
      relay.seed(Array.from({ length: 30 }, (_, i) =>
        finalizeEvent({ kind: 1, created_at: 1000 + i, content: `n${i}`, tags: [] }, hexToBytes(fixtureKey('poster'))) as NostrEvent));
      const one = await client.query([relay.url], { kinds: [1], limit: 1 });
      expect(one.map((e) => e.content)).toEqual(['n29']);
      expect(await client.query([relay.url], { kinds: [1], limit: 12 }, { pageSize: 5 })).toHaveLength(12);
      expect(await client.query([relay.url], { kinds: [1] }, { pageSize: 5 })).toHaveLength(30);
    } finally {
      client.close();
      await relay.stop();
    }
  });
});
