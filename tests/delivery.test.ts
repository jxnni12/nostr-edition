import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SMTPServer } from 'smtp-server';
import nodemailer, { type SendMailOptions } from 'nodemailer';
import { fileBaseName, sendToKindle, writeFiles } from '../src/outputs/index.js';
import { editionUploadAndSign } from '../src/publish.js';
import { fixtureKey, FIXTURE_NOW } from '../src/fixtures.js';
import { verifyStrict, type NostrEvent } from '../src/nostr.js';
import { RelayClient } from '../src/relays.js';
import { LocalKeySigner } from '../src/signer.js';
import { editionFrom, epubFor, gather } from '../src/pipeline.js';
import { THEME, baseConfig, startWorld, silent, type World } from './helpers.js';

const EPUB = Buffer.from('PK fake epub bytes');
const env = { SMTP_USERNAME: 'u', SMTP_PASSWORD: 'p', KINDLE_FROM_EMAIL: 'from@example.com', KINDLE_EMAIL: 'reader@kindle.example' };

describe('SMTP to Kindle (non-native adapter)', () => {
  it('sends the EPUB as an application/epub+zip attachment (mock transport)', async () => {
    const t = nodemailer.createTransport({ streamTransport: true, buffer: true });
    let raw = '';
    const orig = t.sendMail.bind(t);
    t.sendMail = (async (m: SendMailOptions) => {
      const info = await orig(m);
      raw = (info as unknown as { message: Buffer }).message.toString();
      return info;
    }) as typeof t.sendMail;
    await sendToKindle(baseConfig().outputs.kindle, EPUB, 'edition.epub', 'Edition', env, t);
    expect(raw).toContain('To: reader@kindle.example');
    expect(raw).toContain('application/epub+zip');
    expect(raw).toContain(EPUB.toString('base64'));
  });

  it('delivers to a real local SMTP server', async () => {
    let received = '';
    const server = new SMTPServer({
      authOptional: true, disabledCommands: ['STARTTLS'],
      onAuth: (_a, _s, cb) => cb(null, { user: 'u' }),
      onData: (stream, _s, cb) => { stream.on('data', (c: Buffer) => (received += c)); stream.on('end', () => cb()); },
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const port = (server.server.address() as { port: number }).port;
    try {
      await sendToKindle({ ...baseConfig().outputs.kindle, host: '127.0.0.1', port, secure: false }, EPUB, 'f.epub', 'Edition',
        env, nodemailer.createTransport({ host: '127.0.0.1', port, secure: false, ignoreTLS: true, auth: { user: 'u', pass: 'p' } }));
      expect(received).toContain('filename=f.epub');
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it('refuses to run without its env secrets', async () => {
    await expect(sendToKindle(baseConfig().outputs.kindle, EPUB, 'f.epub', 'x', {})).rejects.toThrow(/SMTP_USERNAME/);
  });
});

describe('file output for Kobo (non-native adapter)', () => {
  it('writes .epub and .kepub.epub', () => {
    const dir = mkdtempSync(join(tmpdir(), 'kobo-'));
    const paths = writeFiles(dir, 'edition-2026-12-16', EPUB, true);
    expect(paths.map((p) => p.split('/').pop())).toEqual(['edition-2026-12-16.epub', 'edition-2026-12-16.kepub.epub']);
    expect(paths.every((p) => existsSync(p) && readFileSync(p).equals(EPUB))).toBe(true);
  });
});

describe('output file names', () => {
  it('slugs titles and falls back to the d tag (live d tags are often UUIDs)', () => {
    expect(fileBaseName('Pentagon plans troop training — Guantánamo Bay!', 'x')).toBe('pentagon-plans-troop-training-guantanamo-bay');
    expect(fileBaseName('日本語', '01a2804d-8fac')).toBe('01a2804d-8fac');
    expect(fileBaseName(undefined, '../etc/passwd')).toBe('..-etc-passwd');
    expect(fileBaseName('a'.repeat(80), 'x')).toHaveLength(60);
  });
});

describe('Blossom (NIP-B7) upload', () => {
  let world: World | undefined;
  let client: RelayClient | undefined;
  afterEach(async () => { client?.close(); await world?.stop(); });

  it("uploads to the editor's kind 10063 server with a signed 24242 auth and tags the edition", async () => {
    const stored = new Map<string, Buffer>();
    let auth: NostrEvent | undefined;
    const http = createServer(async (req: IncomingMessage, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const body = Buffer.concat(chunks);
      const hash = createHash('sha256').update(body).digest('hex');
      auth = JSON.parse(Buffer.from(String(req.headers.authorization).replace(/^Nostr /, ''), 'base64').toString());
      const ok = req.method === 'PUT' && req.url === '/upload' && verifyStrict(auth) && auth!.kind === 24242 &&
        auth!.tags.some((t) => t[0] === 't' && t[1] === 'upload') && auth!.tags.some((t) => t[0] === 'x' && t[1] === hash);
      if (!ok) { res.writeHead(401, { 'X-Reason': 'bad auth' }); return res.end(); }
      stored.set(hash, body);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ url: `${base}/${hash}.epub`, sha256: hash, size: body.length, type: 'application/epub+zip', uploaded: 1 }));
    });
    await new Promise<void>((r) => http.listen(0, '127.0.0.1', () => r()));
    const base = `http://127.0.0.1:${(http.address() as { port: number }).port}`;
    try {
      world = await startWorld({ blossom: base });
      client = new RelayClient();
      const cfg = { ...world.cfg, blossom: { enabled: true, servers: [] } };
      const g = await gather(client, cfg, FIXTURE_NOW, silent);
      const template = editionFrom(g, cfg, FIXTURE_NOW, THEME);
      const epub = await epubFor(template, g, cfg, THEME);
      const signed = await editionUploadAndSign({ client, cfg, signer: new LocalKeySigner(fixtureKey('editor')),
        template, epub, editor: g.editorPubkey, log: silent });
      const sha = createHash('sha256').update(epub).digest('hex');
      expect(stored.get(sha)?.equals(epub)).toBe(true);
      expect(auth?.pubkey).toBe(world.fx.editorPubkey);
      const imeta = signed.tags.find((t) => t[0] === 'imeta')!;
      expect(imeta).toContain(`x ${sha}`);
      expect(imeta).toContain('m application/epub+zip');
      expect(verifyStrict(signed)).toBe(true);
    } finally {
      await new Promise<void>((r) => http.close(() => r()));
    }
  });
});
