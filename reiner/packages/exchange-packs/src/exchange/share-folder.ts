/**
 * @file The `share_folder` tool: one folder's files in a pack, after a yes. The files are the ones the share
 * rules allow under it (git's list, so ignored and secret files are left out), within the same limits as
 * `share_project`. Where packs are not uploaded (files go quoted), the user is asked to upload this one once;
 * a no tells the model to find what it needs with the other tools.
 * @see {@link ../../docs/packs.md#pack-tools | File exchange: pack tools}
 */
import path from 'node:path';
import { folderOf, shareableFiles } from '@co-reiner/core';
import { instead, overLimits } from './limits.ts';
import { packPart } from './primary.ts';
import { excludeOf, sendsText } from './store.ts';
import { answer, type Call, plural, refusedLine, type ToolRun } from './tool-run.ts';

/** The tools to point at when the folder does not go: the listing and search ones. */
const FIND = ['list_folders', 'list_files', 'glob', 'grep'];

/** The folder's shareable files, or why there are none. */
async function folderFiles(run: ToolRun, raw: string): Promise<{ folder: string; files: string[] } | string> {
  let folder: string;
  try {
    folder = folderOf(raw);
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
  const prefix = folder ? `${folder}/` : '';
  const files = (await shareableFiles(run.ctx.host.root, { exclude: await excludeOf(run.ctx) })).filter((f) =>
    f.startsWith(prefix),
  );
  if (files.length === 0)
    return `no folder ${folder || '.'} with files that may be shared (git ignores some files, and secrets are never sent).`;
  return { folder, files };
}

/** The user's yes; where packs are not uploaded, the question says so and asks for this one upload. */
async function agreed(run: ToolRun, label: string, count: number, why: string): Promise<boolean> {
  if (!run.opts.confirm) return false;
  const text = sendsText(run.ctx, run.s);
  const what = `${run.who} asks for the folder ${label} (${plural(count, 'file')})${why}.`;
  return run.opts.confirm(
    text
      ? `${what} Packs are not uploaded in this project (files go quoted in messages). Upload this folder once as a pack?`
      : `${what} Pack and upload it?`,
  );
}

/**
 * Pack one folder and attach it. A full pack already attached in this reply holds it; a part pack already
 * attached gets the folder's files added, since one message carries one pack.
 */
export async function shareFolder(run: ToolRun, call: Call<'share_folder'>): Promise<void> {
  const why = call.reason ? ` (${call.reason})` : '';
  const found = await folderFiles(run, call.path);
  if (typeof found === 'string') {
    answer(run, [`not shared: ${found}`]);
    run.summary.push(`${run.who} asked for the folder ${call.path}${why}: ${found}`);
    return;
  }
  const label = found.folder || 'the project root';
  if (run.pack?.digest) {
    answer(run, [
      `already attached: ${path.basename(run.pack.file)} above is the whole project and holds ${label}.`,
    ]);
    return;
  }
  // One message carries one pack: the limits are for everything it will hold, the files already attached in
  // this reply included. A refused addition leaves the earlier pack as it is.
  const earlier = run.pack?.files ?? [];
  const combined = [...new Set([...earlier, ...found.files])];
  const what = earlier.length ? `the folder ${label} with the files already attached` : `the folder ${label}`;
  const big = await overLimits(run.ctx, combined, what);
  if (big) {
    answer(run, [big.model]);
    run.summary.push(`${run.who} asked for the folder ${label}${why}. ${big.user}`);
    return;
  }
  if (!(await agreed(run, label, found.files.length, why))) {
    answer(run, [
      `the user declined to upload the folder ${label}; nothing attached. ${await instead(run.ctx, FIND)}`,
    ]);
    run.summary.push(`${run.who} asked for the folder ${label}${why}. Not sent.`);
    return;
  }
  run.opts.onStatus?.(`Packing ${label}…`);
  run.pack = await packPart(run.ctx, combined);
  const sent = run.pack.files.filter((f) => found.files.includes(f));
  answer(run, [
    `attached ${path.basename(run.pack.file)}, a pack with the folder ${label} (${plural(sent.length, 'file')}), paths relative to the project root. It is a ZIP archive whose name ends in .docx so it can be uploaded: unpack it as a ZIP.`,
    ...refusedLine(run.pack.refused),
  ]);
  run.summary.push(`${run.who} asked for the folder ${label}${why}. Sending ${sent.length} files.`);
}
