/**
 * @file What Reiner's own tools are, in words: the tool format and the search tools as the instructions put
 * them to the model, and each tool with a line about it for `/tools`.
 * @see {@link ../../../../docs/architecture/tool-protocol.md | Tool protocol}
 */

import type { ToolCall } from './protocol.ts';

/**
 * The paragraph that teaches a model the call format, for a harness's instructions. Its wording is the one
 * Copilot accepted: it describes when a call helps and what one looks like, in the user's voice, with the
 * short form of a call (`name` and `arguments`).
 */
export const TOOL_FORMAT_TEXT =
  'When a project file or archive is missing, or a search of my project would help, request it with a tool call. A tool call is a reply that contains only one code block labelled `reiner-tool`, holding one JSON object with a name and its arguments, for example `{"name":"grep","arguments":{"pattern":"TODO","glob":"*.ts"}}`. The result comes back in my next message as one line of JSON with an `output` field.';

/** What a model is told about the search tools, which any harness can offer (run.ts answers them). */
export const SEARCH_TOOLS_TEXT = [
  '- `list_files`, optionally with `page`: lists every project file, names only. A large project comes in pages.',
  '- `list_folders`, optionally with `path` (a folder; the project root by default) and `depth` (1 by default): lists the folders below it, each with how many files it holds.',
  '- `glob` with `pattern`: lists project files.',
  '- `grep` with `pattern`, and optionally `glob` and `ignoreCase`: returns matching lines as `path:line: text`.',
  '- Files outside the project, and files git ignores, are not listed or sent.',
];

/** Reiner's own tools with what each does, for `/tools`. */
export const BUILTIN_TOOLS: { name: ToolCall['tool']; detail: string }[] = [
  { name: 'share_files', detail: 'send files the chat has seen again' },
  { name: 'share_project', detail: 'send the whole project (asks first)' },
  { name: 'share_folder', detail: 'send one folder in a pack (asks first)' },
  { name: 'list_files', detail: 'list every project file, names only' },
  { name: 'list_folders', detail: 'list project folders from a start folder, to a depth' },
  { name: 'glob', detail: 'list project files by pattern' },
  { name: 'grep', detail: 'search project files' },
  { name: 'run_task', detail: "run one of the project's tasks (asks first)" },
];
