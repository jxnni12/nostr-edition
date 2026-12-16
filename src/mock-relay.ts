/**
 * In-memory NIP-01 relay for tests and offline demos.
 *
 * Supports EVENT (with verification and OK), REQ (multiple filters, limit,
 * EOSE, live subscriptions), CLOSE. Ephemeral kinds (20000-29999) are broadcast
 * but not stored, which is enough to carry NIP-46 traffic.
 * Like many real relays it keeps every version of addressable events, so the
 * client's own "latest wins" logic is exercised. `seed()` bypasses validation
 * so tests can plant tampered events.
 */
import { WebSocketServer, type WebSocket } from 'ws';
import { matchFilter, type Filter } from 'nostr-tools/filter';
import { verifyStrict, type NostrEvent } from './nostr.js';

export interface MockRelayOptions { port?: number; maxLimit?: number }

export class MockRelay {
  private wss?: WebSocketServer;
  readonly events: NostrEvent[] = [];
  readonly received: NostrEvent[] = [];
  private subs = new Map<WebSocket, Map<string, Filter[]>>();
  url = '';
  reqCount = 0;

  constructor(private opts: MockRelayOptions = {}) {}

  async start(): Promise<string> {
    this.wss = new WebSocketServer({ port: this.opts.port ?? 0, host: '127.0.0.1' });
    await new Promise<void>((res) => this.wss!.once('listening', () => res()));
    const addr = this.wss.address();
    const port = typeof addr === 'object' && addr ? addr.port : this.opts.port;
    this.url = `ws://127.0.0.1:${port}`;
    this.wss.on('connection', (ws) => {
      this.subs.set(ws, new Map());
      ws.on('message', (raw) => this.handle(ws, raw.toString()));
      ws.on('close', () => this.subs.delete(ws));
    });
    return this.url;
  }

  seed(events: NostrEvent[]): void {
    this.events.push(...events);
  }

  async stop(): Promise<void> {
    for (const ws of this.subs.keys()) ws.terminate();
    await new Promise<void>((res) => (this.wss ? this.wss.close(() => res()) : res()));
  }

  private send(ws: WebSocket, msg: unknown[]) {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
  }

  private handle(ws: WebSocket, raw: string) {
    let msg: unknown[];
    try {
      msg = JSON.parse(raw);
    } catch {
      return this.send(ws, ['NOTICE', 'invalid json']);
    }
    const [type, ...rest] = msg as [string, ...unknown[]];
    if (type === 'EVENT') {
      const ev = rest[0] as NostrEvent;
      if (!verifyStrict(ev)) return this.send(ws, ['OK', (ev as NostrEvent)?.id ?? '', false, 'invalid: bad id or sig']);
      this.received.push(ev);
      const ephemeral = ev.kind >= 20000 && ev.kind < 30000;
      if (!ephemeral && !this.events.some((e) => e.id === ev.id)) this.events.push(ev);
      this.send(ws, ['OK', ev.id, true, '']);
      for (const [client, subs] of this.subs) {
        for (const [subId, filters] of subs) {
          if (filters.some((f) => matchFilter(f, ev))) this.send(client, ['EVENT', subId, ev]);
        }
      }
    } else if (type === 'REQ') {
      this.reqCount++;
      const [subId, ...filters] = rest as [string, ...Filter[]];
      this.subs.get(ws)?.set(subId, filters);
      const sent = new Set<string>();
      for (const f of filters) {
        const matches = this.events
          .filter((e) => matchFilter(f, e))
          .sort((a, b) => b.created_at - a.created_at);
        const cap = Math.min(f.limit ?? Infinity, this.opts.maxLimit ?? Infinity);
        for (const e of matches.slice(0, cap)) {
          if (sent.has(e.id)) continue;
          sent.add(e.id);
          this.send(ws, ['EVENT', subId, e]);
        }
      }
      this.send(ws, ['EOSE', subId]);
    } else if (type === 'CLOSE') {
      this.subs.get(ws)?.delete(rest[0] as string);
    }
  }
}
