/**
 * @file Voice mode's session: starts, pauses and stops the engine, and answers the plugin contract (the speak
 * tool, the badge, Esc, idle). What the engine's events do and when the conversation goes are in `live.ts`.
 * @see {@link ../docs/voice.md | Voice mode}
 * @see {@link ../../../docs/architecture/plugins.md#live-plugins | Plugins: live plugins}
 */
import { type PluginContext, type PluginLiveHost, type PluginSession, toolsOff } from '@co-reiner/core';
import { engineEnv, readVoiceSettings, type VoiceSettings } from './config.ts';
import { createConversation } from './conversation.ts';
import { type EngineStarter, startEngineProcess } from './engine.ts';
import { enginePython } from './install.ts';
import { captionLines, engineConfig, flush, type Live, onEngineEvent, speak } from './live.ts';
import { createVoiceLog, type VoiceLog } from './log.ts';
import { SPEAK_TOOL, speakToolLine } from './prompts.ts';
import { badge, type VoiceState } from './state.ts';
import { createTranscript, type Transcript } from './transcript.ts';

export { engineConfig } from './live.ts';

export interface VoiceSession extends PluginSession {
  ctx: PluginContext;
  state(): VoiceState;
  settings(): VoiceSettings;
  /** The TUI's host, once it is open; undefined in a one-shot run. */
  liveHost(): PluginLiveHost | undefined;
  /** Start the engine (the user has agreed already). Resolves once it is started, before its models load. */
  start(): Promise<void>;
  stop(): Promise<void>;
  /** Read the `voice` block again (after a command changed it). */
  reload(): Promise<void>;
  /** Ask the running engine to list the audio devices; false when it is not running. */
  devices(): boolean;
  /** Stop or start hearing the room; the models stay loaded. False when voice mode is not on. */
  pause(paused: boolean): boolean;
  paused(): boolean;
  log: VoiceLog;
  /** `/voice transcript on|off`, for this voice session only. */
  transcript: Transcript;
}

export interface VoiceSessionOptions {
  engine?: EngineStarter;
  /** The clock, for tests. */
  now?: () => number;
  /** How often to check whether the conversation is due, in ms. */
  tickMs?: number;
  log?: VoiceLog;
  transcript?: Transcript;
}

/** Start the engine for the session's settings, with its events, output and exit wired to the session. */
function startEngine(
  v: Live,
  opts: VoiceSessionOptions,
  now: () => number,
  ended: (code: number | null) => void,
  stop: () => void,
): void {
  const python = enginePython(v.settings.python);
  if (!python) throw new Error('The voice engine is not installed yet: run /voice install first.');
  Object.assign(v, { progress: undefined, level: undefined, paused: false, state: 'loading' });
  v.host?.refresh();
  v.log.write('start', `voice mode starting (${python})`);
  v.engine = (opts.engine ?? startEngineProcess)({
    python,
    env: engineEnv(v.settings),
    onEvent: (event) => onEngineEvent(v, event, now, stop),
    onExit: ended,
    onStderr: (line) => v.log.write('engine', line),
  });
  v.engine.send({ type: 'start', config: engineConfig(v.settings) });
  v.timer = setInterval(() => void flush(v, now), opts.tickMs ?? 200);
}

/** The engine ended without `/voice stop`: say so, with the end of its output, and stop. */
function engineEnded(v: Live, code: number | null, stop: () => void): void {
  if (v.state === 'off') return;
  const tail = v.engine?.stderr().trim().split('\n').slice(-5).join('\n') ?? '';
  v.log.write('error', `the engine stopped (${code ?? 'it did not start'})`);
  v.host?.print({
    kind: 'error',
    text: `The voice engine stopped (${code ?? 'it did not start'}).${tail ? `\n${tail}` : ''} Log: ${v.log.file()}`,
  });
  stop();
}

/**
 * The speak tool's part of the plugin contract: on offer while listening or speaking, named in the tools
 * line once per chat, and answered like any tool, so the model carries on.
 */
function speakTool(
  v: Live,
  turnedOff: () => Promise<boolean>,
): Pick<PluginSession, 'toolNames' | 'promptLine' | 'promptSent' | 'call'> {
  const on = () => v.state === 'listening' || v.state === 'speaking';
  return {
    toolNames: async () => (on() ? [SPEAK_TOOL] : []),
    promptLine: async (chatId) =>
      on() && !(chatId && v.told.has(chatId)) && !(await turnedOff()) ? speakToolLine() : '',
    promptSent: (chatId) => {
      if (chatId && on()) v.told.add(chatId);
    },
    call: async (name, args) => speak(v, name, args),
  };
}

export function startVoiceSession(ctx: PluginContext, opts: VoiceSessionOptions = {}): VoiceSession {
  const now = opts.now ?? Date.now;
  const v: Live = {
    settings: readVoiceSettings({}),
    state: 'off',
    spoken: 0,
    paused: false,
    captions: [],
    told: new Set(),
    conversation: createConversation(() => v.settings),
    log: opts.log ?? createVoiceLog(ctx.reinerDir),
    transcript: opts.transcript ?? createTranscript(ctx.reinerDir),
  };
  const ended = (code: number | null) => engineEnded(v, code, () => void session.stop());
  const session: VoiceSession = {
    ctx,
    log: v.log,
    transcript: v.transcript,
    state: () => v.state,
    settings: () => v.settings,
    liveHost: () => v.host,
    async reload() {
      v.settings = readVoiceSettings(await ctx.readConfig());
    },
    async start() {
      if (v.state !== 'off') return;
      await session.reload();
      v.told.clear();
      startEngine(v, opts, now, ended, () => void session.stop());
    },
    async stop() {
      if (v.timer) clearInterval(v.timer);
      const running = v.engine;
      if (running) v.log.write('stop', 'voice mode stopped');
      Object.assign(v, {
        timer: undefined,
        intro: undefined,
        engine: undefined,
        paused: false,
        state: 'off',
      });
      v.conversation.clear();
      v.transcript.end();
      v.host?.refresh();
      await running?.close();
    },
    paused: () => v.paused,
    pause: (paused) => {
      if (!v.engine || v.state === 'off') return false;
      v.engine.send({ type: paused ? 'pause' : 'resume' });
      v.paused = paused;
      v.log.write(paused ? 'pause' : 'resume', paused ? 'not hearing the room' : 'listening again');
      v.host?.refresh();
      return true;
    },
    devices: () => {
      v.engine?.send({ type: 'devices' });
      return !!v.engine;
    },
    live: (host) => {
      v.host = host;
    },
    idle: () => void flush(v, now),
    escape: () => {
      if (v.state !== 'speaking' || !v.engine) return false;
      v.engine.send({ type: 'stop' });
      return true;
    },
    ...speakTool(v, async () => toolsOff(await ctx.readConfig()).includes(SPEAK_TOOL)),
    overlay: () => captionLines(v, now()),
    status: () =>
      badge({
        state: v.state,
        name: v.settings.name,
        progress: v.progress,
        paused: v.paused,
        level: v.level,
        now: now(),
      }),
    close: () => session.stop(),
  };
  return session;
}
