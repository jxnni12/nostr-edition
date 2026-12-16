import type { EventTemplate } from 'nostr-tools/pure';
import { editorBlossomServers, uploadEpub } from './blossom.js';
import type { Config } from './config.js';
import type { NostrEvent } from './nostr.js';
import type { RelayClient } from './relays.js';
import type { Signer } from './signer.js';

/** Optionally put the EPUB on Blossom, attach its hash to the edition, and sign via the signer. */
export async function editionUploadAndSign(o: {
  client: RelayClient; cfg: Config; signer: Signer; template: EventTemplate & { pubkey?: string };
  epub: Buffer; editor?: string; log: (m: string) => void;
}): Promise<NostrEvent> {
  const signerPk = await o.signer.getPublicKey();
  if (o.editor && signerPk !== o.editor) {
    throw new Error('signer pubkey does not match the configured editor; refusing to sign');
  }
  const tags = [...o.template.tags];
  if (o.cfg.blossom?.enabled) {
    const servers = [...new Set([
      ...(await editorBlossomServers(o.client, signerPk, [...o.cfg.indexRelays, ...o.cfg.fallbackRelays])),
      ...o.cfg.blossom.servers,
    ])];
    const up = servers.length ? await uploadEpub(o.epub, servers, o.signer, o.log) : undefined;
    if (up) {
      tags.push(['imeta', `url ${up.url}`, 'm application/epub+zip', `x ${up.sha256}`, `size ${up.size}`,
        'alt EPUB edition for e-readers']);
      tags.push(['r', up.url]);
    } else o.log('no Blossom upload; edition published without EPUB link');
  }
  const { kind, created_at, content } = o.template;
  return o.signer.signEvent({ kind, created_at, content, tags });
}
