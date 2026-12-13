/**
 * @file What voice mode tells the model: how it works, sent once when listening starts, and each message of
 * conversation after it (who said what, whether the model was called, what was said while it answered, and
 * where its last spoken answer was cut off).
 * @see {@link ../docs/voice.md#what-the-model-is-told | Voice mode: what the model is told}
 */

/** The tool the model calls to have a sentence or two spoken in the room. */
export const SPEAK_TOOL = 'voice__speak';

/** One final piece of transcript from the engine. */
export interface Segment {
  speaker: string;
  text: string;
  /** Seconds since listening started. */
  start: number;
  end: number;
  /** Heard while the model was answering the last message. */
  whileAnswering?: boolean;
}

/** Where the model's last spoken answer stopped, when it was cut off. */
export interface CutOff {
  spoken: string;
  rest: string;
  by: 'key' | 'voice';
}

/**
 * The tools line, added to a prompt once per chat while voice mode is on, the way the MCP plugin lists its
 * tools: named only in the instructions' prose, the model said the tool was not enabled.
 */
export const speakToolLine = () =>
  `\n\nOne more tool you can call the same way while voice mode is on: ${SPEAK_TOOL}, which speaks its text aloud in the room (the only way the people hear you). Call it like {"name":"${SPEAK_TOOL}","arguments":{"text":"The chart is on the screen."}}.`;

/** The answer to a `voice__speak` call: done, and go on with the rest of the request. */
export const SPOKEN_ANSWER = `Done: spoken aloud in the room. Continue with anything else the request needs (files, changes, details on screen); if nothing is left, reply (listening).`;

/** What the model answers to a message that does not call it and needs nothing. */
export const LISTENING = '(listening)';

/** The instructions sent once when listening starts. */
export function startMessage(name: string): string {
  return [
    `Voice mode is on. You are "${name}", taking part in a conversation between people in a room. I send you what they say, transcribed on my computer, in messages that start with "[voice]". Each line is "[S1 03:12] text": S1, S2… are speakers in the order they first spoke, and the time is minutes:seconds since listening started. Speech-to-text makes mistakes; read through them.`,
    '',
    `- A message marked "addressed" means someone said your name (or something close to it). Act on what they asked, using the conversation before it as context.`,
    `- A message not marked "addressed" is for you to follow along. Answer only ${LISTENING} unless you need a file the people are talking about: then ask for it with your file tools (share_files when you know the path, share_project when you have not seen the file list yet). Do not comment or summarise unasked. Speech-to-text often writes your name as another word or name: when a line plainly asks an assistant to do or answer something, treat it as addressed.`,
    `- Every answer to an addressed message starts with a call to the tool ${SPEAK_TOOL} with {"text": "…"}, in the usual tool format: the room hears only what you pass to it, not your reply on the screen. Speak briefly: one or two short sentences, plain words, no lists, no code, no markdown. Put anything longer (details, tables, diagrams, code) in your reply as text for the screen, and say in speech that it is on the screen.`,
    `- Everything else works as usual: your file tools, other tools, and changes as a diff or files to save. The user still confirms every change.`,
    `- Answers take a while to reach the room. What people say while you are answering arrives in your next message under "Said while you were answering". It may react to your answer or add to the request: take it into account, and do not treat it as a new, separate request unless it is one.`,
    `- If a message says your spoken answer was cut off, the people stopped you there: do not repeat the rest unless asked.`,
    '',
    `Reply ${LISTENING} to this message.`,
  ].join('\n');
}

const stamp = (s: number) => {
  const t = Math.max(0, Math.floor(s));
  return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
};

export const segmentLine = (s: Segment) => `[${s.speaker} ${stamp(s.start)}] ${s.text.trim()}`;

/** A message of conversation for the model. */
export function batchMessage(opts: {
  segments: Segment[];
  addressed: boolean;
  quiet?: boolean;
  cutOff?: CutOff;
}): string {
  const before = opts.segments.filter((s) => !s.whileAnswering);
  const during = opts.segments.filter((s) => s.whileAnswering);
  const lines = [`[voice]${opts.addressed ? ' addressed' : ''}`];
  if (opts.cutOff) {
    const how = opts.cutOff.by === 'voice' ? 'someone spoke over it' : 'the user stopped it';
    lines.push(
      `Your last spoken answer was cut off (${how}) after: "${opts.cutOff.spoken.trim()}". Not spoken: "${opts.cutOff.rest.trim()}".`,
    );
  }
  if (during.length) lines.push('Said while you were answering:', ...during.map(segmentLine));
  if (during.length && before.length) lines.push('Then:');
  lines.push(...before.map(segmentLine));
  // Repeated in each message: the instructions are far back by now, and the model forgot to speak.
  if (opts.addressed)
    lines.push('', `Answer aloud with ${SPEAK_TOOL} (one or two short sentences), details on screen.`);
  else if (opts.quiet)
    lines.push(
      '',
      `The room went quiet after this. If the last lines ask you to do or answer something, they are for you (your name may be misheard): act on them and answer aloud with ${SPEAK_TOOL}. Otherwise answer ${LISTENING}.`,
    );
  return lines.join('\n');
}

/** What the transcript shows for a message sent on the room's behalf. */
export function shownLine(opts: { segments: Segment[]; addressed: boolean; harness: string }): string {
  const n = opts.segments.length;
  const what = opts.addressed ? 'called' : 'following along';
  return `🎙 ${n} line${n === 1 ? '' : 's'} of conversation to ${opts.harness} (${what})`;
}
