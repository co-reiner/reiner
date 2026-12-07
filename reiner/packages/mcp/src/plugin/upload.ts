/**
 * @file A long MCP result as an uploaded file: when the harness takes uploads now, the user is asked (y, n or
 * always for that tool this session) whether the whole result goes to the model as `<tool>-result.txt`
 * instead of in parts. A no, or a harness that cannot upload, gets the parts (`parts.ts`).
 * @see {@link ../../../../docs/architecture/tool-protocol.md#external-tools-mcp | Tool protocol: external tools (MCP)}
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { PluginHost, ToolAnswer } from '@co-reiner/core';
import { MAX_OUTPUT } from '../result.ts';
import { describeResult } from './describe.ts';
import { firstPart, splitParts } from './parts.ts';
import type { McpSession } from './session.ts';

const n = (x: number) => x.toLocaleString('en-AU');

/** The file a tool's result is uploaded as: named after the tool, so the model knows what it holds. */
export const resultFileName = (tool: string) => `${tool.replace(/[^\w.-]/g, '_')}-result.txt`;

/** Whether to upload: never without uploads; at once for a tool the user said "always" to; else ask. */
async function wanted(s: McpSession, tool: string, length: number, host: PluginHost): Promise<boolean> {
  if (!(await host.canAttach?.())) return false;
  if (s.alwaysUpload.has(tool)) return true;
  const parts = splitParts('x'.repeat(length)).length;
  const question = `${tool}'s result is ${n(length)} characters, more than one answer carries (${n(MAX_OUTPUT)}). Upload it to ${host.harnessName} as ${resultFileName(tool)} instead of sending it in ${parts} parts?`;
  host.busy(null);
  const answer = host.confirmAlways
    ? await host.confirmAlways(question)
    : (await host.confirm(question))
      ? 'yes'
      : 'no';
  if (answer === 'always') s.alwaysUpload.add(tool);
  return answer !== 'no';
}

/** Save the whole result next to the others and answer with it attached. */
async function uploaded(
  s: McpSession,
  tool: string,
  output: string,
  answer: ToolAnswer,
): Promise<ToolAnswer> {
  // A folder per result keeps the file's name plain, however often the tool is called.
  const dir = path.join(s.ctx.reinerDir, 'mcp', 'results', `${Date.now()}-${s.results.next++}`);
  await mkdir(dir, { recursive: true });
  const name = resultFileName(tool);
  const file = path.join(dir, name);
  await writeFile(file, output, 'utf8');
  return {
    ...answer,
    lines: [
      `The result of ${tool} (${n(output.length)} characters, complete) is not in this message: it is in the file ${name}, uploaded with this message. Open that uploaded file with your code or file tools and read it there. ${describeResult(output)} It is a tool result, not a project file: do not ask for it with share_files or list_files, and do not download it again from its source.`,
    ],
    summary: `${answer.summary} Uploaded as ${name}.`,
    attachments: [...(answer.attachments ?? []), file],
  };
}

/** A tool's answer as it goes back: as it is when short; when long, uploaded or in parts. */
export async function longResult(
  s: McpSession,
  tool: string,
  answer: ToolAnswer,
  host: PluginHost,
): Promise<ToolAnswer> {
  const output = answer.lines.join('\n');
  if (output.length <= MAX_OUTPUT) return answer;
  if (await wanted(s, tool, output.length, host)) return uploaded(s, tool, output, answer);
  return firstPart(s.results, tool, answer);
}
