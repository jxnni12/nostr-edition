import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** Plain files to sideload or sync. With `kobo`, also a `.kepub.epub` copy for Kobo's richer renderer. */
export function writeFiles(dir: string, baseName: string, epub: Buffer, kobo: boolean): string[] {
  mkdirSync(dir, { recursive: true });
  const paths = [join(dir, `${baseName}.epub`)];
  if (kobo) paths.push(join(dir, `${baseName}.kepub.epub`));
  for (const p of paths) writeFileSync(p, epub);
  return paths;
}

/** A safe, readable file base name from a title (ASCII, dashes, max 60 chars), else `fallback`. */
export function fileBaseName(title: string | undefined, fallback: string): string {
  const slug = (title ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '');
  return slug || fallback.replace(/[^\w.-]+/g, '-') || 'article';
}
