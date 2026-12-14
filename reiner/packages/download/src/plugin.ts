/**
 * @file The download plugin: `reiner__download`, which saves a file from a URL into the project (an exported
 * article, a generated report), after the user says yes. Not tied to any one service.
 * @see {@link ../../../docs/architecture/tool-protocol.md#downloading-files | Tool protocol: downloading files}
 * @see {@link ../../../docs/architecture/plugins.md | Plugins}
 */
import { statSync } from 'node:fs';
import {
  moveToTrash,
  type PluginContext,
  type PluginHost,
  type PluginSession,
  type ReinerPlugin,
  safeTarget,
  type ToolAnswer,
  toolsOff,
} from '@co-reiner/core';
import { z } from 'zod';
import { checkUrl, type Fetcher, fetchFile, RedirectedElsewhere } from './fetch-file.ts';

export const DOWNLOAD_TOOL = 'reiner__download';

const Args = z.object({
  url: z.string().min(1).max(4000),
  /** Where to save it, relative to the project folder (the one holding `.reiner`). */
  path: z.string().min(1).max(500),
  headers: z.record(z.string().min(1).max(200), z.string().max(8000)).optional(),
  reason: z.string().max(500).optional(),
});

/** The tools line, once per chat: named only in prose, a tool is not seen as one. */
const LINE = `\n\nOne more tool you can call the same way: ${DOWNLOAD_TOOL}, which saves a file from a URL into the project folder (path relative to it; never .git or .reiner), after the user agrees. Call it like {"name":"${DOWNLOAD_TOOL}","arguments":{"url":"https://example.com/export.docx","path":"docs/export.docx","headers":{"Accept":"application/octet-stream"}}}; headers are optional.`;

const size = (n: number) =>
  n >= 1024 * 1024
    ? `${(n / 1024 / 1024).toFixed(1)} MB`
    : n >= 1024
      ? `${Math.round(n / 1024)} KB`
      : `${n} bytes`;

const refused = (line: string, summary: string): ToolAnswer => ({ lines: [line], summary });

/** The most of a header's value shown in the question; a longer one is cut, with its length. */
const HEADER_SHOWN = 80;

/** Headers that carry a sign-in: only the start of the value is shown, so a token is not put on screen whole. */
const SIGN_IN_HEADER = /auth|cookie|token|secret|key|password/i;
const SIGN_IN_SHOWN = 12;

/** A header as the question shows it: its name and value, so the user sees what is sent. */
const shownHeader = ([name, value]: [string, string]) => {
  const shown = SIGN_IN_HEADER.test(name) ? SIGN_IN_SHOWN : HEADER_SHOWN;
  return value.length > shown
    ? `${name}: ${value.slice(0, shown)}… (${value.length} characters)`
    : `${name}: ${value}`;
};

/**
 * The y/N before a download: everything that leaves the machine (the whole URL with its query, each header
 * with its value) and where the file goes.
 */
function question(who: string, url: URL, headers: Record<string, string>, rel: string, replaces: boolean) {
  const sent = Object.entries(headers).map(shownHeader);
  const withHeaders = sent.length ? ` with the headers ${sent.join('; ')}` : '';
  const old = replaces ? ' It replaces the file there; the old one goes to the recycle bin.' : '';
  return `${who} asks to download ${url.href.split('#')[0]}${withHeaders} to ${rel}.${old} Allow?`;
}

/** What a failed download tells the model; a redirect to another site says how to ask for that one. */
const failure = (e: unknown): string =>
  e instanceof RedirectedElsewhere
    ? `${e.message} It was not followed. To download from there, call ${DOWNLOAD_TOOL} again with that URL; the user is asked again.`
    : e instanceof Error
      ? e.message
      : String(e);

export interface DownloadOptions {
  fetcher?: Fetcher;
  trash?: (files: string[]) => Promise<void>;
}

/** Answer one call: check it, ask the user, download, and say what happened. */
async function download(
  ctx: PluginContext,
  raw: Record<string, unknown>,
  host: PluginHost,
  opts: DownloadOptions,
): Promise<ToolAnswer> {
  const who = host.harnessName;
  const parsed = Args.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `${i.path.join('.') || 'arguments'}: ${i.message}`)
      .join('; ');
    return refused(`Not downloaded: ${issues}.`, `${who} asked for a download with bad arguments.`);
  }
  const { url: rawUrl, path: rel, headers = {} } = parsed.data;
  let url: URL;
  let target: string;
  try {
    url = checkUrl(rawUrl);
    target = safeTarget(ctx.projectRoot, rel);
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    return refused(`Not downloaded: ${why}`, `${who} asked to download to ${rel}: refused (${why}).`);
  }
  const there = statSync(target, { throwIfNoEntry: false });
  if (there?.isDirectory()) {
    return refused(
      `Not downloaded: ${rel} is a folder. Give the path of a file, such as ${rel.replace(/[\\/]+$/, '')}/<name>.`,
      `${who} asked to download to ${rel}: refused (it is a folder).`,
    );
  }
  host.busy(null);
  const yes = await host.confirm(question(who, url, headers, rel, Boolean(there)));
  if (!yes) {
    return refused(
      'The user declined the download. Continue without it, or ask the user.',
      `${who} asked to download to ${rel}. Not downloaded.`,
    );
  }
  host.busy(`Downloading to ${rel}…`);
  try {
    const got = await fetchFile(url, target, headers, {
      ...(opts.fetcher ? { fetcher: opts.fetcher } : {}),
      replacing: async (file) => (opts.trash ?? moveToTrash)([file]),
    });
    const type = got.contentType ? `, ${got.contentType}` : '';
    return {
      lines: [`Saved ${rel} (${size(got.bytes)}${type}).`],
      summary: `${who} downloaded ${url.host} to ${rel} (${size(got.bytes)}).`,
    };
  } catch (e) {
    const why = failure(e);
    return refused(`Not downloaded: ${why}`, `${who} asked to download to ${rel}: ${why}`);
  } finally {
    host.busy(null);
  }
}

export function startDownloadSession(ctx: PluginContext, opts: DownloadOptions = {}): PluginSession {
  const told = new Set<string>();
  return {
    toolNames: async () => [DOWNLOAD_TOOL],
    promptLine: async (chatId) =>
      (chatId && told.has(chatId)) || toolsOff(await ctx.readConfig()).includes(DOWNLOAD_TOOL) ? '' : LINE,
    promptSent: (chatId) => {
      if (chatId) told.add(chatId);
    },
    call: (name, args, host) =>
      name === DOWNLOAD_TOOL
        ? download(ctx, args, host, opts)
        : Promise.resolve(refused(`${name} is not available.`, `${name}: not available.`)),
    status: () => undefined,
    close: async () => {},
  };
}

/** Downloads as a plugin, for a host to be handed (`@co-reiner/reiner` bundles it). */
export const downloadPlugin: ReinerPlugin = {
  id: 'download',
  start: (ctx) => startDownloadSession(ctx),
};
