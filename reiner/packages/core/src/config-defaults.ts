/**
 * @file Writing a plugin's default settings into a config file: each setting the block does not have yet
 * goes in with a comment line above it, and what the user set (and their comments) stays as it is.
 * @see {@link ../../../docs/architecture/project-config.md#plugin-defaults | Project configuration: plugin defaults}
 */
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { applyEdits, findNodeAtLocation, modify, parse, parseTree } from 'jsonc-parser';

/** One setting to write when it is missing: its key, its value, and a comment (lines split on `\n`). */
export interface ConfigDefault {
  key: string;
  value: unknown;
  comment: string;
}

const FORMAT = { formattingOptions: { insertSpaces: true, tabSize: 2 } };
const isObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);

/** Put `// comment` above the property at `at`, a line each, with the property's indent. */
function commentAbove(text: string, at: string[], comment: string): string {
  const node = findNodeAtLocation(parseTree(text) ?? { type: 'null', offset: 0, length: 0 }, at)?.parent;
  if (!node) return text;
  const lineStart = text.lastIndexOf('\n', node.offset - 1) + 1;
  const indent = text.slice(lineStart, node.offset);
  if (indent.trim()) return text; // not on a line of its own: leave it without a comment
  const lines = comment.split('\n').map((l) => `${indent}//${l ? ` ${l}` : ''}\n`);
  return `${text.slice(0, lineStart)}${lines.join('')}${text.slice(lineStart)}`;
}

/**
 * Add each default the block at `block` (e.g. `['voice']`) lacks; an object default the block has already
 * gets only its missing keys. Creates the file and the block when needed. Returns the keys added.
 */
export async function addConfigDefaults(
  file: string,
  block: string[],
  defaults: ConfigDefault[],
): Promise<string[]> {
  let text = existsSync(file) ? await readFile(file, 'utf8') : '{\n}\n';
  const raw = (parse(text, [], { allowTrailingComma: true }) ?? {}) as Record<string, unknown>;
  let have: unknown = raw;
  for (const key of block) have = isObject(have) ? have[key] : undefined;
  const current = isObject(have) ? have : {};
  const added: string[] = [];
  for (const d of defaults) {
    const there = current[d.key];
    if (there === undefined) {
      const at = [...block, d.key];
      text = applyEdits(text, modify(text, at, d.value, FORMAT));
      text = commentAbove(text, at, d.comment);
      added.push(d.key);
    } else if (isObject(there) && isObject(d.value)) {
      for (const [k, v] of Object.entries(d.value)) {
        if (there[k] !== undefined) continue;
        text = applyEdits(text, modify(text, [...block, d.key, k], v, FORMAT));
        added.push(`${d.key}.${k}`);
      }
    }
  }
  if (added.length) {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, text, 'utf8');
  }
  return added;
}
