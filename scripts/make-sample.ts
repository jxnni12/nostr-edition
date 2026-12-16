/**
 * Regenerates output/sample-edition.json + output/sample-digest.epub and fixtures/events.json
 * entirely offline: fixtures -> mock relays -> edition (signed with the THROWAWAY fixture
 * editor key) -> published to the mock relay -> fetched back by naddr -> EPUB.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { loadConfig } from '../src/config.js';
import { resolveTheme } from '../src/theme.js';
import { editionNaddr } from '../src/edition.js';
import { buildFixtures, fixtureKey, FIXTURE_NOW } from '../src/fixtures.js';
import { MockRelay } from '../src/mock-relay.js';
import { RelayClient } from '../src/relays.js';
import { LocalKeySigner } from '../src/signer.js';
import { editionUploadAndSign } from '../src/publish.js';
import { collectForEdition, editionFrom, epubFor, gather, publishTargets } from '../src/pipeline.js';

const log = (m: string) => console.error(`[sample] ${m}`);
const a = new MockRelay({ port: 7771 });
const b = new MockRelay({ port: 7772 });
await a.start();
await b.start();
const fx = buildFixtures(a.url, b.url);
a.seed(fx.index);
b.seed(fx.outbox);
mkdirSync('fixtures', { recursive: true });
writeFileSync('fixtures/events.json', JSON.stringify({
  note: 'Throwaway fixture keys (derived from public seeds); placeholder text. index -> relay A, outbox -> relay B.',
  relayA: a.url, relayB: b.url, writerList: fx.writerList, index: fx.index, outbox: fx.outbox,
}, null, 2) + '\n');

const cfg = Object.assign(loadConfig(), {
  editor: fx.editorPubkey, writerList: fx.writerList, authors: [], indexRelays: [a.url],
  fallbackRelays: [a.url], publishRelays: [], fetchImages: false, blossom: { enabled: false, servers: [] },
});
const theme = await resolveTheme();
const client = new RelayClient({ log });
const g = await gather(client, cfg, FIXTURE_NOW, log);
const template = editionFrom(g, cfg, FIXTURE_NOW, theme);
const signed = await editionUploadAndSign({ client, cfg, signer: new LocalKeySigner(fixtureKey('editor')), template,
  epub: Buffer.alloc(0), editor: g.editorPubkey, log });
await client.publish(await publishTargets(client, cfg, signed.pubkey), signed);
const naddr = editionNaddr(signed, [a.url]);
const r = await collectForEdition(client, cfg, naddr, log);
const epub = await epubFor(r.edition, r, cfg, theme);
mkdirSync('output', { recursive: true });
writeFileSync('output/sample-edition.json', JSON.stringify(r.edition, null, 2) + '\n');
writeFileSync('output/sample-digest.epub', epub);
log(`edition nostr:${naddr}`);
log('wrote output/sample-edition.json, output/sample-digest.epub, fixtures/events.json');
client.close();
await a.stop();
await b.stop();
