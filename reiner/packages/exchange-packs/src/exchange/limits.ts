/**
 * @file How big a whole-project pack may be (`share_project`): at most `packMaxFiles` files (4,000) and
 * `packMaxMB` megabytes of files before compression (100), from the harness's settings. Checked before the
 * user is asked and before anything is packed; over a limit, the model is pointed at the listing tools.
 * @see {@link ../../docs/packs.md#pack-tools | File exchange: pack tools}
 */
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { shareableFiles } from '@co-reiner/core';
import { type TransferContext, toolsOff } from './store.ts';

export const DEFAULT_MAX_FILES = 4000;
export const DEFAULT_MAX_MB = 100;

const n = (x: number) => x.toLocaleString('en-AU');

/** A setting as a positive number, or the default. */
const positive = (value: unknown, fallback: number) =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;

/** The limits, read fresh from the harness's settings. */
export async function packLimits(ctx: TransferContext): Promise<{ files: number; mb: number }> {
  const settings = await ctx.host.settings();
  return {
    files: positive(settings.packMaxFiles, DEFAULT_MAX_FILES),
    mb: positive(settings.packMaxMB, DEFAULT_MAX_MB),
  };
}

/** What to tell the model instead of a pack: how to find and ask for the files it needs, with the tools that are on. */
async function instead(ctx: TransferContext): Promise<string> {
  const off = await toolsOff(ctx);
  const listing = ['list_folders', 'list_files'].filter((t) => !off.includes(t));
  const find = listing.length ? `Find what you need with ${listing.join(' and ')}, then ask` : 'Ask';
  return `${find} for those files with share_files.`;
}

/** How many files' sizes are read at once. */
const BATCH = 64;

/**
 * The files' total size, read a batch at a time in parallel, and stopping as soon as it passes `limit`: a
 * project over the limit is refused after reading only part of it.
 */
async function sizeUpTo(root: string, files: string[], limit: number): Promise<number> {
  let bytes = 0;
  for (let i = 0; i < files.length && bytes <= limit; i += BATCH) {
    const sizes = await Promise.all(
      files.slice(i, i + BATCH).map((f) =>
        stat(path.join(root, ...f.split('/'))).then(
          (info) => info.size,
          () => 0,
        ),
      ),
    );
    for (const size of sizes) bytes += size;
  }
  return bytes;
}

/**
 * Why the whole project is too big to pack, for the model and for the user, or undefined when it fits.
 * Quickest first: the file count comes with the list git gives (needed anyway), so a project over the count
 * is refused without reading any file's size; sizes are read in parallel batches, stopping once over.
 */
export async function tooBig(ctx: TransferContext): Promise<{ model: string; user: string } | undefined> {
  const limits = await packLimits(ctx);
  const files = await shareableFiles(ctx.host.root);
  let over: { what: string; setting: string } | undefined;
  if (files.length > limits.files) {
    over = {
      what: `${n(files.length)} files, more than the ${n(limits.files)} a pack may hold`,
      setting: 'packMaxFiles',
    };
  } else {
    const mb = (await sizeUpTo(ctx.host.root, files, limits.mb * 1024 * 1024)) / 1024 / 1024;
    if (mb > limits.mb)
      over = {
        what: `more than ${n(limits.mb)} MB of files, the most a pack may hold`,
        setting: 'packMaxMB',
      };
  }
  if (!over) return undefined;
  return {
    model: `not packed: the project has ${over.what}. ${await instead(ctx)}`,
    user: `The project has ${over.what}; not packed. Raise "${over.setting}" in the harness's settings in .reiner/config.jsonc to allow it.`,
  };
}
