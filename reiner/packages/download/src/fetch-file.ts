/**
 * @file Fetching one URL into a file: http and https only, redirects followed only while they stay on the same
 * origin, a size and time limit, written into a private folder made next to the target and moved into place
 * only when it is complete.
 * @see {@link ../../../docs/architecture/tool-protocol.md#downloading-files | Tool protocol: downloading files}
 */
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { httpFailure, networkFailure } from './errors.ts';

/** The largest file saved; a longer download is stopped and nothing is written. */
export const MAX_BYTES = 200 * 1024 * 1024;
/** How long a download may take, in ms. */
export const TIMEOUT_MS = 120_000;
/** How many redirects on the same origin are followed before giving up. */
export const MAX_REDIRECTS = 5;

/**
 * The server redirects to another origin (another host, port or scheme). It is not followed: the user agreed
 * to one origin, and the headers were meant for it.
 */
export class RedirectedElsewhere extends Error {
  /** Where the server points. */
  readonly location: string;
  constructor(location: string) {
    super(`The server redirects to another site: ${location}`);
    this.location = location;
  }
}

export interface Fetched {
  bytes: number;
  contentType?: string;
  /** The address the file came from after redirects. */
  finalUrl: string;
}

export type Fetcher = typeof fetch;

/** An error from the network (fetch's TypeError, a timeout), not one of Reiner's own. */
const isNetworkFailure = (e: unknown): boolean => {
  const name = (e as { name?: unknown } | undefined)?.name;
  return e instanceof TypeError || name === 'TimeoutError' || name === 'AbortError';
};

/** A URL the tool may fetch: http or https, as a URL, or an error that says why not. */
export function checkUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`Not a URL: ${raw.slice(0, 200)}`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:')
    throw new Error(`Only http and https URLs: ${url.protocol}`);
  return url;
}

/** Read a response's body, stopping past the limit. */
async function body(res: Response, limit: number): Promise<Buffer> {
  const declared = Number(res.headers.get('content-length') ?? '');
  if (declared > limit) throw new Error(`The file is ${declared} bytes; the limit is ${limit}.`);
  if (!res.body) return Buffer.alloc(0);
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    total += chunk.byteLength;
    if (total > limit) throw new Error(`The file is over the ${limit}-byte limit; stopped.`);
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

/**
 * Ask for `url`, following redirects by hand: one that stays on the same origin is followed (a few times at
 * most); one that leaves it throws `RedirectedElsewhere`, so the headers never reach another site.
 */
async function request(
  url: URL,
  headers: Record<string, string>,
  fetcher: Fetcher,
  signal: AbortSignal,
): Promise<{ res: Response; from: URL }> {
  let from = url;
  for (let hops = 0; ; hops++) {
    const res = await fetcher(from, { headers, redirect: 'manual', signal });
    if (res.status < 300 || res.status > 399) return { res, from };
    await res.body?.cancel().catch(() => {});
    const location = res.headers.get('location');
    if (!location) throw new Error(`The server answered ${res.status} without saying where to go.`);
    let next: URL;
    try {
      next = new URL(location, from);
    } catch {
      throw new Error(`The server redirects to something that is not a URL: ${location.slice(0, 200)}`);
    }
    if (next.origin !== from.origin) throw new RedirectedElsewhere(next.href);
    if (hops >= MAX_REDIRECTS) throw new Error(`The server redirected more than ${MAX_REDIRECTS} times.`);
    from = next;
  }
}

/**
 * Download `url` to `target` (an absolute path the caller has checked). Headers are sent as given and never
 * logged. On any failure nothing new is left at `target`, and a file already there stays.
 */
export async function fetchFile(
  url: URL,
  target: string,
  headers: Record<string, string> = {},
  opts: {
    fetcher?: Fetcher;
    limit?: number;
    timeoutMs?: number;
    /** Called with a file already at `target`, once the download is complete (to move it to the recycle bin). */
    replacing?: (file: string) => Promise<void>;
  } = {},
): Promise<Fetched> {
  const timeoutMs = opts.timeoutMs ?? TIMEOUT_MS;
  const signal = AbortSignal.timeout(timeoutMs);
  let got: { res: Response; from: URL };
  try {
    got = await request(url, headers, opts.fetcher ?? fetch, signal);
  } catch (e) {
    // Reiner's own refusals pass as they are; a network failure says what it was, not just "fetch failed".
    if (e instanceof RedirectedElsewhere || !isNetworkFailure(e)) throw e;
    throw new Error(networkFailure(e, url, timeoutMs));
  }
  const { res, from } = got;
  if (!res.ok) throw await httpFailure(res);
  const data = await body(res, opts.limit ?? MAX_BYTES);
  await mkdir(path.dirname(target), { recursive: true });
  // Staged in a folder created just now, exclusively, next to the target (same drive, so the move is a
  // rename): nothing already there, a file or a link, is written through or removed. Only that folder is
  // cleaned up afterwards.
  const stage = await mkdtemp(path.join(path.dirname(target), '.reiner-download-'));
  const part = path.join(stage, path.basename(target));
  try {
    await writeFile(part, data, { flag: 'wx' });
    if (opts.replacing && existsSync(target)) await opts.replacing(target);
    await rename(part, target);
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
  const contentType = res.headers.get('content-type') ?? undefined;
  return { bytes: data.length, finalUrl: from.href, ...(contentType ? { contentType } : {}) };
}
