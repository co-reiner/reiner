/**
 * @file Tools the user turned off (`/tools`, `tools.off` in the config): a reply's calls to them are not run,
 * and go back to the model as errors that say so.
 * @see {@link ../../../../docs/architecture/tool-protocol.md#turning-tools-off | Tool protocol: turning tools off}
 */
import type { ParsedTools } from '@co-reiner/core';

/** The calls with those to turned-off tools taken out, each one answered with an error instead. */
export function withoutOff(tools: ParsedTools, off: readonly string[]): ParsedTools {
  if (off.length === 0) return tools;
  const isOff = (name: string) => off.includes(name);
  const external = tools.external ?? [];
  const refused = [
    ...tools.calls.filter((c) => isOff(c.tool)).map((c) => c.tool),
    ...external.filter((c) => isOff(c.tool)).map((c) => c.tool),
  ];
  if (refused.length === 0) return tools;
  return {
    calls: tools.calls.filter((c) => !isOff(c.tool)),
    external: external.filter((c) => !isOff(c.tool)),
    errors: [
      ...tools.errors,
      ...refused.map(
        (name) => `${name} is turned off by the user (/tools). Do without it, or ask the user to turn it on.`,
      ),
    ],
  };
}
