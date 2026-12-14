/**
 * @file The answers a reply's calls get before any tool runs: blocks that did not parse, and calls the host
 * answered itself (a tool turned off with /tools). Every exchange starts its answer message with them.
 * @see {@link ../../../../docs/architecture/tool-protocol.md#turning-tools-off | Tool protocol: turning tools off}
 */
import { INVALID_CALL_ID, type ParsedTools, toolResult } from './protocol.ts';

/**
 * The answers a reply's calls get before any tool runs: blocks that did not parse (under `invalid_call`,
 * since they have no id of their own) and calls the host answered itself (under their own ids), with the
 * lines for the user. Every exchange starts its answer message with these.
 */
export function earlyAnswers(parsed: ParsedTools): { lines: string[]; summary: string[] } {
  const lines: string[] = [];
  const summary: string[] = [];
  for (const error of parsed.errors) {
    lines.push(toolResult(INVALID_CALL_ID, error));
    summary.push(`Tool call not understood: ${error}`);
  }
  for (const a of parsed.answered ?? []) {
    lines.push(toolResult(a.callId, a.output));
    summary.push(`${a.tool}: ${a.output}`);
  }
  return { lines, summary };
}
