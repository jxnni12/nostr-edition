/**
 * Branding lives in a theme, not in code: title, subtitle, cover image, CSS override,
 * footer text and language. A theme is a JSON file (paths inside it are relative to
 * that file) or an inline object in the config. Custom CSS is appended after the
 * default theme's CSS, so a theme only needs to override what it changes.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface Theme {
  title?: string;
  subtitle?: string;
  /** Path (relative to the theme file) or https URL of a JPEG/PNG cover. Default: a generated text cover. */
  coverImage?: string;
  /** Path (relative to the theme file) of a CSS file appended after the default CSS. */
  css?: string;
  /** Markdown shown at the end of the edition. */
  footer?: string;
  /** BCP-47 language tag for the EPUB, e.g. "en", "en-GB", "de". */
  language?: string;
}

export interface ResolvedTheme {
  title: string;
  subtitle?: string;
  cover?: { data: Buffer; mime: string; ext: string };
  css: string;
  footer?: string;
  language: string;
}

export const DEFAULT_THEME_FILE = fileURLToPath(new URL('../themes/default/theme.json', import.meta.url));

const isUrl = (s: string) => /^https?:\/\//.test(s);

/** Make a theme's file paths absolute against `dir`. */
export function absolutizeTheme(t: Theme, dir: string): Theme {
  const abs = (p?: string) => (p && !isUrl(p) && !isAbsolute(p) ? resolve(dir, p) : p);
  return { ...t, css: abs(t.css), coverImage: abs(t.coverImage) };
}

export function readThemeFile(path: string): Theme {
  if (!existsSync(path)) throw new Error(`theme not found: ${path}`);
  return absolutizeTheme(JSON.parse(readFileSync(path, 'utf8')) as Theme, dirname(resolve(path)));
}

function sniff(buf: Buffer): { mime: string; ext: string } | undefined {
  if (buf[0] === 0xff && buf[1] === 0xd8) return { mime: 'image/jpeg', ext: 'jpg' };
  if (buf[0] === 0x89 && buf[1] === 0x50) return { mime: 'image/png', ext: 'png' };
  return undefined;
}

async function loadCover(src: string, fetchImpl: typeof fetch) {
  const data = isUrl(src)
    ? Buffer.from(await (await fetchImpl(src, { signal: AbortSignal.timeout(10000) })).arrayBuffer())
    : readFileSync(src);
  const kind = sniff(data);
  if (!kind) throw new Error(`theme coverImage must be a JPEG or PNG: ${src}`);
  return { data, ...kind };
}

/** Default theme overlaid with `spec` (a theme file path or an inline theme with absolute paths). */
export async function resolveTheme(spec?: string | Theme, fetchImpl: typeof fetch = fetch): Promise<ResolvedTheme> {
  const base = readThemeFile(DEFAULT_THEME_FILE);
  const user: Theme = typeof spec === 'string' ? readThemeFile(spec) : spec ?? {};
  const css = [base.css, user.css].filter((p): p is string => !!p)
    .map((p) => readFileSync(p, 'utf8')).join('\n/* --- theme override --- */\n');
  const pick = <K extends keyof Theme>(k: K) => (user[k] !== undefined ? user[k] : base[k]);
  return {
    title: pick('title') || 'Nostr Edition',
    subtitle: pick('subtitle') || undefined,
    cover: user.coverImage ? await loadCover(user.coverImage, fetchImpl) : undefined,
    css,
    footer: pick('footer') || undefined,
    language: pick('language') || 'en',
  };
}
