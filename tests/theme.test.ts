import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { loadConfig } from '../src/config.js';
import { qrPng } from '../src/epub.js';
import { FIXTURE_NOW } from '../src/fixtures.js';
import { RelayClient } from '../src/relays.js';
import { editionFrom, epubFor, gather } from '../src/pipeline.js';
import { resolveTheme } from '../src/theme.js';
import { startWorld, silent, type World } from './helpers.js';

let world: World | undefined;
let client: RelayClient | undefined;
afterEach(async () => { client?.close(); await world?.stop(); world = client = undefined; });

describe('themes', () => {
  it('the default theme is neutral', async () => {
    const t = await resolveTheme();
    expect(t.title).toBe('Nostr Edition');
    expect(t.language).toBe('en');
    expect(t.cover).toBeUndefined();
    expect(t.css).toContain('.zap');
  });

  it('applies title, subtitle, cover, CSS override, footer and language from a theme file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'theme-'));
    writeFileSync(join(dir, 'cover.png'), await qrPng('cover'));
    writeFileSync(join(dir, 'paper.css'), 'body { font-family: "Paper Serif"; }');
    writeFileSync(join(dir, 'theme.json'), JSON.stringify({
      title: 'The Ridge Gazette', subtitle: 'Notes from the hill', coverImage: 'cover.png', css: 'paper.css',
      footer: 'Until *tomorrow*.', language: 'de',
    }));
    // Config refers to the theme relative to the config file.
    writeFileSync(join(dir, 'cfg.json'), JSON.stringify({ theme: 'theme.json' }));
    const theme = await resolveTheme(loadConfig(join(dir, 'cfg.json')).theme);

    world = await startWorld();
    client = new RelayClient();
    const g = await gather(client, world.cfg, FIXTURE_NOW, silent);
    const template = editionFrom(g, world.cfg, FIXTURE_NOW, theme);
    expect(template.tags.find((t) => t[0] === 'title')?.[1]).toMatch(/^The Ridge Gazette — /);

    const zip = await JSZip.loadAsync(await epubFor(template, g, world.cfg, theme));
    const css = await zip.file('OEBPS/style.css')!.async('string');
    expect(css).toContain('.zap'); // default kept
    expect(css.indexOf('Paper Serif')).toBeGreaterThan(css.indexOf('.zap')); // override after
    expect(zip.file('OEBPS/images/cover.png')).toBeTruthy();
    expect(zip.file('OEBPS/images/cover.png')!.name).toBe('OEBPS/images/cover.png');
    const opf = await zip.file('OEBPS/content.opf')!.async('string');
    expect(opf).toContain('<dc:language>de</dc:language>');
    const contents = await zip.file('OEBPS/contents.xhtml')!.async('string');
    expect(contents).toContain('Notes from the hill');
    expect(contents).toContain('lang="de"');
    const about = await zip.file('OEBPS/about.xhtml')!.async('string');
    expect(about).toContain('Until <em>tomorrow</em>.');
  });

  it('rejects a cover that is not JPEG or PNG', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'theme-'));
    writeFileSync(join(dir, 'c.gif'), 'GIF89a');
    await expect(resolveTheme({ coverImage: join(dir, 'c.gif') })).rejects.toThrow(/JPEG or PNG/);
  });
});
