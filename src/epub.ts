/**
 * EPUB 3 renderer for an edition (kind 30004). This is one *view* of the edition
 * event; the event itself is the source of truth.
 */
import { createHash } from 'node:crypto';
import JSZip from 'jszip';
import { marked } from 'marked';
import sanitizeHtml from 'sanitize-html';
import QRCode from 'qrcode';
import { Resvg } from '@resvg/resvg-js';
import * as nip19 from 'nostr-tools/nip19';
import { editionArticleCoords, editionTitle } from './edition.js';
import {
  coordinate, displayName, naddrFor, publishedAt, tagValue, type NostrEvent, type Profile,
} from './nostr.js';
import type { ResolvedTheme } from './theme.js';

export interface RenderInput {
  edition: { kind: number; created_at: number; tags: string[][]; pubkey?: string };
  articles: Map<string, NostrEvent>; // coordinate -> event
  profiles: Map<string, Profile>;
  relayHints: Map<string, string[]>; // pubkey -> relays for naddr hints
  timezone: string;
  fetchImages?: boolean;
  fetchImpl?: typeof fetch;
  theme: ResolvedTheme;
  /** `article`: a single kind 30023 rendered on its own (no contents page). Default `edition`. */
  mode?: 'edition' | 'article';
}


export const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const xhtml = (lang: string, title: string, body: string) => `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="${esc(lang)}" xml:lang="${esc(lang)}">
<head><meta charset="utf-8"/><title>${esc(title)}</title><link rel="stylesheet" type="text/css" href="style.css"/></head>
<body>
${body}
</body>
</html>
`;

const SANITIZE: sanitizeHtml.IOptions = {
  allowedTags: ['p', 'br', 'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'em', 'strong', 'b', 'i', 'u', 's', 'del',
    'blockquote', 'pre', 'code', 'ul', 'ol', 'li', 'a', 'img', 'table', 'thead', 'tbody', 'tr', 'th', 'td',
    'sup', 'sub', 'div', 'span', 'figure', 'figcaption'],
  allowedAttributes: { a: ['href', 'title'], img: ['src', 'alt', 'title'] },
  allowedSchemes: ['http', 'https', 'mailto', 'nostr', 'lightning'],
  selfClosing: ['img', 'br', 'hr'],
  disallowedTagsMode: 'discard',
  nonTextTags: ['script', 'style', 'textarea', 'option', 'noscript', 'iframe', 'object', 'embed', 'svg', 'video', 'audio'],
};

/** Markdown (NIP-23) -> sanitised, XHTML-safe fragment. */
export function articleHtml(markdown: string): string {
  const html = marked.parse(markdown, { async: false, gfm: true }) as string;
  return sanitizeHtml(html, SANITIZE);
}

function sniffImage(buf: Buffer): { ext: string; mime: string } | undefined {
  if (buf[0] === 0xff && buf[1] === 0xd8) return { ext: 'jpg', mime: 'image/jpeg' };
  if (buf[0] === 0x89 && buf[1] === 0x50) return { ext: 'png', mime: 'image/png' };
  if (buf[0] === 0x47 && buf[1] === 0x49) return { ext: 'gif', mime: 'image/gif' };
  return undefined;
}

class ImageStore {
  items: { href: string; id: string; mime: string; data: Buffer; props?: string }[] = [];
  private cache = new Map<string, string | null>();
  constructor(private enabled: boolean, private fetchImpl: typeof fetch) {}

  add(name: string, mime: string, data: Buffer, props?: string): string {
    const href = `images/${name}`;
    this.items.push({ href, id: `img-${this.items.length}`, mime, data, props });
    return href;
  }

  async remote(url: string): Promise<string | null> {
    if (!this.enabled || !/^https?:\/\//.test(url)) return null;
    if (this.cache.has(url)) return this.cache.get(url)!;
    let href: string | null = null;
    try {
      const res = await this.fetchImpl(url, { signal: AbortSignal.timeout(6000) });
      const buf = Buffer.from(await res.arrayBuffer());
      const kind = res.ok && buf.length <= 3_000_000 ? sniffImage(buf) : undefined;
      if (kind) href = this.add(`r-${createHash('sha256').update(url).digest('hex').slice(0, 12)}.${kind.ext}`, kind.mime, buf);
    } catch {
      href = null;
    }
    this.cache.set(url, href);
    return href;
  }

  /** Embed fetchable <img>s; replace the rest with [alt text] (no remote loads on the device). */
  async localize(fragment: string): Promise<string> {
    const re = /<img\b([^>]*?)\/?>/g;
    const found = [...fragment.matchAll(re)];
    const out: string[] = [];
    let last = 0;
    for (const m of found) {
      const src = /src="([^"]*)"/.exec(m[1])?.[1]?.replace(/&amp;/g, '&') ?? '';
      const alt = /alt="([^"]*)"/.exec(m[1])?.[1] ?? 'image';
      const href = await this.remote(src);
      out.push(fragment.slice(last, m.index));
      out.push(href ? `<img src="${href}" alt="${alt}" />` : `<em>[${alt || 'image'}]</em>`);
      last = m.index! + m[0].length;
    }
    out.push(fragment.slice(last));
    return out.join('');
  }
}

export async function qrPng(data: string): Promise<Buffer> {
  return QRCode.toBuffer(data, { errorCorrectionLevel: 'M', margin: 3, scale: 6, type: 'png' });
}

function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  let cur = '';
  for (const w of text.split(/\s+/)) {
    if (cur && (cur + ' ' + w).length > width) { lines.push(cur); cur = w; } else cur = (cur + ' ' + w).trim();
  }
  return cur ? [...lines, cur] : lines;
}

export function coverPng(title: string, dateLong: string, tagline: string, subtitle?: string): Buffer {
  const lines = wrap(title, 18);
  const text = lines.map((l, i) =>
    `<text x="600" y="${560 + i * 120}" font-size="100" text-anchor="middle" font-family="DejaVu Serif, Liberation Serif, Noto Serif, serif" font-weight="bold">${esc(l)}</text>`).join('');
  let y = 560 + lines.length * 120;
  const sub = subtitle ? wrap(subtitle, 34).map((l, i) =>
    `<text x="600" y="${y - 40 + i * 64}" font-size="52" text-anchor="middle" font-family="DejaVu Serif, Liberation Serif, Noto Serif, serif" font-style="italic">${esc(l)}</text>`).join('') : '';
  if (subtitle) y += wrap(subtitle, 34).length * 64 + 20;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="1600">
<rect width="1200" height="1600" fill="#fff"/><rect x="60" y="60" width="1080" height="1480" fill="none" stroke="#000" stroke-width="8"/>
${text}${sub}<line x1="300" y1="${y}" x2="900" y2="${y}" stroke="#000" stroke-width="4"/>
<text x="600" y="${y + 90}" font-size="56" text-anchor="middle" font-family="DejaVu Serif, Liberation Serif, Noto Serif, serif">${esc(dateLong)}</text>
<text x="600" y="${y + 170}" font-size="44" text-anchor="middle" font-family="DejaVu Serif, Liberation Serif, Noto Serif, serif" font-style="italic">${esc(tagline)}</text>
</svg>`;
  return Buffer.from(new Resvg(svg, { font: { loadSystemFonts: true, defaultFontFamily: 'DejaVu Serif', serifFamily: 'DejaVu Serif' } }).render().asPng());
}

const fmtDate = (ts: number, tz: string, lang = 'en') => new Intl.DateTimeFormat(lang === 'en' ? 'en-GB' : lang,
  { timeZone: tz, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(ts * 1000));

export async function renderEpub(inp: RenderInput): Promise<Buffer> {
  const ed = inp.edition;
  const title = editionTitle(ed);
  const single = inp.mode === 'article';
  const baseTitle = single ? title : title.split(' — ')[0];
  const issue = tagValue(ed, 'issue');
  const issueLabel = issue && /^\d+$/.test(issue) ? `No. ${issue}` : undefined;
  const note = tagValue(ed, 'description')?.trim();
  const dateLong = fmtDate(ed.created_at, inp.timezone, inp.theme.language);
  const images = new ImageStore(inp.fetchImages ?? false, inp.fetchImpl ?? fetch);
  const theme = inp.theme;
  const lang = theme.language;
  const page = (t: string, body: string) => xhtml(lang, t, body);

  const ordered = editionArticleCoords(ed)
    .map(({ coord }) => inp.articles.get(`${coord.kind}:${coord.pubkey}:${coord.d}`))
    .filter((e): e is NostrEvent => !!e);

  const coverHref = theme.cover
    ? images.add(`cover.${theme.cover.ext}`, theme.cover.mime, theme.cover.data, 'cover-image')
    : images.add('cover.png', 'image/png', coverPng(baseTitle, dateLong, single
      ? `by ${ordered[0] ? displayName(ordered[0].pubkey, inp.profiles.get(ordered[0].pubkey) ?? {}) : 'unknown'}`
      : `${issueLabel ? `${issueLabel} · ` : ''}${ordered.length} article${ordered.length === 1 ? '' : 's'} from Nostr`,
    single ? undefined : theme.subtitle), 'cover-image');

  const chapters: { file: string; title: string; author: string; body: string }[] = [];
  for (const [i, ev] of ordered.entries()) {
    const n = i + 1;
    const profile = inp.profiles.get(ev.pubkey) ?? {};
    const author = displayName(ev.pubkey, profile);
    const aTitle = tagValue(ev, 'title') || 'Untitled';
    const summary = tagValue(ev, 'summary');
    const lead = tagValue(ev, 'image');
    const naddr = naddrFor(ev, inp.relayHints.get(ev.pubkey) ?? []);
    const naddrQr = images.add(`qr-naddr-${n}.png`, 'image/png', await qrPng(`nostr:${naddr}`));
    let zap = `<div class="zap">
<h3>Support ${esc(author)}</h3>
<p>Scan with your phone to open this article in a Nostr app and zap it. The zap (NIP-57) is attributed to this exact article.</p>
<p><img src="${naddrQr}" alt="QR code linking to this article on Nostr" /></p>
<p class="small">nostr:${naddr}</p>`;
    if (profile.lud16) {
      const lnQr = images.add(`qr-ln-${n}.png`, 'image/png', await qrPng(`lightning:${profile.lud16}`));
      zap += `
<p>No Nostr app? Tip directly over Lightning:</p>
<p><img src="${lnQr}" alt="Lightning address QR code" /></p>
<p class="small">Lightning address: ${esc(profile.lud16)}</p>`;
    } else {
      zap += `\n<p class="small">This writer has not published a Lightning address.</p>`;
    }
    zap += `\n<p class="small">Author: ${nip19.npubEncode(ev.pubkey)}</p>\n</div>`;

    const leadHref = lead ? await images.remote(lead) : null;
    const body = await images.localize(articleHtml(ev.content));
    const date = fmtDate(publishedAt(ev), inp.timezone, lang);
    chapters.push({
      file: `article-${n}.xhtml`, title: aTitle, author,
      body: `<section epub:type="chapter">
<h1>${esc(aTitle)}</h1>
<p class="byline">${esc(author)} · ${esc(date)}</p>
${summary ? `<p class="summary">${esc(summary)}</p>` : ''}
${leadHref ? `<div class="lead-image"><img src="${leadHref}" alt="" /></div>` : ''}
${body}
${zap}
</section>`,
    });
  }

  // Editor's note (the edition's NIP-51 `description`), as the first chapter.
  if (note) {
    chapters.unshift({ file: 'editor-note.xhtml', title: 'From the editor', author: '',
      body: `<section epub:type="foreword">\n<h1>From the editor</h1>\n${await images.localize(articleHtml(note))}\n</section>` });
  }

  const d = tagValue(ed, 'd') ?? 'edition';
  const uuidHex = createHash('sha256').update(`${ed.pubkey ?? ''}:${d}`).digest('hex');
  const uuid = `${uuidHex.slice(0, 8)}-${uuidHex.slice(8, 12)}-4${uuidHex.slice(13, 16)}-a${uuidHex.slice(17, 20)}-${uuidHex.slice(20, 32)}`;
  const modified = new Date(ed.created_at * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');

  const editionLink = ed.pubkey
    ? `nostr:${nip19.naddrEncode({ kind: ed.kind, pubkey: ed.pubkey, identifier: d })}` : undefined;
  const aboutTitle = single ? 'About this article' : 'About this edition';
  const aboutBody = single ? `<section epub:type="afterword"><h1>${aboutTitle}</h1>
<p>This article is a Nostr event: a NIP-23 long-form post (kind 30023), signed by its author and reproduced unaltered. Any Nostr client can open it; this EPUB is just one way to read it.</p>
${editionLink ? `<p class="small">${editionLink}</p>` : ''}
${theme.footer ? `<div class="footer">${articleHtml(theme.footer)}</div>` : ''}</section>`
    : `<section epub:type="afterword"><h1>${aboutTitle}</h1>
<p>This edition is a Nostr event: a NIP-51 curation set (kind 30004) listing each article by its address. Any Nostr client can open it; this EPUB is just one way to read it.</p>
${editionLink ? `<p class="small">${editionLink}</p>` : '<p>(Unsigned preview: not yet published to relays.)</p>'}
<p>Articles are reproduced unaltered from their authors' signed events.</p>
${theme.footer ? `<div class="footer">${articleHtml(theme.footer)}</div>` : ''}</section>`;

  const files: Record<string, string> = {
    'cover.xhtml': page(baseTitle, `<div class="cover"><img src="${coverHref}" alt="${esc(baseTitle)}, ${esc(dateLong)}" /></div>`),
    'contents.xhtml': page('Contents', `<section epub:type="toc"><h1>${esc(baseTitle)}</h1>
${theme.subtitle ? `<p class="subtitle">${esc(theme.subtitle)}</p>` : ''}<p>${issueLabel ? `${issueLabel} · ` : ''}${esc(dateLong)}</p>
<ol class="toc">
${chapters.map((c) => `<li><a href="${c.file}">${esc(c.title)}</a>${c.author ? `<br /><span class="who">${esc(c.author)}</span>` : ''}</li>`).join('\n')}
</ol></section>`),
    'about.xhtml': page(aboutTitle, aboutBody),
  };
  if (single) delete files['contents.xhtml'];
  for (const c of chapters) files[c.file] = page(c.title, c.body);

  const navList = chapters.map((c) => `<li><a href="${c.file}">${esc(c.title)}</a></li>`).join('\n');
  files['nav.xhtml'] = page('Contents', `<nav epub:type="toc" id="toc"><h1>Contents</h1><ol>
${single ? '' : '<li><a href="contents.xhtml">Contents</a></li>'}
${navList}
<li><a href="about.xhtml">${aboutTitle}</a></li>
</ol></nav>
<nav epub:type="landmarks" hidden="hidden"><ol>
<li><a epub:type="cover" href="cover.xhtml">Cover</a></li>
${single ? '' : '<li><a epub:type="toc" href="contents.xhtml">Contents</a></li>'}
<li><a epub:type="bodymatter" href="${chapters[0]?.file ?? 'about.xhtml'}">Start</a></li>
</ol></nav>`);

  const ncxPoints = [...(single ? [] : [{ file: 'contents.xhtml', title: 'Contents' }]), ...chapters,
    { file: 'about.xhtml', title: aboutTitle }]
    .map((c, i) => `<navPoint id="np${i + 1}" playOrder="${i + 1}"><navLabel><text>${esc(c.title)}</text></navLabel><content src="${c.file}"/></navPoint>`).join('\n');
  const ncx = `<?xml version="1.0" encoding="utf-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><head><meta name="dtb:uid" content="urn:uuid:${uuid}"/></head>
<docTitle><text>${esc(title)}</text></docTitle><navMap>
${ncxPoints}
</navMap></ncx>
`;

  const authors = [...new Set(chapters.map((c) => c.author).filter(Boolean))];
  const pages = ['cover.xhtml', ...(single ? [] : ['contents.xhtml']), ...chapters.map((c) => c.file), 'about.xhtml'];
  const opf = `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid" xml:lang="${esc(lang)}">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="bookid">urn:uuid:${uuid}</dc:identifier>
<dc:title>${esc(title)}</dc:title>
<dc:language>${esc(lang)}</dc:language>
<dc:publisher>nostr-edition</dc:publisher>
${authors.map((a) => `<dc:creator>${esc(a)}</dc:creator>`).join('\n')}
<dc:date>${modified}</dc:date>
<meta property="dcterms:modified">${modified}</meta>
<meta name="cover" content="img-0"/>
</metadata>
<manifest>
<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
<item id="css" href="style.css" media-type="text/css"/>
${pages.map((p) => `<item id="${p.replace('.xhtml', '')}" href="${p}" media-type="application/xhtml+xml"/>`).join('\n')}
${images.items.map((im) => `<item id="${im.id}" href="${im.href}" media-type="${im.mime}"${im.props ? ` properties="${im.props}"` : ''}/>`).join('\n')}
</manifest>
<spine toc="ncx">
${pages.map((p) => `<itemref idref="${p.replace('.xhtml', '')}"/>`).join('\n')}
</spine>
</package>
`;

  const zip = new JSZip();
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
  zip.file('META-INF/container.xml', `<?xml version="1.0" encoding="utf-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
<rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>
`);
  zip.file('OEBPS/content.opf', opf);
  zip.file('OEBPS/toc.ncx', ncx);
  zip.file('OEBPS/style.css', theme.css);
  for (const [name, content] of Object.entries(files)) zip.file(`OEBPS/${name}`, content);
  for (const im of images.items) zip.file(`OEBPS/${im.href}`, im.data);
  // Deterministic timestamps so identical editions give identical bytes (and Blossom hashes).
  const fixed = new Date(ed.created_at * 1000);
  zip.forEach((_, f) => { f.date = fixed; });
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', mimeType: 'application/epub+zip' });
}

/** Coordinates key helper for callers. */
export const keyOf = coordinate;
