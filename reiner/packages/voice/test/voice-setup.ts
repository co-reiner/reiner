/**
 * @file A stand-in engine and TUI for the voice session tests: a clock, what the session sent the engine,
 * events to emit, the messages it sent the model, and its log.
 * @see {@link ../docs/voice.md | Voice mode}
 */
import type { PluginContext, PluginLiveHost } from '@co-reiner/core';
import type { EngineCommand, EngineEvent, EngineStarter } from '../src/engine.ts';
import { startVoiceSession } from '../src/session.ts';

export function setup(voice: Record<string, unknown> = {}) {
  let clock = 0;
  const sent: EngineCommand[] = [];
  let emit: (e: EngineEvent) => void = () => {};
  const engine: EngineStarter = ({ onEvent }) => {
    emit = onEvent;
    return { send: (c) => void sent.push(c), close: async () => {}, stderr: () => '' };
  };
  const ctx = {
    projectRoot: '.',
    reinerDir: '.reiner',
    configFile: 'config.jsonc',
    version: '0',
    readConfig: async () => ({
      voice: { python: 'python-for-tests', followSeconds: 30, name: 'Reiner', aliases: ['Rainer'], ...voice },
    }),
  } as PluginContext;
  const messages: { text: string; shown?: string | undefined }[] = [];
  const printed: string[] = [];
  const state = { busy: false };
  const host = {
    harnessName: 'Copilot',
    print: (e: { text?: string }) => void printed.push(e.text ?? ''),
    busy: () => {},
    confirm: async () => true,
    choose: async () => undefined,
    busyNow: () => state.busy,
    refresh: () => {},
    send: async (text: string, shown?: string) => {
      if (state.busy) return false;
      messages.push({ text, shown });
      return true;
    },
  } as unknown as PluginLiveHost;
  const logged: string[] = [];
  const log = {
    write: (kind: string, text: string) => void logged.push(`${kind} ${text}`),
    file: () => 'voice.log',
  };
  const session = startVoiceSession(ctx, { engine, now: () => clock, tickMs: 1_000_000, log });
  session.live?.(host);
  const say = (speaker: string, text: string) =>
    emit({ type: 'segment', speaker, text, start: clock / 1000, end: clock / 1000 + 1 });
  const tick = (ms: number) => {
    clock += ms;
    session.idle?.();
  };
  return {
    session,
    sent,
    emit: (e: EngineEvent) => emit(e),
    messages,
    printed,
    state,
    say,
    tick,
    logged,
    clock: () => clock,
  };
}

export const flushPromises = () => new Promise((r) => setTimeout(r, 0));
