/**
 * @file The voice engine as a child process: started with the Python that `/voice install` set up, spoken to
 * in JSON lines over its stdin and stdout. Its error output is kept (the end of it) for when it fails.
 * @see {@link ../docs/voice.md#the-engine | Voice mode: the engine}
 */
import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

/** The engine's Python package (`engine/reiner_voice`) ships next to `src/`. */
export const ENGINE_DIR = fileURLToPath(new URL('../engine/', import.meta.url));

const Segment = z.object({
  type: z.literal('segment'),
  speaker: z.string(),
  text: z.string(),
  start: z.number(),
  end: z.number(),
});
export const EngineEvent = z.discriminatedUnion('type', [
  z.object({ type: z.literal('status'), text: z.string() }),
  z.object({
    type: z.literal('ready'),
    stt: z.string().optional(),
    tts: z.string().optional(),
    voice: z.string().optional(),
    device: z.object({ stt: z.string(), tts: z.string() }).partial().optional(),
    aec: z.boolean().optional(),
    boost: z.boolean().optional(),
  }),
  Segment,
  z.object({ type: z.literal('speaking'), id: z.string() }),
  /** The microphone's loudest level (dBFS) over the last moment, a few times a second while listening. */
  z.object({ type: z.literal('level'), db: z.number() }),
  z.object({ type: z.literal('spoken'), id: z.string() }),
  z.object({
    type: z.literal('interrupted'),
    id: z.string(),
    by: z.enum(['key', 'voice']),
    spoken: z.string(),
    rest: z.string(),
  }),
  z.object({
    type: z.literal('devices'),
    input: z.array(z.object({ index: z.number(), name: z.string(), default: z.boolean().optional() })),
    output: z.array(z.object({ index: z.number(), name: z.string(), default: z.boolean().optional() })),
  }),
  z.object({ type: z.literal('error'), message: z.string(), fatal: z.boolean().optional() }),
]);
export type EngineEvent = z.infer<typeof EngineEvent>;

/** What Reiner sends the engine. */
export type EngineCommand =
  | { type: 'start'; config: Record<string, unknown> }
  | { type: 'speak'; id: string; text: string }
  | { type: 'stop' }
  | { type: 'pause' }
  | { type: 'resume' }
  | { type: 'devices' }
  | { type: 'shutdown' };

/** A running engine. */
export interface Engine {
  send(command: EngineCommand): void;
  /** Ask it to stop, and wait (at most a few seconds) for it to go. */
  close(): Promise<void>;
  /** The end of what it wrote to its error output, for an error message. */
  stderr(): string;
}

/** Starts an engine; tests hand in one that needs no Python. */
export type EngineStarter = (opts: {
  python: string;
  /** Added to the environment (`HF_TOKEN`). */
  env?: Record<string, string>;
  /** Each line the engine writes to its error output (its own log), for the voice log. */
  onStderr?(line: string): void;
  onEvent(event: EngineEvent): void;
  onExit(code: number | null): void;
}) => Engine;

const STDERR_TAIL = 4000;
/** How long a closing engine gets to stop by itself before it is killed. */
const CLOSE_MS = 3000;

/**
 * Kill an engine and its children. On Windows the environment's `python.exe` is a launcher that runs the
 * real interpreter as a child, so only killing the tree (`taskkill /T`) stops both.
 */
export function killTree(child: ChildProcess): void {
  if (child.exitCode !== null || child.pid === undefined) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  } else child.kill('SIGKILL');
}

/** Engines still running, killed on any exit of Reiner: a closed terminal or a signal included. */
const running = new Set<ChildProcess>();
let guarded = false;

function guardExit(): void {
  if (guarded) return;
  guarded = true;
  const killAll = () => {
    for (const child of running) killTree(child);
  };
  process.once('exit', killAll);
  // A closed terminal window (SIGHUP, also on Windows) or a kill request would end Node without 'exit'.
  const signals =
    process.platform === 'win32'
      ? (['SIGHUP', 'SIGTERM', 'SIGBREAK'] as const)
      : (['SIGHUP', 'SIGTERM'] as const);
  for (const signal of signals) {
    process.once(signal, () => {
      killAll();
      process.exit(128 + (signal === 'SIGHUP' ? 1 : 15));
    });
  }
}

/** The real engine: `python -u -m reiner_voice`, run from the engine folder. */
export const startEngineProcess: EngineStarter = ({ python, env, onEvent, onExit, onStderr }) => {
  const child = spawn(python, ['-u', '-m', 'reiner_voice'], {
    cwd: ENGINE_DIR,
    env: { ...process.env, ...env, PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1' },
    windowsHide: true,
  });
  running.add(child);
  guardExit();
  let tail = '';
  let buffer = '';
  let partial = '';
  child.stderr.on('data', (c: Buffer) => {
    const text = c.toString();
    tail = (tail + text).slice(-STDERR_TAIL);
    if (!onStderr) return;
    const lines = (partial + text).split(/\r?\n/);
    partial = lines.pop() ?? '';
    for (const line of lines) if (line.trim()) onStderr(line);
  });
  child.stdout.on('data', (c: Buffer) => {
    buffer += c.toString();
    let nl = buffer.indexOf('\n');
    while (nl >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      nl = buffer.indexOf('\n');
      if (!line) continue;
      try {
        const parsed = EngineEvent.safeParse(JSON.parse(line));
        if (parsed.success) onEvent(parsed.data);
      } catch {
        // Not a protocol line (a library printed to stdout): ignore it.
      }
    }
  });
  const exited = new Promise<void>((resolve) => {
    child.on('exit', (code) => {
      running.delete(child);
      onExit(code);
      resolve();
    });
    child.on('error', (error) => {
      running.delete(child);
      tail += `\n${error.message}`;
      onExit(null);
      resolve();
    });
  });
  const send = (command: EngineCommand) => {
    if (child.stdin.writable) child.stdin.write(`${JSON.stringify(command)}\n`);
  };
  return {
    send,
    stderr: () => tail,
    close: async () => {
      send({ type: 'shutdown' });
      child.stdin.end();
      // Asked to stop; killed with its children if it has not gone in a few seconds (still loading models).
      const timer = setTimeout(() => killTree(child), CLOSE_MS);
      await exited;
      clearTimeout(timer);
      running.delete(child);
    },
  };
};
