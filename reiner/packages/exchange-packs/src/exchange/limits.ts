/**
 * @file How big a whole-project pack may be (`share_project`): at most `packMaxFiles` files (4,000) and
 * `packMaxMB` megabytes of files before compression (100), from the harness's settings. Checked before the
 * user is asked and before anything is packed; over a limit, the model is pointed at the listing tools.
 * @see {@link ../../docs/packs.md#pack-tools | File exchange: pack tools}
 */
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { shareableFiles } from '@co-reiner/core';
import { excludeOf, type TransferContext, toolsOff } from './store.ts';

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

/**
 * What to tell the model instead of a pack: find what it needs with these tools, the ones that are on, then
 * ask for those files with `share_files`.
 */
export async function instead(
  ctx: TransferContext,
  tools: readonly string[] = ['list_folders', 'list_files'],
): Promise<string> {
  const off = await toolsOff(ctx);
  const on = tools.filter((t) => !off.includes(t));
  const named = on.length > 1 ? `${on.slice(0, -1).join(', ')} and ${on.at(-1)}` : (on[0] ?? '');
  const find = on.length ? `Find what you need with ${named}, then ask` : 'Ask';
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

/** Why the whole project is too big to pack, for the model and for the user, or undefined when it fits. */
export async function tooBig(ctx: TransferContext): Promise<{ model: string; user: string } | undefined> {
  return overLimits(
    ctx,
    await shareableFiles(ctx.host.root, { exclude: await excludeOf(ctx) }),
    'the project',
  );
}

/**
 * Why these files are too many or too big for one pack, or undefined when they fit; `what` names them
 * ("the project", "the folder src/ui"). Quickest first: the count comes with the list (needed anyway), so
 * over it no size is read; sizes are read in parallel batches, stopping once over.
 */
export async function overLimits(
  ctx: TransferContext,
  files: string[],
  what: string,
): Promise<{ model: string; user: string } | undefined> {
  const limits = await packLimits(ctx);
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
    model: `not packed: ${what} has ${over.what}. ${await instead(ctx)}`,
    user: `${what[0]?.toUpperCase()}${what.slice(1)} has ${over.what}; not packed. Raise "${over.setting}" in the harness's settings in .reiner/config.jsonc to allow it.`,
  };
}
