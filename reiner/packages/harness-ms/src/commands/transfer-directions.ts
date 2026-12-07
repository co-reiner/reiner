/**
 * @file `/transfer out upload|text` and `/transfer in <mode>`: how files go to the model and how changes come
 * back, each set on its own, over what the mode (`/transfer <mode>`, both at once) implies.
 * @see {@link ../../../exchange-packs/docs/packs.md#each-direction-on-its-own | File exchange: each direction on its own}
 */
import type { CommandHost } from '@co-reiner/core';
import { status } from './shared.ts';
import type { ChatHarness } from './types.ts';

export const OUTBOUND = [
  { value: 'upload', label: 'project files in uploaded packs' },
  { value: 'text', label: 'project files quoted in the messages, nothing uploaded' },
] as const;

/** The modes that say only how changes come back (`messages` sets both directions, so it is not one). */
export const inbound = (self: ChatHarness) => self.transfer.modes.filter((m) => m.outbound !== 'text');

/** The lines that say how each direction is set now. */
export async function directionLines(self: ChatHarness): Promise<string[]> {
  const d = await self.exchange.directions();
  const out = OUTBOUND.find((o) => o.value === d.outbound)?.label ?? d.outbound;
  const back = inbound(self).find((m) => m.id === d.inbound)?.label ?? d.inbound;
  const own = d.split ? ' (set on their own: /transfer <mode> sets both again)' : '';
  return [`Out: ${out} · Back: ${back}${own}`];
}

export const directionChoices = (self: ChatHarness) => [
  ...OUTBOUND.map((o) => ({ value: `out ${o.value}`, detail: o.label })),
  ...inbound(self).map((m) => ({ value: `in ${m.id}`, detail: `changes come back as: ${m.label}` })),
];

/** `/transfer out …`: how files go to the model. */
export async function setOut(
  host: CommandHost,
  self: ChatHarness,
  value: string | undefined,
): Promise<boolean> {
  const out = OUTBOUND.find((o) => o.value === value);
  if (!out) {
    host.print({ kind: 'error', text: 'Use /transfer out upload or /transfer out text.' });
    return false;
  }
  await self.exchange.setOutbound(out.value);
  host.print({ kind: 'success', text: `Files now go out as: ${out.label}.` });
  return true;
}

/** `/transfer in …`: how changes come back, after the harness gets ready for it (OneDrive's folder). */
export async function setIn(
  host: CommandHost,
  self: ChatHarness,
  value: string | undefined,
): Promise<boolean> {
  const mode = inbound(self).find((m) => m.id === value);
  if (!mode) {
    const ids = inbound(self)
      .map((m) => m.id)
      .join(', ');
    host.print({ kind: 'error', text: `Use /transfer in with one of: ${ids}.` });
    return false;
  }
  const ready = (await self.prepareTransfer?.(mode.id, { onStatus: status(host) })) ?? {
    ready: true,
    notes: [],
  };
  for (const n of ready.notes) host.print({ kind: 'info', text: n });
  await self.exchange.setInbound(mode.id);
  if (ready.existing) await self.exchange.skipUsedSequences(ready.existing);
  host.print({
    kind: ready.ready ? 'success' : 'error',
    text: `Changes now come back as: ${mode.label}.${ready.ready ? '' : ' It is set, but not ready yet.'}`,
  });
  return true;
}
