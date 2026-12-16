import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const run = promisify(execFile);
const cli = (...args: string[]) => run('npx', ['tsx', 'src/cli.ts', ...args], { cwd: new URL('..', import.meta.url).pathname });

// Fixture mode uses fixed ports, so these run one after another in this file.
describe('CLI (offline fixtures)', () => {
  it('prints help and version', async () => {
    expect((await cli('--help')).stdout).toContain('render-article <naddr>');
    expect((await cli('--version')).stdout.trim()).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('build --dry-run writes an unsigned edition and an EPUB', async () => {
    const out = mkdtempSync(join(tmpdir(), 'cli-'));
    await cli('build', '--fixtures', '--dry-run', '--out', out, '--note', 'Hello from the editor.', '--issue', '3');
    const ed = JSON.parse(readFileSync(join(out, 'edition-2026-12-16.json'), 'utf8'));
    expect(ed.sig).toBeUndefined();
    expect(ed.tags).toContainEqual(['issue', '3']);
    expect(ed.tags).toContainEqual(['description', 'Hello from the editor.']);
    expect(existsSync(join(out, 'edition-2026-12-16.epub'))).toBe(true);
  });

  it('build signs and publishes (fixture key), printing the naddr and an njump link', async () => {
    const out = mkdtempSync(join(tmpdir(), 'cli-'));
    const { stdout } = await cli('build', '--fixtures', '--out', out);
    expect(stdout).toMatch(/^nostr:naddr1\w+\nhttps:\/\/njump\.me\/naddr1\w+\n$/);
  });

  it('publish-draft --dry-run prints the kind 30023 it would publish', async () => {
    const { stdout } = await cli('publish-draft', 'weekend-long-read', '--fixtures', '--dry-run');
    const ev = JSON.parse(stdout);
    expect(ev.kind).toBe(30023);
    expect(ev.tags).toContainEqual(['d', 'weekend-long-read']);
  });

  it('fails clearly on an unknown command or a missing --config file', async () => {
    await expect(cli('frobnicate')).rejects.toThrow(/unknown command/);
    await expect(cli('build', '--config', 'nope.json', '--dry-run')).rejects.toThrow(/ENOENT|no such file/);
  });
});
