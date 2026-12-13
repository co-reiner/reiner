/**
 * @file What voice mode does with each event from the engine: progress lines, the room's speech, the state
 * of speaking, and where a spoken answer was cut off.
 * @see {@link ../docs/voice.md#the-engine | Voice mode: the engine}
 */
import type { OutputEntry } from '@co-reiner/core';
import type { Conversation } from './conversation.ts';
import type { EngineEvent } from './engine.ts';
import { segmentLine } from './prompts.ts';
import type { VoiceState } from './state.ts';

/** What handling an event may touch. */
export interface EventDeps {
  print(entry: OutputEntry): void;
  /** The engine's latest progress line, for the status line while it loads. */
  progress(text: string): void;
  /** A line of the room's speech as a caption; false when captions are off (it is printed instead). */
  caption(line: string): boolean;
  state(): VoiceState;
  setState(state: VoiceState): void;
  conversation: Conversation;
  /** True while a turn runs: speech then is marked as heard while the model answered. */
  answering(): boolean;
  now(): number;
  /** The engine has loaded its models: the instructions go to the model next. */
  ready(event: Extract<EngineEvent, { type: 'ready' }>): void;
  /** Something may be due: try to send. */
  flush(): void;
  /** A fatal engine error: stop listening. */
  fail(): void;
}

/** A heartbeat repeat of a step: it ends with the elapsed time in brackets. */
const HEARTBEAT = /\(\d+:\d\d[^)]*\)$/;

const deviceList = (list: { index: number; name: string; default?: boolean | undefined }[]) =>
  list.map((d) => `${d.index} ${d.name}${d.default ? ' (default)' : ''}`).join(' · ') || 'none';

export function handleEvent(event: EngineEvent, d: EventDeps): void {
  switch (event.type) {
    case 'status':
      d.progress(event.text);
      // The heartbeat's repeats ("… (1:20)") only update the status line; each new step is printed once.
      if (!HEARTBEAT.test(event.text)) d.print({ kind: 'info', text: `Voice: ${event.text}` });
      return;
    case 'ready':
      d.setState('listening');
      d.ready(event);
      return;
    case 'segment': {
      const segment = { speaker: event.speaker, text: event.text, start: event.start, end: event.end };
      if (!d.caption(segmentLine(segment))) d.print({ kind: 'info', text: segmentLine(segment) });
      d.conversation.add(segment, d.answering(), d.now());
      d.flush();
      return;
    }
    case 'speaking':
      d.setState('speaking');
      return;
    case 'spoken':
      if (d.state() === 'speaking') d.setState('listening');
      return;
    case 'interrupted':
      if (event.spoken.trim()) d.conversation.cutOff(event);
      if (d.state() === 'speaking') d.setState('listening');
      if (event.spoken.trim() || event.rest.trim()) {
        d.print({
          kind: 'info',
          text: `Stopped speaking${event.spoken.trim() ? ` after "${event.spoken.trim()}"` : ''}.`,
        });
      }
      return;
    case 'devices':
      d.print({ kind: 'info', text: `Microphones: ${deviceList(event.input)}` });
      d.print({ kind: 'info', text: `Speakers: ${deviceList(event.output)}` });
      return;
    case 'error':
      d.print({ kind: 'error', text: `Voice: ${event.message}` });
      if (event.fatal) d.fail();
      return;
    case 'level':
      // The meter is the session's (`live.ts`): it never reaches the transcript.
      return;
  }
}
