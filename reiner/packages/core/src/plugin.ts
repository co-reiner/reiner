/**
 * @file The plugin contract: what a plugin adds to a session (tools the model may call, a line for the prompt,
 * slash commands, a status badge) and what it may ask of the host. The host knows plugins only through it.
 * @see {@link ../../../docs/architecture/plugins.md | Plugins}
 */
import type { CommandChoice, OutputEntry, PickOption } from './commands.ts';
import type { ConfigDefault } from './config-defaults.ts';
import type { ToolAnswer } from './tools/protocol.ts';

/** What a plugin knows of the project it runs in. */
export interface PluginContext {
  projectRoot: string;
  /** The project's `.reiner/` folder. */
  reinerDir: string;
  /** The project's own config file, which a plugin's commands may write its settings to. */
  configFile: string;
  /** Reiner's version. */
  version: string;
  /**
   * The project's config merged over the global one, read fresh, with every key: a plugin reads its own block
   * (`mcp` for the MCP plugin) and checks it itself.
   */
  readConfig(): Promise<Record<string, unknown>>;
}

/** What a plugin may ask of the host while a chat turn runs. */
export interface PluginHost {
  /** The active harness's name, for questions and lines ("Copilot asks to …"). */
  harnessName: string;
  print(entry: OutputEntry): void;
  /** Show a spinner with this label, or clear it with null. */
  busy(label: string | null): void;
  /** Ask the user a yes/no question. Resolves true only for an explicit "y". */
  confirm(question: string): Promise<boolean>;
  /**
   * Ask yes, no or always (`a`): "always" is the plugin's to remember for the rest of the session. Absent
   * where the host cannot ask it; use `confirm`.
   */
  confirmAlways?(question: string): Promise<'yes' | 'no' | 'always'>;
  /** True when a tool answer's files (`ToolAnswer.attachments`) can go to the model now, as uploads. */
  canAttach?(): Promise<boolean>;
}

/** What a plugin's command may ask of the host. */
export interface PluginCommandHost extends PluginHost {
  /**
   * Let the user tick rows (a tree when rows have an `indent`), starting from `ticked`. Resolves the ticked
   * indexes, or undefined when the user cancels.
   */
  choose(question: string, options: PickOption[], ticked: number[]): Promise<number[] | undefined>;
}

/**
 * What a plugin that acts on its own (voice: speech arrives while nobody types) may ask of the TUI while it
 * is open. Handed to `PluginSession.live` once; the bare one-shot runner hands none.
 */
export interface PluginLiveHost extends PluginCommandHost {
  /**
   * Start a chat turn with this text, as if it had been typed (`shown` is what the transcript shows instead
   * of the whole text). False, and nothing sent, while a turn, a command or a question is under way: the
   * plugin keeps the text and tries again from `idle`. Resolves when the turn has ended.
   */
  send(text: string, shown?: string): Promise<boolean>;
  /** True while a chat turn, a command or a question is under way. */
  busyNow(): boolean;
  /** Draw the status line again (its badge changed). */
  refresh(): void;
}

/** A plugin's state for one session. */
export interface PluginSession {
  /** The TUI is open: what the plugin may do on its own from now on. Absent: the plugin only answers. */
  live?(host: PluginLiveHost): void;
  /** A turn, a command or a question just ended, so `send` would be taken now. */
  idle?(): void;
  /** Esc with no turn, command or question under way. True when the plugin used it (stopped speaking). */
  escape?(): boolean;
  /**
   * True for a tool whose call needs no answer message (voice's `speak`): a reply whose only calls are
   * quiet ones ends the turn after they run, so nothing goes back to the model just to say "done".
   */
  quiet?(name: string): boolean;
  /**
   * The tool names the model may call through this plugin, for reading a reply's calls. May start what the
   * plugin needs (servers) the first time.
   */
  toolNames(host: PluginHost): Promise<string[]>;
  /** Text added to the next prompt in this chat (`''` for none); a plugin says each thing once per chat. */
  promptLine(chatId: string | undefined, host: PluginHost): Promise<string>;
  /** The prompt with the line went to this chat. */
  promptSent(chatId: string | undefined): void;
  /** Answer a call to one of its tools, asking the user first where it needs to. */
  call(name: string, args: Record<string, unknown>, host: PluginHost): Promise<ToolAnswer>;
  /**
   * Short-lived lines shown just above the prompt (voice's captions), newest last; none when empty. The
   * plugin calls `PluginLiveHost.refresh` when they change, the expiry of a line included.
   */
  overlay?(): string[];
  /** A few words for the status line, or undefined for nothing; `warn` shows them in yellow. */
  status(): { text: string; warn?: boolean } | undefined;
  close(): Promise<void>;
}

/** A slash command a plugin adds. It runs with the plugin's session for this run. */
export interface PluginCommand {
  name: string;
  /** Argument hint shown in /help. */
  args?: string;
  description: string;
  /** Fixed values the argument can take, suggested as the user types. */
  choices?(): CommandChoice[];
  run(session: PluginSession, host: PluginCommandHost, args: string[]): Promise<void> | void;
}

/** A plugin, handed to the host by whoever starts it (the `@co-reiner/reiner` package bundles its plugins). */
export interface ReinerPlugin {
  id: string;
  /** Its commands, listed with the host's global ones. A name the host already has is not taken. */
  commands?: PluginCommand[];
  /** Its state for a session; nothing should start until a method needs it. */
  start(ctx: PluginContext): PluginSession;
  /**
   * Its settings, for `reiner init` to write into a new project's config (each with a comment, only where
   * missing): the block they go in (`mcp`) and the values, taken from `config` (global merged over project)
   * so writing them changes nothing.
   */
  defaults?(config: Record<string, unknown>): { block: string; settings: ConfigDefault[] };
}
