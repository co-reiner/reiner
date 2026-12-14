/**
 * @file `list_folders`: the project's folders under a start folder, down to a depth, each with how many files
 * it holds. Built from the files the share rules allow, so a folder git ignores is never named.
 * @see {@link ../../../../docs/architecture/tool-protocol.md#tool-set | Tool protocol: tool set}
 */
import { LIST_LIMIT, shareableFiles } from '../transfer/share.ts';

/**
 * A folder as the model gives it: relative, with `/`, no `..`; empty for the project root. Throws for one
 * outside the project. `list_folders` and `share_folder` read their `path` with it.
 */
export function folderOf(raw: string | undefined): string {
  const clean = (raw ?? '')
    .replace(/\\/g, '/')
    // A leading "./" or a lone "." only: "../x" keeps its dots, to be refused below.
    .replace(/^\.(\/|$)/, '')
    .replace(/\/+$/, '');
  if (clean.startsWith('/') || /^[a-z]:/i.test(clean) || clean.split('/').includes('..')) {
    throw new Error(`Use a folder inside the project, relative to its root: ${raw}`);
  }
  return clean;
}

/** The folders under `path` (the root when empty), `depth` levels down, with their file counts. */
export async function listFolders(
  root: string,
  path?: string,
  depth = 1,
  /** The harness's "exclude" patterns: excluded files are not counted, and folders holding only them not named. */
  exclude: readonly string[] = [],
): Promise<string> {
  const start = folderOf(path);
  const prefix = start ? `${start}/` : '';
  const files = (await shareableFiles(root, { exclude: [...exclude] })).filter(
    (f) => !prefix || f.startsWith(prefix),
  );
  const where = start || 'the project root';
  if (start && files.length === 0) return `No folder ${start} with files in the project.`;
  const counts = new Map<string, number>();
  let direct = 0;
  for (const file of files) {
    const parts = file.slice(prefix.length).split('/');
    if (parts.length === 1) direct++;
    // Each folder on the file's way down, as deep as asked, counts it.
    for (let d = 1; d <= Math.min(depth, parts.length - 1); d++) {
      const folder = `${prefix}${parts.slice(0, d).join('/')}/`;
      counts.set(folder, (counts.get(folder) ?? 0) + 1);
    }
  }
  const folders = [...counts.keys()].sort();
  const here = direct ? ` ${where} itself holds ${direct} file${direct === 1 ? '' : 's'}.` : '';
  if (folders.length === 0) return `No folders under ${where}.${here}`;
  if (folders.length > LIST_LIMIT) {
    return `${folders.length} folders under ${where} at depth ${depth}, too many to list. Ask with a smaller depth, or start in one of its folders.`;
  }
  const lines = folders.map((f) => `${f} (${counts.get(f)} file${counts.get(f) === 1 ? '' : 's'})`);
  return [
    `${folders.length} folder${folders.length === 1 ? '' : 's'} under ${where}, depth ${depth}:${here}`,
    ...lines,
  ].join('\n');
}
