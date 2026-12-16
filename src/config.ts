import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import * as nip19 from 'nostr-tools/nip19';
import { queryProfile } from 'nostr-tools/nip05';
import { absolutizeTheme, type Theme } from './theme.js';

/** Send-to-Kindle over SMTP. Only the *names* of env vars live in config; secrets stay in env. */
export interface KindleConfig {
  host: string;
  port: number;
  secure: boolean;
  usernameEnv: string;
  passwordEnv: string;
  fromEnv: string;
  toEnv: string;
}

export interface Config {
  /** Branding: path to a theme.json (relative to the config file) or an inline theme. Default: themes/default. */
  theme?: string | Theme;
  /** IANA timezone used for the edition date and article dates. */
  timezone: string;
  /** Editor identity: NIP-05, npub or hex. Must match the NIP-46 signer's pubkey. */
  editor: string;
  /** naddr of a NIP-51 people list (kind 30000), follow pack (39089) or contact list (3). Optional. */
  writerList: string;
  /** Writers as NIP-05 / npub / nprofile / hex, added to the list (or used alone). */
  authors: string[];
  /** Only include articles carrying at least one of these `t` tags (empty = no filter). */
  tags: string[];
  /** `lookback`: the last `lookbackHours`. `since-previous`: since the editor's previous edition (capped at `lookbackHours`). */
  window: 'lookback' | 'since-previous';
  lookbackHours: number;
  maxArticles: number;
  /** d-tag prefix for editions: `<idPrefix>-YYYY-MM-DD`. */
  idPrefix: string;
  /** Number editions: previous edition's `issue` tag + 1 (or 1). */
  issueNumbers: boolean;
  /** Where to look up kind 10002 / 10063 / lists (e.g. purplepag.es). */
  indexRelays: string[];
  /** For authors without a NIP-65 list, and as a safety net. */
  fallbackRelays: string[];
  /** Extra relays to publish to (the signer's NIP-65 write relays are always used). */
  publishRelays: string[];
  maxRelaysPerAuthor: number;
  /** Embed remote images in the EPUB (JPEG/PNG/GIF up to 3 MB). */
  fetchImages: boolean;
  /** Optional Blossom (NIP-B7) upload of the edition EPUB. */
  blossom: { enabled: boolean; servers: string[] };
  /** Non-Nostr outputs. */
  outputs: { dir: string; kobo: boolean; kindle: KindleConfig };
}

export const DEFAULT_CONFIG: Config = {
  timezone: 'UTC',
  editor: '',
  writerList: '',
  authors: [],
  tags: [],
  window: 'lookback',
  lookbackHours: 24,
  maxArticles: 10,
  idPrefix: 'edition',
  issueNumbers: false,
  indexRelays: ['wss://purplepag.es', 'wss://indexer.coracle.social'],
  fallbackRelays: ['wss://relay.damus.io', 'wss://nos.lol', 'wss://relay.primal.net'],
  publishRelays: [],
  maxRelaysPerAuthor: 3,
  fetchImages: true,
  blossom: { enabled: false, servers: [] },
  outputs: {
    dir: 'output',
    kobo: false,
    kindle: {
      host: 'smtp.gmail.com', port: 465, secure: true,
      usernameEnv: 'SMTP_USERNAME', passwordEnv: 'SMTP_PASSWORD', fromEnv: 'KINDLE_FROM_EMAIL', toEnv: 'KINDLE_EMAIL',
    },
  },
};

type Plain = Record<string, unknown>;
const isObj = (v: unknown): v is Plain => !!v && typeof v === 'object' && !Array.isArray(v);

/** Deep merge for plain objects; arrays and scalars from `over` replace `base`. */
export function merge<T>(base: T, over: unknown): T {
  if (!isObj(base) || !isObj(over)) return (over === undefined ? base : over) as T;
  const out: Plain = { ...base };
  for (const [k, v] of Object.entries(over)) out[k] = isObj(out[k]) && isObj(v) ? merge(out[k], v) : v;
  return out as T;
}

/** Defaults, overlaid with a JSON config file if given (missing file is an error only if `required`). */
export function loadConfig(path?: string, required = false): Config {
  if (!path || (!required && !existsSync(path))) return structuredClone(DEFAULT_CONFIG);
  const cfg = merge(structuredClone(DEFAULT_CONFIG), JSON.parse(readFileSync(path, 'utf8')));
  if (!['lookback', 'since-previous'].includes(cfg.window)) throw new Error(`config: window must be "lookback" or "since-previous"`);
  cfg.tags = cfg.tags.map((t) => t.toLowerCase());
  const dir = dirname(resolve(path));
  if (typeof cfg.theme === 'string') cfg.theme = resolve(dir, cfg.theme);
  else if (cfg.theme) cfg.theme = absolutizeTheme(cfg.theme, dir);
  return cfg;
}

/** npub / nprofile / hex / NIP-05 -> hex pubkey, or undefined (logged by caller). */
export async function resolvePubkey(id: string): Promise<string | undefined> {
  const s = id.trim();
  if (/^[0-9a-f]{64}$/.test(s)) return s;
  if (s.startsWith('npub1') || s.startsWith('nprofile1')) {
    try {
      const d = nip19.decode(s);
      if (d.type === 'npub') return d.data;
      if (d.type === 'nprofile') return d.data.pubkey;
    } catch {
      return undefined;
    }
  }
  if (s.includes('@')) {
    try {
      return (await queryProfile(s))?.pubkey;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export async function resolveAll(ids: string[], log: (m: string) => void): Promise<string[]> {
  const out: string[] = [];
  for (const id of ids) {
    const pk = await resolvePubkey(id);
    if (pk) out.push(pk);
    else log(`could not resolve author "${id}", skipping`);
  }
  return [...new Set(out)];
}
