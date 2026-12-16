/**
 * Optional: upload the EPUB to Blossom (NIP-B7 / BUD-02) so the edition event can
 * carry its URL and sha256. Readers' clients can then fetch it from ANY Blossom
 * server holding that hash — the file is content-addressed, not tied to a host.
 * Servers come from the editor's kind 10063 list, else from config.
 */
import { createHash } from 'node:crypto';
import { createUploadAuth, getServersFromServerListEvent, uploadBlob } from 'nostr-tools/nipb7';
import { KIND_BLOSSOM_SERVERS, latestByPubkey } from './nostr.js';
import type { RelayClient } from './relays.js';
import type { Signer } from './signer.js';

export async function editorBlossomServers(client: RelayClient, editor: string, relays: string[]): Promise<string[]> {
  const evs = await client.query(relays, { kinds: [KIND_BLOSSOM_SERVERS], authors: [editor] });
  const list = latestByPubkey(evs, KIND_BLOSSOM_SERVERS).get(editor);
  return list ? getServersFromServerListEvent(list).map((u) => u.toString()) : [];
}

export async function uploadEpub(data: Buffer, servers: string[], signer: Signer, log: (m: string) => void):
  Promise<{ url: string; sha256: string; size: number } | undefined> {
  const sha256 = createHash('sha256').update(data).digest('hex');
  const blob = new Blob([new Uint8Array(data)], { type: 'application/epub+zip' });
  let first: { url: string; sha256: string; size: number } | undefined;
  for (const server of servers) {
    try {
      const desc = await uploadBlob(server, blob, {
        auth: true,
        onAuth: (_s, hash) => createUploadAuth((t) => signer.signEvent(t), hash, { servers: server }),
      });
      if (desc.sha256 !== sha256) throw new Error('server returned a different hash');
      log(`uploaded EPUB to ${server}`);
      first ??= { url: desc.url, sha256, size: data.length };
    } catch (e) {
      log(`blossom upload to ${server} failed: ${(e as Error).message}`);
    }
  }
  return first;
}
