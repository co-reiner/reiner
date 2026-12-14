/**
 * @file Plugins that act on their own while the TUI is open (voice): their host, which starts chat turns
 * as if typed and says when the TUI is busy, and the `idle` and Esc hooks.
 * @see {@link ../../../../docs/architecture/plugins.md#live-plugins | Plugins: live plugins}
 */
import type { PluginLiveHost } from '@co-reiner/core';
import { useEffect, useReducer, useRef } from 'react';
import type { Session } from '../session.ts';
import type { ChatStart } from './chat-loop.ts';
import type { Question } from './command-api.ts';
import type { CommandApi } from './commands.ts';

export interface LiveDeps {
  session: Session;
  api: CommandApi;
  chat(start: ChatStart): Promise<void>;
  /** True while a chat turn runs, whoever started it. */
  running: { current: boolean };
  /** True while a slash command runs, even with no spinner showing. */
  commanding: { current: boolean };
  /** Goes up each time a turn ends. */
  turns: number;
  busy: string | null;
  question: Question | null;
  /** The harness picker is open: nothing may start a turn. */
  choosing: boolean;
}

/**
 * Hand each plugin its live host once, and call `idle` whenever a turn, a command or a question ends, so a
 * plugin never starts a turn while one runs. Returns `escape` for the Esc key.
 */
export function useLivePlugins(d: LiveDeps): { escape(): boolean } {
  const state = useRef(d);
  state.current = d;
  const [tick, redraw] = useReducer((n: number) => n + 1, 0);
  const busyNow = () =>
    state.current.running.current ||
    state.current.commanding.current ||
    !!state.current.busy ||
    !!state.current.question ||
    state.current.choosing;

  // biome-ignore lint/correctness/useExhaustiveDependencies: hand the hosts over once, when the TUI opens
  useEffect(() => {
    const { api } = state.current;
    const host: PluginLiveHost = {
      get harnessName() {
        return state.current.session.harness?.displayName ?? 'The model';
      },
      print: (entry) => api.print(entry),
      busy: (label) => api.busy(label),
      confirm: (q) => api.confirm(q),
      choose: (q, options, ticked) => api.choose(q, options, ticked),
      busyNow,
      refresh: redraw,
      send: async (text, shown) => {
        if (busyNow()) return false;
        api.print({ kind: 'user', text: shown ?? text });
        await state.current.chat(text);
        return true;
      },
    };
    for (const p of d.session.plugins) p.session.live?.(host);
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: run when the TUI becomes free, not on every render
  useEffect(() => {
    if (busyNow()) return;
    for (const p of state.current.session.plugins) p.session.idle?.();
  }, [d.busy, d.question, d.choosing, d.turns, tick]);

  /** Esc with nothing under way: the first plugin that uses it takes it. */
  const escapeKey = (): boolean => state.current.session.plugins.some((p) => p.session.escape?.() === true);
  return { escape: escapeKey };
}
