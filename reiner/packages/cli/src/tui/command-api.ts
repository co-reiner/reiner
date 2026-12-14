/**
 * @file Builds the TUI's `CommandApi` and runs a typed slash command, global or the harness's.
 * @see {@link ../../../../docs/architecture/cli-ux.md#global-commands | CLI and TUI: global commands}
 * @see {@link ../../../../docs/architecture/cli-ux.md#harness-commands | CLI and TUI: harness commands}
 */
import type { PickOption } from '@co-reiner/core';
import type { Session } from '../session.ts';
import type { ChatStart } from './chat-loop.ts';
import type { ChecksState } from './checks.ts';
import { type CommandApi, parseCommand } from './commands.ts';
import type { Entry } from './entries.ts';
import type { HarnessState } from './useHarness.ts';

/**
 * What waits for the user under the transcript: a y/N question, a line of text, or a list to tick (row 0 of
 * a pick list is "(Select all)", so `cursor` counts it).
 */
export type Question =
  | {
      kind: 'confirm';
      text: string;
      answer(yes: boolean): void;
      /** Present for a question that also takes `a`, always: the asker remembers it for the session. */
      always?(): void;
    }
  | { kind: 'text'; text: string; answer(value: string): void }
  | {
      kind: 'pick';
      text: string;
      options: PickOption[];
      cursor: number;
      ticked: number[];
      answer(chosen: number[]): void;
      /** Esc: leave without an answer. Absent: Esc answers with no rows ticked. */
      cancel?(): void;
    };

export interface CommandApiDeps {
  session: Session;
  checks: ChecksState;
  /** Starts a chat turn (text to send, or the last reply again); the app fills it in once the API exists. */
  chat(start: ChatStart): Promise<void>;
  harness: HarnessState;
  print(entry: Entry): void;
  setBusy(label: string | null): void;
  setQuestion(question: Question | null): void;
  /** Empty the transcript on screen. */
  clearScreen(): void;
  exit(): void;
}

/** What slash commands can do in the TUI. */
export function createCommandApi(d: CommandApiDeps): CommandApi {
  return {
    session: d.session,
    checks: d.checks,
    chat: d.chat,
    print: d.print,
    busy: d.setBusy,
    setSignIn: d.harness.setSignIn,
    setChat: (chat) => d.harness.trackChat(chat),
    confirm: (text) =>
      new Promise<boolean>((resolve) =>
        d.setQuestion({
          kind: 'confirm',
          text,
          answer: (yes) => {
            d.setQuestion(null);
            resolve(yes);
          },
        }),
      ),
    confirmAlways: (text) =>
      new Promise<'yes' | 'no' | 'always'>((resolve) =>
        d.setQuestion({
          kind: 'confirm',
          text,
          answer: (yes) => {
            d.setQuestion(null);
            resolve(yes ? 'yes' : 'no');
          },
          always: () => {
            d.setQuestion(null);
            resolve('always');
          },
        }),
      ),
    ask: (text) =>
      new Promise<string>((resolve) =>
        d.setQuestion({
          kind: 'text',
          text,
          answer: (value) => {
            d.setQuestion(null);
            resolve(value.trim());
          },
        }),
      ),
    pick: (text, options) =>
      new Promise<number[]>((resolve) =>
        d.setQuestion({
          kind: 'pick',
          text,
          options,
          cursor: 0,
          ticked: [],
          answer: (chosen) => {
            d.setQuestion(null);
            resolve(chosen);
          },
        }),
      ),
    choose: (text, options, ticked) =>
      new Promise<number[] | undefined>((resolve) =>
        d.setQuestion({
          kind: 'pick',
          text,
          options,
          cursor: 0,
          ticked,
          answer: (chosen) => {
            d.setQuestion(null);
            resolve(chosen);
          },
          cancel: () => {
            d.setQuestion(null);
            resolve(undefined);
          },
        }),
      ),
    startHarness: d.harness.start,
    switchHarness: d.harness.switchHarness,
    clear: d.clearScreen,
    exit: d.exit,
  };
}

/** The command running now, so Esc can ask it to stop. One TUI runs one command at a time. */
let running: AbortController | null = null;

/** Ask the running command to stop. False when no command is running. */
export function cancelRunningCommand(): boolean {
  if (!running || running.signal.aborted) return false;
  running.abort();
  return true;
}

/** The signal of the running command, for its `CommandHost`; one that never aborts outside a command. */
export const commandSignal = (): AbortSignal => running?.signal ?? new AbortController().signal;

/** Run a slash command typed at the prompt, reporting unknown commands and errors. */
export async function runSlashCommand(api: CommandApi, text: string, refresh: () => void): Promise<void> {
  const { command, name, args } = parseCommand(text, api.session.module);
  if (!command) {
    api.print({ kind: 'error', text: `Unknown command /${name}. Type /help for the list.` });
    return;
  }
  running = new AbortController();
  try {
    api.busy(`Running /${command.name}…`);
    await command.run(api, args);
  } catch (error) {
    api.print({ kind: 'error', text: error instanceof Error ? error.message : String(error) });
  } finally {
    running = null;
    api.busy(null);
    refresh();
  }
}
