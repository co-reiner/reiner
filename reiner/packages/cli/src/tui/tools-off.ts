/**
 * @file Tools the user turned off (`/tools`, `tools.off` in the config): a reply's calls to them are not run,
 * and each is answered under its own id with a line that says so.
 * @see {@link ../../../../docs/architecture/tool-protocol.md#turning-tools-off | Tool protocol: turning tools off}
 */
import type { ParsedTools } from '@co-reiner/core';

/** What a call to a turned-off tool is answered with. */
const OFF = (tool: string) =>
  `${tool} is turned off by the user (/tools). Do without it, or ask the user to turn it on.`;

/**
 * The calls with those to turned-off tools taken out, each answered under its own id instead (`answered`),
 * so the model hears about every call it made and nothing is run.
 */
export function withoutOff(tools: ParsedTools, off: readonly string[]): ParsedTools {
  if (off.length === 0) return tools;
  const isOff = (name: string) => off.includes(name);
  const external = tools.external ?? [];
  const refused = [
    ...tools.calls.filter((c) => isOff(c.tool)).map((c) => ({ callId: c.callId, tool: c.tool })),
    ...external.filter((c) => isOff(c.tool)).map((c) => ({ callId: c.callId, tool: c.tool })),
  ];
  if (refused.length === 0) return tools;
  return {
    calls: tools.calls.filter((c) => !isOff(c.tool)),
    external: external.filter((c) => !isOff(c.tool)),
    errors: tools.errors,
    answered: [...(tools.answered ?? []), ...refused.map((r) => ({ ...r, output: OFF(r.tool) }))],
  };
}
