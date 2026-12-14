/**
 * @file The TUI's command API and chat starter, with what they keep for the whole session: the Esc flag
 * and the project checks' approvals.
 * @see {@link ../../../../docs/architecture/cli-ux.md#keys | CLI and TUI: keys}
 * @see {@link ../../../../docs/architecture/tool-protocol.md#project-tasks | Tool protocol: project tasks}
 */
import { useRef, useState } from 'react';
import { type ChatStart, runChat } from './chat-loop.ts';
import { newChecksState } from './checks.ts';
import { type CommandApiDeps, createCommandApi, runSlashCommand } from './command-api.ts';

export interface CommandsDeps extends Omit<CommandApiDeps, 'checks' | 'chat'> {
  /** The reply being written right now (markdown so far), or null when no chat is in progress. */
  setStreaming(markdown: string | null): void;
}

/** What a prompt or command gets while a turn is still at work between its steps. */
export const STILL_RUNNING = 'The last turn is still running: wait for it to finish, then send this again.';

/** The command API for this render, the Esc flag, and a way to start a chat turn. */
export function useCommands(d: CommandsDeps) {
  // Esc during a turn: the key handler raises it, the chat loop reads it between its steps.
  const cancel = useRef(false);
  // The project's checks keep their approvals for the whole session.
  const checks = useRef(newChecksState());
  // A chat turn can also be started by something other than the prompt (a failing check's output), so the
  // API needs to reach the chat, and the chat needs the API: the ref ties the two together.
  const chatRef = useRef<(start: ChatStart) => Promise<void>>(async () => {});
  const chat = (start: ChatStart) => chatRef.current(start);
  // True while a turn runs, so a plugin acting on its own (voice) waits for it to end.
  const running = useRef(false);
  // True while a slash command runs, spinner or not: a command can clear its spinner before it is done
  // (`/mcp tools` saving and restarting servers). Apart from `running`, since a command may start a turn.
  const commanding = useRef(false);
  // Goes up each time a turn ends, whoever started it.
  const [turns, setTurns] = useState(0);
  const { setStreaming, ...rest } = d;
  const api = createCommandApi({ ...rest, checks: checks.current, chat });
  chatRef.current = async (start) => {
    const { trackChat, refreshCache, openChat } = d.harness;
    // One turn at a time: between a turn's steps there is a moment with no spinner, and a second turn
    // started then would run alongside the first.
    if (running.current) {
      d.print({ kind: 'info', text: STILL_RUNNING });
      return;
    }
    running.current = true;
    try {
      await runChat(
        { api, setBusy: d.setBusy, setStreaming, trackChat, refreshCache, openChatId: openChat?.id, cancel },
        start,
      );
    } finally {
      running.current = false;
      setTurns((n) => n + 1);
    }
  };
  /** Run a slash command; when it ends, the turn counter goes up so live plugins get their `idle`. */
  const command = async (text: string, refresh: () => void) => {
    commanding.current = true;
    try {
      await runSlashCommand(api, text, refresh);
    } finally {
      commanding.current = false;
      setTurns((n) => n + 1);
    }
  };
  return { api, cancel, chat, command, commanding, running, turns };
}
