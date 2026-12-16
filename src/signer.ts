/**
 * Signing. Production signing goes through a NIP-46 remote signer ("bunker"):
 * the editor's nsec never touches this code, CI, or disk.
 *
 *   NOSTR_BUNKER_URL     bunker://<signer-pubkey>?relay=wss://...&secret=...
 *   NOSTR_CLIENT_SECRET  64-hex key for THIS app's client identity (not the editor's key).
 *                        Generate once with `npm run client-key`; the bunker authorises it.
 *
 * LocalKeySigner exists only for tests/fixtures with throwaway keys.
 */
import { finalizeEvent, getPublicKey, type EventTemplate } from 'nostr-tools/pure';
import { BunkerSigner, parseBunkerInput } from 'nostr-tools/nip46';
import { hexToBytes } from 'nostr-tools/utils';
import type { SimplePool } from 'nostr-tools/pool';
import type { NostrEvent } from './nostr.js';

export interface Signer {
  getPublicKey(): Promise<string>;
  signEvent(t: EventTemplate): Promise<NostrEvent>;
  close?(): Promise<void>;
}

/** TESTS/FIXTURES ONLY. Never construct this with a real key. */
export class LocalKeySigner implements Signer {
  private sk: Uint8Array;
  constructor(hexKey: string) {
    this.sk = hexToBytes(hexKey);
  }
  async getPublicKey() {
    return getPublicKey(this.sk);
  }
  async signEvent(t: EventTemplate) {
    return finalizeEvent(t, this.sk) as NostrEvent;
  }
}

export async function bunkerSigner(bunkerUrl: string, clientSecretHex: string, pool?: SimplePool,
  timeoutMs = 60000): Promise<Signer> {
  const bp = await parseBunkerInput(bunkerUrl);
  if (!bp) throw new Error('NOSTR_BUNKER_URL is not a valid bunker:// URL or NIP-05');
  if (!/^[0-9a-f]{64}$/.test(clientSecretHex)) throw new Error('NOSTR_CLIENT_SECRET must be 64 hex chars');
  const signer = BunkerSigner.fromBunker(hexToBytes(clientSecretHex), bp, { pool, timeout: timeoutMs });
  await signer.connect();
  return {
    getPublicKey: () => signer.getPublicKey(),
    signEvent: async (t) => (await signer.signEvent(t)) as NostrEvent,
    close: () => signer.close(),
  };
}

export async function signerFromEnv(pool?: SimplePool): Promise<Signer> {
  const url = process.env.NOSTR_BUNKER_URL;
  const client = process.env.NOSTR_CLIENT_SECRET;
  if (!url || !client) throw new Error('Set NOSTR_BUNKER_URL and NOSTR_CLIENT_SECRET, or use --dry-run');
  return bunkerSigner(url, client, pool);
}
