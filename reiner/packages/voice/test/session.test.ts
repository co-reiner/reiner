/**
 * @file Tests voice mode's session against a stand-in engine and TUI: the instructions go first, the
 * conversation goes when the name is said (at the speaker's pause), is held while a turn runs and marked as
 * heard meanwhile, `voice__speak` reaches the engine and is answered so the model goes on, Esc stops speaking, and a cut-off
 * answer is reported with the next message.
 * @see {@link ../docs/voice.md | Voice mode}
 */
import { describe, expect, it } from 'vitest';
import { SPEAK_TOOL } from '../src/prompts.ts';
import { flushPromises, setup } from './voice-setup.ts';

describe('voice mode', () => {
  it('starts the engine, then sends the instructions once it is ready', async () => {
    const t = setup();
    await t.session.start();
    expect(t.sent[0]).toMatchObject({ type: 'start', config: { name: 'Reiner', bargeIn: false } });
    expect(t.session.status()?.text).toBe('voice: loading');
    t.emit({ type: 'ready', device: { stt: 'cuda', tts: 'cpu' } });
    await flushPromises();
    expect(t.messages[0]?.text).toContain('Voice mode is on. You are "Reiner"');
    expect(t.messages[0]?.text).toContain(SPEAK_TOOL);
    expect(await t.session.toolNames({} as never)).toEqual([SPEAK_TOOL]);
  });

  it('sends the conversation when the name is said, at the next pause, marked addressed', async () => {
    const t = setup();
    await t.session.start();
    t.emit({ type: 'ready' });
    await flushPromises();
    t.say('S1', 'We should look at the budget.');
    t.say('S2', 'Rainer,');
    await flushPromises();
    expect(t.messages).toHaveLength(1);
    t.tick(500);
    t.say('S2', 'can you draw a diagram of this?');
    t.tick(2000);
    await flushPromises();
    expect(t.messages).toHaveLength(2);
    const text = t.messages[1]?.text ?? '';
    expect(text.split('\n')[0]).toBe('[voice] addressed');
    expect(text.split('\n').at(-1)).toContain('Answer aloud with voice__speak');
    expect(text).toContain('[S1 00:00] We should look at the budget.');
    expect(text).toContain('[S2 00:00] can you draw a diagram of this?');
    expect(t.messages[1]?.shown).toContain('3 lines of conversation to Copilot (called)');
  });

  it('holds what is said while the model answers, and marks it so', async () => {
    const t = setup();
    await t.session.start();
    t.emit({ type: 'ready' });
    await flushPromises();
    t.state.busy = true;
    t.say('S1', 'Reiner, summarise the plan.');
    t.say('S2', 'And while it thinks: add the dates.');
    t.tick(3000);
    await flushPromises();
    expect(t.messages).toHaveLength(1);
    t.state.busy = false;
    t.tick(0);
    await flushPromises();
    const text = t.messages[1]?.text ?? '';
    expect(text).toContain('Said while you were answering:');
    expect(text).toContain('add the dates');
  });
});

describe('voice mode following along', () => {
  it('following along, sends a short request after 10 s of silence, but not a lone word', async () => {
    const t = setup();
    await t.session.start();
    t.emit({ type: 'ready' });
    await flushPromises();
    t.say('S1', 'Okay.');
    t.tick(11_000);
    await flushPromises();
    expect(t.messages).toHaveLength(1);
    t.say('S1', 'Update the chart please.');
    t.tick(9_000);
    await flushPromises();
    expect(t.messages).toHaveLength(1);
    t.tick(1_500);
    await flushPromises();
    expect(t.messages).toHaveLength(2);
    expect(t.messages[1]?.text).toContain('Update the chart please.');
    expect(t.messages[1]?.text).toContain('The room went quiet after this.');
  });

  it('follows along without the name once enough has gathered and the room pauses', async () => {
    const t = setup();
    await t.session.start();
    t.emit({ type: 'ready' });
    await flushPromises();
    t.say('S1', 'In document ABC we wrote down the numbers for the launch plan.');
    t.tick(5_000);
    t.say('S2', 'Yes.');
    t.tick(5_000);
    await flushPromises();
    expect(t.messages).toHaveLength(1);
    t.tick(25_000);
    await flushPromises();
    expect(t.messages[1]?.text.split('\n')[0]).toBe('[voice]');
  });
});

describe('voice mode speaking', () => {
  it('lists the speak tool in the tools line, once per chat, only while voice mode is on', async () => {
    const t = setup();
    expect(await t.session.promptLine('c1', {} as never)).toBe('');
    await t.session.start();
    t.emit({ type: 'ready' });
    await flushPromises();
    const line = await t.session.promptLine('c1', {} as never);
    expect(line).toContain(`One more tool you can call the same way while voice mode is on: ${SPEAK_TOOL}`);
    t.session.promptSent('c1');
    expect(await t.session.promptLine('c1', {} as never)).toBe('');
    expect(await t.session.promptLine('c2', {} as never)).toContain(SPEAK_TOOL);
  });

  it('speaks and answers so the model goes on, stops on Esc, and reports where it was cut off', async () => {
    const t = setup();
    await t.session.start();
    t.emit({ type: 'ready' });
    await flushPromises();
    expect(t.session.quiet?.(SPEAK_TOOL) ?? false).toBe(false);
    const answer = await t.session.call(SPEAK_TOOL, { text: 'The diagram is on the screen.' }, {} as never);
    expect(answer.lines.join(' ')).toContain('Done: spoken aloud in the room. Continue');
    expect(answer.summary).toContain('The diagram is on the screen.');
    expect(t.sent.at(-1)).toEqual({ type: 'speak', id: 's1', text: 'The diagram is on the screen.' });
    expect(t.session.escape?.()).toBe(false);
    t.emit({ type: 'speaking', id: 's1' });
    expect(t.session.escape?.()).toBe(true);
    expect(t.sent.at(-1)).toEqual({ type: 'stop' });
    t.emit({ type: 'interrupted', id: 's1', by: 'key', spoken: 'The diagram', rest: 'is on the screen.' });
    t.say('S1', 'Reiner, thanks. Now the risks.');
    t.tick(2000);
    await flushPromises();
    expect(t.messages.at(-1)?.text).toContain('cut off (the user stopped it) after: "The diagram"');
  });

  it('stops listening and offers no tool once stopped', async () => {
    const t = setup();
    await t.session.start();
    t.emit({ type: 'ready' });
    await t.session.stop();
    expect(t.session.status()).toBeUndefined();
    expect(await t.session.toolNames({} as never)).toEqual([]);
  });
});

describe('voice mode controls', () => {
  it('pauses and resumes without stopping the engine, and says so on the status line', async () => {
    const t = setup();
    expect(t.session.pause(true)).toBe(false);
    await t.session.start();
    t.emit({ type: 'ready' });
    expect(t.session.pause(true)).toBe(true);
    expect(t.sent.at(-1)).toEqual({ type: 'pause' });
    expect(t.session.status()?.text).toBe('voice: paused (/voice resume)');
    expect(t.session.pause(false)).toBe(true);
    expect(t.sent.at(-1)).toEqual({ type: 'resume' });
    expect(t.session.status()?.text).toBe('🎙 listening for Reiner');
  });

  it('shows on the status line whether the microphone hears anything', async () => {
    const t = setup();
    await t.session.start();
    t.emit({ type: 'ready' });
    t.emit({ type: 'level', db: -65 });
    expect(t.session.status()?.text).toMatch(/^🎙 listening for Reiner [▁▂]$/);
    t.emit({ type: 'level', db: -25 });
    expect(t.session.status()?.text).toMatch(/^🎙 hearing [▅▆]$/);
    t.tick(3000);
    expect(t.session.status()?.text).toBe('🎙 listening for Reiner');
  });

  it('shows captions above the prompt instead of the transcript, the newest replacing the oldest', async () => {
    const t = setup({ captions: { on: true, lines: 1, seconds: 3 } });
    await t.session.start();
    t.emit({ type: 'ready' });
    await flushPromises();
    t.say('S1', 'First thing.');
    expect(t.session.overlay?.()).toEqual(['[S1 00:00] First thing.']);
    t.tick(1000);
    t.say('S2', 'Second thing.');
    expect(t.session.overlay?.()).toEqual(['[S2 00:01] Second thing.']);
    expect(t.printed.some((p) => p.includes('First thing.'))).toBe(false);
    t.tick(3500);
    expect(t.session.overlay?.()).toEqual([]);
  });

  it('logs what was heard and what was sent', async () => {
    const t = setup();
    await t.session.start();
    t.emit({ type: 'ready' });
    await flushPromises();
    t.say('S1', 'Reiner, what is next?');
    t.tick(2000);
    await flushPromises();
    expect(t.logged).toContain('heard [S1] Reiner, what is next?');
    expect(t.logged.some((l) => l.startsWith('sent [voice] addressed'))).toBe(true);
  });
});
