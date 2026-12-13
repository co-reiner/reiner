/**
 * @file Tests when what the room said goes to the model: after a gap in speaking counted from when the
 * speech ended, so a pause to think after the name does not send the name on its own.
 * @see {@link ../docs/voice.md#when-the-conversation-goes-to-the-model | Voice mode: when the conversation goes to the model}
 */
import { describe, expect, it } from 'vitest';
import { VoiceSettings } from '../src/config.ts';
import { createConversation } from '../src/conversation.ts';

const settings = VoiceSettings.parse({ follow: false });
const line = (text: string, start: number, end: number) => ({ speaker: 'S1', text, start, end });

describe('when the conversation goes', () => {
  it('waits for a 2 s gap in speaking after the name, counted from the end of the speech', () => {
    const c = createConversation(() => settings);
    c.begin(0);
    // "Assistant," ends at 1.0 s and arrives at 1.8 s; the speaker thinks, then goes on at 2.6 s.
    c.add(line('Assistant,', 0.2, 1.0), false, 1800);
    expect(c.due(2900)).toBe(false);
    c.add(line('can you draw a diagram of this?', 2.6, 4.5), false, 5300);
    expect(c.due(6400)).toBe(false);
    // 2 s after the speech ended at 4.5 s, not 2 s after the line arrived.
    expect(c.due(6500)).toBe(true);
    expect(c.take().segments.map((s) => s.text)).toEqual(['Assistant,', 'can you draw a diagram of this?']);
  });

  it('never counts the gap from later than the line arrived, nor more than 2 s before it', () => {
    const c = createConversation(() => settings);
    c.begin(0);
    // The engine's clock stood still during a pause: its end time is far behind the wall clock.
    c.add(line('Assistant, show the budget.', 1, 3), false, 60_000);
    expect(c.due(59_900)).toBe(false);
    expect(c.due(60_000)).toBe(true);
  });
});
