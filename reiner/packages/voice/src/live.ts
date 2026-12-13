/**
 * @file The running parts of a voice session, apart from its methods: sending the conversation when it is
 * due, what each engine event does to the session (with the log and the level meter), speaking, and the
 * engine's start config.
 * @see {@link ../docs/voice.md#when-the-conversation-goes-to-the-model | Voice mode: when the conversation goes to the model}
 * @see {@link ../docs/voice.md#the-log | Voice mode: the log}
 */
import type { PluginLiveHost } from '@co-reiner/core';
import type { VoiceSettings } from './config.ts';
import type { Conversation } from './conversation.ts';
import type { Engine, EngineEvent } from './engine.ts';
import { handleEvent } from './events.ts';
import type { VoiceLog } from './log.ts';
import { batchMessage, SPEAK_TOOL, SPOKEN_ANSWER, shownLine, startMessage } from './prompts.ts';
import type { Level, VoiceState } from './state.ts';
import type { Transcript } from './transcript.ts';

/** The session's changing parts, shared by its methods. */
export interface Live {
  settings: VoiceSettings;
  state: VoiceState;
  host?: PluginLiveHost | undefined;
  engine?: Engine | undefined;
  timer?: ReturnType<typeof setInterval> | undefined;
  /** The instructions, waiting to go once the engine is ready and the TUI is free. */
  intro?: string | undefined;
  spoken: number;
  conversation: Conversation;
  /** The engine's latest progress line while it loads. */
  progress?: string | undefined;
  /** Not hearing the room (`/voice pause`); the engine and its models stay loaded. */
  paused: boolean;
  /** The microphone's latest level, for the meter on the status line. */
  level?: Level | undefined;
  /** Captions shown above the prompt, with when each came. */
  captions: { line: string; at: number }[];
  log: VoiceLog;
  /** The chats told about the speak tool since voice mode started. */
  told: Set<string>;
  /** `/voice transcript`: the session's Markdown transcript, written while it is on. */
  transcript: Transcript;
}

/** Send what is due, unless the TUI is busy: `idle` tries again once it is free. Each message is logged. */
export async function flush(v: Live, now: () => number): Promise<void> {
  const host = v.host;
  if (!host || host.busyNow() || v.state === 'off' || v.state === 'loading') return;
  if (v.intro) {
    const text = v.intro;
    v.intro = undefined;
    v.log.write('sent', text);
    if (!(await host.send(text, `🎙 Voice mode instructions to ${host.harnessName}`))) {
      v.log.write('held', 'the TUI was busy; it goes when it is free');
      v.intro = text;
    }
    return;
  }
  if (!v.conversation.due(now())) return;
  const taken = v.conversation.take();
  const message = batchMessage(taken);
  // Logged as it goes: `send` resolves only once the model has answered.
  v.log.write('sent', message);
  if (!(await host.send(message, shownLine({ ...taken, harness: host.harnessName })))) {
    v.log.write('held', 'the TUI was busy; it goes when it is free');
    v.conversation.restore(taken);
  }
}

/** Show a caption when captions are on; it goes after its time, or sooner when newer ones push it out. */
function addCaption(v: Live, line: string, now: () => number): boolean {
  const c = v.settings.captions;
  if (!c.on) return false;
  v.captions = [...v.captions, { line, at: now() }].slice(-c.lines);
  v.host?.refresh();
  setTimeout(() => v.host?.refresh(), c.seconds * 1000 + 50);
  return true;
}

/** The captions still showing, oldest first. */
export function captionLines(v: Live, now: number): string[] {
  const c = v.settings.captions;
  if (!c.on) return [];
  return v.captions.filter((x) => now - x.at < c.seconds * 1000).map((x) => x.line);
}

/** Only a new meter step redraws the status line, so a steady room does not redraw it four times a second. */
function onLevel(v: Live, db: number, now: number): void {
  const before = v.level ? Math.round(v.level.db / 8) : undefined;
  v.level = { db, at: now };
  if (before !== Math.round(db / 8)) v.host?.refresh();
}

/** What an engine event does: logged, then handled, with the level meter kept apart from the transcript. */
export function onEngineEvent(v: Live, event: EngineEvent, now: () => number, stop: () => void): void {
  if (event.type === 'level') {
    onLevel(v, event.db, now());
    return;
  }
  if (event.type === 'segment') {
    v.log.write('heard', `[${event.speaker}] ${event.text}`);
    v.transcript.heard(event.speaker, event.text);
  } else if (event.type === 'error') v.log.write('error', event.message);
  else if (event.type === 'interrupted')
    v.log.write('speech', `cut off (${event.by}) after: ${event.spoken}`);
  else if (event.type !== 'status' || !/\(\d+:\d\d[^)]*\)$/.test(event.text)) {
    v.log.write(event.type, JSON.stringify(event));
  }
  const print: PluginLiveHost['print'] = (entry) => v.host?.print(entry);
  handleEvent(event, {
    print,
    caption: (line) => addCaption(v, line, now),
    progress: (text) => {
      v.progress = text;
      v.host?.refresh();
    },
    state: () => v.state,
    setState: (next) => {
      v.state = next;
      v.host?.refresh();
    },
    conversation: v.conversation,
    answering: () => v.host?.busyNow() ?? false,
    now,
    ready: (e) => {
      v.conversation.begin(now());
      print({
        kind: 'success',
        text: `Listening (speech-to-text on ${e.device?.stt ?? '?'}, voice on ${e.device?.tts ?? '?'}). Say "${v.settings.name}, …" to ask; Esc stops it speaking; /voice pause or stop. Log: ${v.log.file()}`,
      });
      v.intro = startMessage(v.settings.name);
      void flush(v, now);
    },
    flush: () => void flush(v, now),
    fail: stop,
  });
}

/** Answer a `voice__speak` call: hand the text to the engine, which speaks it after anything queued. */
export async function speak(v: Live, name: string, args: Record<string, unknown>) {
  const text = typeof args.text === 'string' ? args.text.trim().slice(0, 1000) : '';
  if (name !== SPEAK_TOOL || !v.engine || !text) {
    return { lines: ['Not spoken: voice mode is off, or there was no text.'], summary: '' };
  }
  v.spoken += 1;
  v.engine.send({ type: 'speak', id: `s${v.spoken}`, text });
  v.log.write('speak', text);
  v.transcript.spoke(v.settings.name, text);
  // An answer goes back like any tool's: the model waits for one, and without it the turn stopped.
  return { lines: [SPOKEN_ANSWER], summary: `🔊 ${text}` };
}

/** The engine's `start` config from the settings. */
export function engineConfig(s: VoiceSettings): Record<string, unknown> {
  return {
    name: s.name,
    boost: [s.name],
    stt: { model: s.stt.model, diarizer: 'nvidia/diar_streaming_sortformer_4spk-v2.1', device: s.stt.device },
    tts: { model: s.tts.model, voice: s.speaker, device: s.tts.device, speed: s.speed },
    input: s.input ?? null,
    output: s.output ?? null,
    bargeIn: s.bargeIn,
    bargeInWords: s.bargeInWords,
    maxSpeakers: 4,
    noise: {
      suppression: s.noise.suppression,
      vadThreshold: s.noise.vadThreshold,
      gateDb: s.noise.gateDb ?? null,
      minWords: s.noise.minWords,
    },
  };
}
