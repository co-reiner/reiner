/**
 * @file `/voice`: start and stop listening (after asking about the room's consent), the model's name, the
 * voice it speaks with, the speech models and where they run, following along, talking over it, devices,
 * and installing the engine.
 * @see {@link ../docs/voice.md#commands | Voice mode: commands}
 */
import { type PluginCommand, type PluginCommandHost, setConfigValue } from '@co-reiner/core';
import { SPEAKERS, STT_MODELS, validName, validSpeaker } from './config.ts';
import { installCommand } from './install-command.ts';
import { noiseCommand, noiseLine } from './noise-command.ts';
import type { VoiceSession } from './session.ts';

type Run = (s: VoiceSession, host: PluginCommandHost, args: string[]) => Promise<void>;

const save = async (s: VoiceSession, at: string[], value: unknown) => {
  await setConfigValue(s.ctx.configFile, ['voice', ...at], value);
  await s.reload();
};

/** A change to the engine's settings takes effect on the next start. */
const nextStart = (s: VoiceSession) =>
  s.state() === 'off' ? '' : ' It takes effect after /voice stop and /voice start.';

const onOff = (value: string | undefined): boolean | undefined =>
  value === 'on' ? true : value === 'off' ? false : undefined;

async function start(s: VoiceSession, host: PluginCommandHost): Promise<void> {
  if (!s.liveHost()) {
    host.print({ kind: 'error', text: 'Voice mode runs in the TUI: start reiner, then /voice start.' });
    return;
  }
  if (s.state() !== 'off') {
    host.print({ kind: 'info', text: 'Voice mode is already on. /voice stop ends it.' });
    return;
  }
  const yes = await host.confirm(
    `Voice mode listens to the room. Speech-to-text and the spoken voice run on this computer, but what everyone says goes as text to ${host.harnessName}. Have you asked everyone in the room for their consent?`,
  );
  if (!yes) {
    host.print({ kind: 'info', text: 'Not started. Ask the room first, then /voice start.' });
    return;
  }
  await s.start();
  host.print({
    kind: 'info',
    text: 'Starting the voice engine; the first start downloads the models, which takes a while.',
  });
}

const SUBCOMMANDS: Record<string, Run> = {
  start: (s, host) => start(s, host),
  stop: async (s, host) => {
    await s.stop();
    host.print({ kind: 'success', text: 'Voice mode is off.' });
  },
  name: async (s, host, [name]) => {
    if (!name) {
      const v = s.settings();
      const also = v.aliases.length ? ` (also heard as ${v.aliases.join(', ')})` : '';
      return host.print({
        kind: 'info',
        text: `The room calls the model "${v.name}"${also}. /voice name <Name> changes it.`,
      });
    }
    if (!validName(name)) return host.print({ kind: 'error', text: 'A name is 2 to 30 characters.' });
    await save(s, ['name'], name);
    host.print({ kind: 'success', text: `The room calls the model "${name}" from now on.` });
  },
  speaker: async (s, host, [voice]) => {
    if (!voice || !validSpeaker(voice))
      return host.print({ kind: 'error', text: 'Give a Kokoro voice name, e.g. /voice speaker bf_emma.' });
    await save(s, ['speaker'], voice);
    host.print({ kind: 'success', text: `Voice set to ${voice} (downloaded on first use).${nextStart(s)}` });
  },
  stt: async (s, host, [model]) => {
    const known = STT_MODELS.find((m) => m.id === model);
    if (!known) {
      const list = STT_MODELS.map((m) => `${m.id} (${m.note})`).join('; ');
      return host.print({ kind: 'error', text: `Only models that keep speaker labels: ${list}.` });
    }
    await save(s, ['stt', 'model'], known.id);
    host.print({ kind: 'success', text: `Speech-to-text set to ${known.id}.${nextStart(s)}` });
  },
  device: async (s, host, [part, where]) => {
    if ((part !== 'stt' && part !== 'tts') || !['auto', 'gpu', 'cpu'].includes(where ?? '')) {
      return host.print({ kind: 'error', text: 'Use /voice device stt|tts auto|gpu|cpu.' });
    }
    await save(s, [part, 'device'], where);
    host.print({
      kind: 'success',
      text: `${part === 'stt' ? 'Speech-to-text' : 'The voice'} runs on ${where}.${nextStart(s)}`,
    });
  },
  follow: async (s, host, [value]) => {
    const on = onOff(value);
    if (on === undefined) return host.print({ kind: 'error', text: 'Use /voice follow on|off.' });
    await save(s, ['follow'], on);
    host.print({
      kind: 'success',
      text: on
        ? 'The model follows along and may ask for files.'
        : 'The conversation goes only when someone says the name.',
    });
  },
  bargein: async (s, host, [value]) => {
    const on = onOff(value);
    if (on === undefined) return host.print({ kind: 'error', text: 'Use /voice bargein on|off.' });
    await save(s, ['bargeIn'], on);
    const what = on
      ? `Talking over it (${s.settings().bargeInWords} words or more from a person) stops it; works best with a headset.`
      : 'Only Esc stops it speaking.';
    host.print({ kind: 'success', text: `${what}${nextStart(s)}` });
  },
  pause: async (s, host) => {
    if (!s.pause(true))
      return host.print({ kind: 'error', text: 'Voice mode is not on. /voice start begins.' });
    host.print({
      kind: 'success',
      text: 'Paused: nothing is heard, the models stay loaded. /voice resume listens again.',
    });
  },
  resume: async (s, host) => {
    if (!s.pause(false))
      return host.print({ kind: 'error', text: 'Voice mode is not on. /voice start begins.' });
    host.print({ kind: 'success', text: 'Listening again.' });
  },
  alias: async (s, host, [heard]) => {
    if (!heard || heard.length < 2)
      return host.print({
        kind: 'error',
        text: `Give a spelling the captions or the log show for "${s.settings().name}", e.g. /voice alias Arena.`,
      });
    const aliases = s.settings().aliases;
    if (!aliases.some((a) => a.toLowerCase() === heard.toLowerCase()))
      await save(s, ['aliases'], [...aliases, heard]);
    host.print({
      kind: 'success',
      text: `"${heard}" anywhere in a line now calls ${s.settings().name}. Aliases: ${s.settings().aliases.join(', ')}.`,
    });
  },
  delay: async (s, host, [value]) => {
    const n = Number(value);
    if (!value || !Number.isFinite(n) || n < 0.5 || n > 10)
      return host.print({ kind: 'error', text: 'Use /voice delay <seconds>, 0.5 to 10 (default 2).' });
    await save(s, ['pauseSeconds'], n);
    host.print({
      kind: 'success',
      text: `What was said goes after a ${n} s gap in speaking. Shorter is quicker, but may cut a request in two.`,
    });
  },
  noise: (s, host, args) => noiseCommand(s, host, args),
  transcript: async (s, host, [value]) => {
    const on = onOff(value);
    if (on === undefined) return host.print({ kind: 'error', text: 'Use /voice transcript on|off.' });
    if (s.state() === 'off')
      return host.print({
        kind: 'error',
        text: 'Voice mode is not on. /voice start, then /voice transcript on.',
      });
    const file = s.transcript.set(on);
    host.print({
      kind: 'success',
      text: file
        ? `Transcript on: ${file}. /voice transcript off stops it; on again continues the same file until /voice stop.`
        : 'Transcript off. /voice transcript on continues the same file.',
    });
  },
  captions: async (s, host, [value]) => {
    const n = Number(value);
    if (value === 'on' || value === 'off') await save(s, ['captions', 'on'], value === 'on');
    else if (Number.isInteger(n) && n >= 1 && n <= 5) {
      await save(s, ['captions', 'lines'], n);
      await save(s, ['captions', 'on'], true);
    } else
      return host.print({
        kind: 'error',
        text: 'Use /voice captions on|off, or 1–5 for how many lines show.',
      });
    const c = s.settings().captions;
    host.print({
      kind: 'success',
      text: c.on
        ? `Captions on: the last ${c.lines === 1 ? 'line' : `${c.lines} lines`} of what the room says, above the prompt for ${c.seconds} s. Every line is in the voice log.`
        : 'Captions off: what the room says is printed in the transcript.',
    });
  },
  devices: async (s, host) => {
    if (!s.devices())
      host.print({
        kind: 'info',
        text: 'Start voice mode first (/voice start); the engine lists the devices.',
      });
  },
  install: (s, host, args) => installCommand(s, host, args),
};

function show(s: VoiceSession, host: PluginCommandHost): void {
  const v = s.settings();
  const lines = [
    `Voice mode is ${s.paused() ? 'paused' : s.state()}. Name "${v.name}"${v.aliases.length ? ` (also heard as ${v.aliases.join(', ')})` : ''}. Voice ${v.speaker}.`,
    `Speech-to-text ${v.stt.model} on ${v.stt.device}; voice ${v.tts.model} on ${v.tts.device}.`,
    `Following along ${v.follow ? `on (every ${v.followSeconds} s at a pause, or after ${v.followSilenceSeconds} s of silence)` : 'off'}; talking over it ${v.bargeIn ? 'stops it' : 'off (Esc stops it)'}.`,
    noiseLine(s),
    `/voice ${Object.keys(SUBCOMMANDS).join(' | ')}`,
  ];
  for (const text of lines) host.print({ kind: 'info', text });
}

export const voiceCommand: PluginCommand = {
  name: 'voice',
  args: '[start | stop | pause | resume | captions on|off|<lines> | transcript on|off | delay <seconds> | alias <word> | name <name> | speaker <voice> | stt <model> | device stt|tts auto|gpu|cpu | follow on|off | bargein on|off | noise … | devices | install [force]]',
  description: 'Voice mode: listen to the room and speak short answers, all speech processed locally',
  choices: () => [
    { value: 'start', detail: 'listen to the room (asks about consent first)' },
    { value: 'stop', detail: 'stop listening and unload the models' },
    { value: 'pause', detail: 'stop hearing the room; the models stay loaded' },
    { value: 'resume', detail: 'listen again after a pause' },
    { value: 'noise', detail: 'what counts as speech: suppression, threshold, gate' },
    { value: 'delay 2', detail: 'a gap in speaking (seconds) before it goes to the model' },
    { value: 'transcript on', detail: 'write what is said to .reiner/transcripts/ until off or /voice stop' },
    { value: 'transcript off', detail: 'stop writing the transcript' },
    { value: 'captions on', detail: 'show what is said above the prompt for a few seconds' },
    { value: 'captions off', detail: 'print what is said in the transcript' },
    { value: 'install', detail: 'set up the local speech engine; skips what already works' },
    { value: 'install force', detail: 'redo every install step' },
    ...SPEAKERS.map((v) => ({ value: `speaker ${v.id}`, detail: v.note })),
    ...STT_MODELS.map((m) => ({ value: `stt ${m.id}`, detail: m.note })),
    { value: 'follow off', detail: 'send only when the name is said' },
    { value: 'bargein on', detail: 'talking over it stops it' },
    { value: 'devices', detail: 'list microphones and speakers' },
  ],
  async run(session, host, args) {
    const s = session as VoiceSession;
    await s.reload();
    const [sub, ...rest] = args;
    const run = sub ? SUBCOMMANDS[sub.toLowerCase()] : undefined;
    if (!run) return show(s, host);
    await run(s, host, rest);
  },
};
