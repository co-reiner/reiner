/**
 * @file What the pieces of the pack exchange share: the host a harness gives it, its saved state, the pack
 * waiting for the next prompt, and the instruction sections for the current settings.
 * @see {@link ../../../../docs/architecture/file-exchange.md | File exchange}
 * @see {@link ../../../../docs/architecture/modules.md#file-exchange | Harness modules: file exchange}
 */
import { createHash } from 'node:crypto';
import path from 'node:path';
import { type ChatReply, type PreparedPrompt, readState, searchFilter, writeState } from '@co-reiner/core';
import {
  buildSections,
  type InstructionSection,
  renderSections,
  type TransferMode,
  type TransferSupport,
} from '../instructions.ts';
import { type PackResult, type ProjectSnapshot, packBaseName } from '../pack.ts';
import { DEFAULT_TEXT_LIMIT, type ProjectList } from '../text.ts';

/**
 * What the pack exchange needs from the harness that uses it. The harness builds this from its
 * `HarnessContext`; the exchange never sees the host (the CLI) or the harness module itself.
 */
export interface PackHost {
  /** The project root. */
  root: string;
  /** The project's `.reiner/` folder: packs are made in `outgoing/`, received files saved in `incoming/`. */
  reinerDir: string;
  /** The harness's state folder: the exchange keeps `transfer.json` there. */
  stateDir: string;
  /** The harness's name, for messages to the user. */
  displayName: string;
  /** The harness's settings, read fresh (`staleMinutes`, search `include` and `exclude`). */
  settings(): Promise<Record<string, unknown>>;
  /** The reply modes the harness offers and whether its packs may carry the search index. */
  support: TransferSupport;
  /** Tools turned off (`tools.off`): what the model is told never names one. */
  toolsOff?(): Promise<string[]>;
}

/**
 * The harness's "exclude" patterns, read fresh: excluded files are never packed, quoted or listed. A broken
 * setting excludes nothing here (glob and grep report it to the user).
 */
export async function excludeOf(ctx: TransferContext): Promise<string[]> {
  try {
    return searchFilter(await ctx.host.settings()).exclude ?? [];
  } catch {
    return [];
  }
}

/** The tools turned off, or none when the harness does not say. */
export const toolsOff = async (ctx: TransferContext): Promise<string[]> =>
  (await ctx.host.toolsOff?.()) ?? [];

/** How project files go to the model: in uploaded packs, or quoted in the messages. */
export type Outbound = 'upload' | 'text';

/** The exchange's settings and what each chat has, kept per project and harness in `transfer.json`. */
export interface TransferState {
  /**
   * The id of the current mode, which sets both directions (`messages`: files quoted, changes as a diff).
   * `outbound` and `inbound`, when set, override one direction each.
   */
  mode: string;
  /** How files go out, overriding what `mode` implies (`/transfer out`). */
  outbound?: Outbound;
  /** The reply mode changes come back in, overriding `mode`'s (`/transfer in`): one with no outbound of its own. */
  inbound?: string;
  /** Add the SQLite search index to packs. */
  index: boolean;
  /** Next patch number. */
  sequence: number;
  /** Per chat id: the instruction signature last sent there, so sections are not repeated every prompt. */
  briefed: Record<string, string>;
  /** The signature of the sections saved in the harness's custom instructions (/instructions sync). */
  synced?: string;
  /**
   * Per chat id: project files uploaded there. Only these can be asked for again with `share_files`
   * (`share_project` sends everything, after a y/N).
   */
  shared: Record<string, string[]>;
  /**
   * Per chat id: the full pack it has (`file`, the project's `digest` then, and each file's `files` snapshot,
   * to list changes since), and `seen`, the digest of what the chat has now (the full pack, or it plus the
   * latest part pack). Before each prompt the exchange sends what changed since.
   */
  primary: Record<
    string,
    { file: string; digest: string; made?: string; files?: ProjectSnapshot; seen?: string }
  >;
  /** Per chat id: when a prompt was last sent there (ISO time), to tell when its sandbox may be stale. */
  lastSent: Record<string, string>;
}

/** A prepared prompt as the exchange makes it: it also remembers the pack that goes, to record it after the send. */
export interface PackPrepared extends PreparedPrompt {
  pack?: PackResult;
  /** Files quoted in the prompt (the `messages` mode), recorded as seen by the chat after the send. */
  quoted?: string[];
  /** The project's file list from /pack (the `messages` mode), cleared once a send carried it. */
  projectList?: ProjectList;
  /** For a part pack: the digest of what the chat has once it is in (see `withPack`). */
  view?: string;
  /**
   * How this prompt tells the model about the exchange, recorded for the chat after the send: `sections`
   * when it carries the instruction sections itself, `synced` when it carries only the facts line because
   * the sections are saved in the harness's custom instructions. Absent for a prompt that goes as typed and
   * for a tool answer, which never carries the sections.
   */
  briefs?: 'sections' | 'synced';
}

/** What `briefed` holds for a chat that relies on the saved custom instructions, not on a prompt. */
export const BRIEFED_BY_SYNC = 'synced';

/** What the exchange's pieces share: its host, the pack waiting for the next prompt, and the last reply. */
export interface TransferContext {
  host: PackHost;
  /** A pack made with /pack, sent with the next prompt. */
  pending?: PackResult | undefined;
  /** The project's file list made with /pack in the `messages` mode, sent with the next prompt. */
  pendingText?: ProjectList | undefined;
  /** The last reply, for /apply. */
  lastReply?: ChatReply | undefined;
  /** While a tool run is under way: true once the user stopped the turn (Esc), for packing to check. */
  stopped?: (() => boolean) | undefined;
}

/** The stop check for a pack made now, when a tool run has one. */
export const stopCheck = (ctx: TransferContext): { stopped?: () => boolean } =>
  ctx.stopped ? { stopped: ctx.stopped } : {};

export const pad3 = (n: number) => String(n).padStart(3, '0');

export const support = (ctx: TransferContext): TransferSupport => ctx.host.support;
export const projectName = (ctx: TransferContext) => packBaseName(ctx.host.root);
export const incomingDir = (ctx: TransferContext) => path.join(ctx.host.reinerDir, 'incoming');
export const outgoingDir = (ctx: TransferContext) => path.join(ctx.host.reinerDir, 'outgoing');

/** True when files are quoted in messages instead of uploaded in packs. */
export const sendsText = (ctx: TransferContext, s: TransferState): boolean =>
  currentMode(ctx, s).outbound === 'text';

/** The modes that say only how changes come back (not a both-ways one such as `messages`). */
export const inboundModes = (ctx: TransferContext): TransferMode[] =>
  support(ctx).modes.filter((m) => m.outbound !== 'text');

/** A state that sets a direction of its own, apart from its mode. */
const split = (s: TransferState) => s.outbound !== undefined || s.inbound !== undefined;

/** Each direction as it is in effect: an override where one is set, else what the mode implies. */
export function directions(
  ctx: TransferContext,
  s: TransferState,
): { outbound: Outbound; inbound: TransferMode } {
  const base = baseMode(ctx, s);
  const replies = inboundModes(ctx);
  // A both-ways mode (`messages`) has its replies as a diff, like `diff`.
  const implied = replies.some((m) => m.id === base.id) ? base.id : 'diff';
  const inbound = replies.find((m) => m.id === (s.inbound ?? implied)) ?? replies[0] ?? base;
  return { outbound: s.outbound ?? base.outbound ?? 'upload', inbound };
}

/** The most characters of quoted files one message carries. */
export const textLimit = (ctx: TransferContext): number => support(ctx).textLimit ?? DEFAULT_TEXT_LIMIT;

/** The mode a state names, or the harness's default when that mode is no longer offered. */
function baseMode(ctx: TransferContext, s: TransferState): TransferMode {
  const { modes, defaultMode } = support(ctx);
  const mode = modes.find((m) => m.id === s.mode) ?? modes.find((m) => m.id === defaultMode) ?? modes[0];
  if (!mode) throw new Error(`${ctx.host.displayName} offers no reply mode.`);
  return mode;
}

/**
 * The mode in effect: the one the state names, or, when a direction is set on its own, the reply mode
 * coming back with the files going out as set (its instructions and its way of fetching replies).
 */
export function currentMode(ctx: TransferContext, s: TransferState): TransferMode {
  if (!split(s)) return baseMode(ctx, s);
  const { outbound, inbound } = directions(ctx, s);
  return { ...inbound, outbound };
}

/**
 * State saved before full packs were tracked has no `primary`: its chats got whole-project packs then, so
 * they count as having the project, with a digest that never matches, so the next prompt refreshes it.
 */
function earlierPrimary(shared: Record<string, string[]> | undefined): TransferState['primary'] {
  return Object.fromEntries(
    Object.keys(shared ?? {}).map((id) => [id, { file: 'an earlier pack', digest: '' }]),
  );
}

export async function readTransferState(ctx: TransferContext): Promise<TransferState> {
  const t = support(ctx);
  const saved = await readState<Partial<TransferState>>(ctx.host.stateDir, 'transfer');
  const mode = saved?.mode && t.modes.some((m) => m.id === saved.mode) ? saved.mode : t.defaultMode;
  const inbound = t.modes.find((m) => m.id === saved?.inbound && m.outbound !== 'text')?.id;
  const outbound = saved?.outbound === 'upload' || saved?.outbound === 'text' ? saved.outbound : undefined;
  return {
    mode,
    ...(outbound ? { outbound } : {}),
    ...(inbound ? { inbound } : {}),
    index: (saved?.index ?? true) && t.index,
    sequence: saved?.sequence ?? 1,
    briefed: saved?.briefed ?? {},
    shared: saved?.shared ?? {},
    primary: saved?.primary ?? earlierPrimary(saved?.shared),
    lastSent: saved?.lastSent ?? {},
    ...(saved?.synced ? { synced: saved.synced } : {}),
  };
}

export async function saveTransferState(ctx: TransferContext, next: TransferState): Promise<void> {
  await writeState(ctx.host.stateDir, 'transfer', next);
}

/** The instruction sections for a state's mode and index setting. */
export function sectionsFor(ctx: TransferContext, s: TransferState): InstructionSection[] {
  return buildSections({ mode: currentMode(ctx, s), index: s.index });
}

/**
 * Mode, index setting and a hash of the section text: any change means the sections must go again. A
 * state with no direction of its own keeps the form it always had, so saved instructions stay current.
 */
export function signature(ctx: TransferContext, s: TransferState): string {
  const text = renderSections(sectionsFor(ctx, s));
  const { outbound, inbound } = directions(ctx, s);
  const mode = split(s) ? `${outbound}+${inbound.id}` : s.mode;
  return `${mode}|index=${s.index}|${createHash('sha256').update(text).digest('hex').slice(0, 12)}`;
}

/** What to tell the user about a pack that goes with a message. */
export function packNotes(p: PackResult): string[] {
  const size = `${p.files.length} files, ${(p.bytes / 1024).toFixed(0)} KB${p.indexed ? `, ${p.indexed} indexed` : ''}`;
  return [
    `Attaching ${path.basename(p.file)} (${size}).`,
    ...(p.refused.length
      ? [`Not shared: ${p.refused.map((r) => `${r.path} (${r.reason})`).join(', ')}`]
      : []),
  ];
}
