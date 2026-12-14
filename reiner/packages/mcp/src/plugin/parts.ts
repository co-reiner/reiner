/**
 * @file Long MCP results in numbered parts: the first part goes back at once, headed as partial with how many
 * parts there are, and the rest stay with Reiner for the model to fetch with `reiner__result_part`.
 * @see {@link ../../../../docs/architecture/tool-protocol.md#external-tools-mcp | Tool protocol: external tools (MCP)}
 */
import type { ToolAnswer } from '@co-reiner/core';
import { MAX_OUTPUT } from '../result.ts';

/** Reiner's own tool for fetching the next part of a long MCP result. */
export const PART_TOOL = 'reiner__result_part';

/** How many long results stay fetchable; older ones are dropped. */
const KEEP = 10;

/** Long results kept for this session, by id (`r1`, `r2`…). */
export interface KeptResults {
  next: number;
  byId: Map<string, { tool: string; parts: string[]; total: number }>;
}

export const keptResults = (): KeptResults => ({ next: 1, byId: new Map() });

/** True when cutting `text` before index `at` would part the two halves of one character (a surrogate pair). */
const splitsPair = (text: string, at: number) => {
  const before = text.charCodeAt(at - 1);
  const after = text.charCodeAt(at);
  return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff;
};

/**
 * Split text into parts of at most `size` characters, at a line break when one is in the second half (the
 * break stays with the part it ends), and never between the two halves of one character.
 */
export function splitParts(text: string, size = MAX_OUTPUT): string[] {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > size) {
    const cut = rest.lastIndexOf('\n', size - 1);
    let at = cut > size / 2 ? cut + 1 : size;
    // One character back keeps a pair whole; a size of 1 cannot hold one, so it goes over rather than loop.
    if (splitsPair(rest, at)) at += at > 1 ? -1 : 1;
    parts.push(rest.slice(0, at));
    rest = rest.slice(at);
  }
  parts.push(rest);
  return parts;
}

const call = (id: string, part: number) =>
  `{"name":"${PART_TOOL}","arguments":{"id":"${id}","part":${part}}}`;
const n = (x: number) => x.toLocaleString('en-AU');

/** One part as the model sees it: what it is, the text, and how to get the next one. */
function framed(id: string, kept: { tool: string; parts: string[]; total: number }, part: number): string {
  const count = kept.parts.length;
  const from = kept.parts.slice(0, part - 1).reduce((sum, p) => sum + p.length, 0);
  const text = kept.parts[part - 1] ?? '';
  const head =
    `Partial result of ${kept.tool}: part ${part} of ${count} (characters ${n(from + 1)}–${n(from + text.length)} of ${n(kept.total)}).` +
    (part < count
      ? ` Reiner keeps the rest. Read the remaining parts before you decide what to do next, and do not call another tool for the same data: get part ${part + 1} with ${call(id, part + 1)}${part + 1 < count ? `, then the next parts the same way, up to part ${count}` : ''}.`
      : ' This is the last part.');
  const foot =
    part < count
      ? `[End of part ${part} of ${count}. Next: ${call(id, part + 1)}]`
      : `[End of part ${count} of ${count}: the whole result has now been read.]`;
  return `${head}\n\n${text}\n\n${foot}`;
}

/** A tool's answer as it goes back: as it is when short; when long, its first part, the rest kept. */
export function firstPart(kept: KeptResults, tool: string, answer: ToolAnswer): ToolAnswer {
  const output = answer.lines.join('\n');
  if (output.length <= MAX_OUTPUT) return answer;
  const id = `r${kept.next++}`;
  const entry = { tool, parts: splitParts(output), total: output.length };
  kept.byId.set(id, entry);
  for (const old of [...kept.byId.keys()].slice(0, -KEEP)) kept.byId.delete(old);
  return {
    ...answer,
    lines: [framed(id, entry, 1)],
    summary: `${answer.summary} Sent part 1 of ${entry.parts.length}.`,
  };
}

/** Answer `reiner__result_part`: the part asked for, or what is wrong with the request. */
export function partAnswer(kept: KeptResults, args: Record<string, unknown>, who: string): ToolAnswer {
  const id = typeof args.id === 'string' ? args.id : '';
  const part = typeof args.part === 'number' ? args.part : Number(args.part);
  const entry = kept.byId.get(id);
  if (!entry) {
    return {
      lines: [`No kept result "${id}": only the last ${KEEP} long results are kept. Call the tool again.`],
      summary: `${who} asked for part of a result that is no longer kept.`,
    };
  }
  if (!Number.isInteger(part) || part < 1 || part > entry.parts.length) {
    return {
      lines: [`Result ${id} has parts 1 to ${entry.parts.length}.`],
      summary: `${who} asked for a part of ${entry.tool}'s result that does not exist.`,
    };
  }
  return {
    lines: [framed(id, entry, part)],
    summary: `${who} read part ${part} of ${entry.parts.length} of ${entry.tool}'s result.`,
  };
}
