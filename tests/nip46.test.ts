/**
 * NIP-46: the edition is signed by a remote signer over a relay. We run a tiny
 * bunker (throwaway keys) on the mock relay and drive it with the production code path.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { finalizeEvent, getPublicKey, type Event } from 'nostr-tools/pure';
import { SimplePool } from 'nostr-tools/pool';
import * as nip44 from 'nostr-tools/nip44';
import { bytesToHex, hexToBytes } from 'nostr-tools/utils';
import { fixtureKey } from '../src/fixtures.js';
import { MockRelay } from '../src/mock-relay.js';
import { verifyStrict } from '../src/nostr.js';
import { bunkerSigner } from '../src/signer.js';
import '../src/relays.js'; // installs the ws WebSocket implementation

function startBunker(relay: string, userSk: Uint8Array, bunkerSk: Uint8Array, secret: string) {
  const pool = new SimplePool();
  const bunkerPk = getPublicKey(bunkerSk);
  const sub = pool.subscribe([relay], { kinds: [24133], '#p': [bunkerPk] }, {
    onevent: async (ev: Event) => {
      const key = nip44.getConversationKey(bunkerSk, ev.pubkey);
      const req = JSON.parse(nip44.decrypt(ev.content, key)) as { id: string; method: string; params: string[] };
      let result = '';
      let error: string | undefined;
      if (req.method === 'connect') result = req.params[1] === secret ? 'ack' : (error = 'bad secret', '');
      else if (req.method === 'get_public_key') result = getPublicKey(userSk);
      else if (req.method === 'sign_event') result = JSON.stringify(finalizeEvent(JSON.parse(req.params[0]), userSk));
      else if (req.method === 'ping') result = 'pong';
      else error = 'unsupported';
      const resp = finalizeEvent({ kind: 24133, created_at: Math.floor(Date.now() / 1000), tags: [['p', ev.pubkey]],
        content: nip44.encrypt(JSON.stringify({ id: req.id, result, ...(error ? { error } : {}) }), key) }, bunkerSk);
      await Promise.any(pool.publish([relay], resp));
    },
  });
  return { bunkerPk, stop: () => { sub.close(); pool.destroy(); } };
}

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => cleanup?.());

describe('NIP-46 remote signing', () => {
  it('signs the edition via a bunker:// URL without the app ever holding the editor key', async () => {
    const relay = new MockRelay();
    await relay.start();
    const userSk = hexToBytes(fixtureKey('editor'));
    const bunker = startBunker(relay.url, userSk, hexToBytes(fixtureKey('bunker')), 's3cret');
    const url = `bunker://${bunker.bunkerPk}?relay=${encodeURIComponent(relay.url)}&secret=s3cret`;
    const clientKey = bytesToHex(hexToBytes(fixtureKey('nip46-client')));
    const signer = await bunkerSigner(url, clientKey, undefined, 10000);
    cleanup = async () => { await signer.close?.(); bunker.stop(); await relay.stop(); };

    expect(await signer.getPublicKey()).toBe(getPublicKey(userSk));
    const ev = await signer.signEvent({ kind: 30004, created_at: 1797426000, content: '', tags: [['d', 'edition-test']] });
    expect(verifyStrict(ev)).toBe(true);
    expect(ev.pubkey).toBe(getPublicKey(userSk));
    expect(relay.received.some((e) => e.kind === 24133)).toBe(true);
  });
});
