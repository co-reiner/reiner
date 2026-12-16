# Tool protocol

Status: **Built** for the first four tools: `share_files`, `share_project`, `glob` and `grep`
([file-exchange.md](file-exchange.md#tools)). The call and result format is now the function-call
shape ([below](#call-format-built)). The rest of the tool set, the tool registry and the
permission system are **Proposed** ([plan.md](../plan.md)).

The harness model cannot call our tools natively. Instead it writes tool calls as **text** in a fixed
format, Reiner parses them out of the reply, runs them, and sends back results as the next user message.
The code is `packages/core/src/tools/protocol.ts` (parsing, and the text that teaches the format) and
`packages/core/src/tools/run.ts` (answering the search tools).

## Design goals

- **Easy for the model to produce** inside a normal chat reply, without the harness mangling it.
- **Survives the harness renderer.** Harnesses render markdown and we read the rendered reply from the page
  (never from network traffic). Fenced code blocks survive rendering well and often have a copy button.
- **Easy to parse tolerantly.** A malformed call gets a short corrective message, not a crash.
- **Small.** The protocol text has to fit in the harness's custom instruction setting, which may have a
  character limit.

## Call format (built)

The model's whole reply is one fenced block tagged `reiner-tool` that holds one JSON object: a function
call, in the shape of OpenAI's `function_call` item.

````
```reiner-tool
{"type":"function_call","call_id":"call_1","name":"grep","arguments":{"pattern":"TODO","glob":"*.ts"}}
```
````

| Field | Meaning |
| --- | --- |
| `type` | Always `"function_call"`. |
| `call_id` | The model's own id for the call; Reiner's answer repeats it. Optional: without one, Reiner numbers the calls in a reply `call_1`, `call_2`, … |
| `name` | The tool: `share_files`, `share_project`, `glob` or `grep`. |
| `arguments` | The tool's arguments as a JSON object. A JSON **string** holding that object is read too, since that is how the API itself carries them. |

**Why this shape.** The first harness, Microsoft 365 Copilot, offers models of the GPT-5.6
family. Those models are trained to call functions through OpenAI's Responses API, where a call is an
item with `type: "function_call"`, a `call_id`, a `name` and `arguments`, and its answer is an item with
`type: "function_call_output"`, the same `call_id` and an `output` string
([OpenAI function calling guide](https://developers.openai.com/api/docs/guides/function-calling)). Reiner
cannot use that API (we puppet the page, we never call the vendor), but it can ask for the same shape as
text, so the model writes and reads something it already knows. Before this date a call was
`{"tool":"grep","pattern":"TODO"}`, a shape of our own.

What the parser allows for:

- **The tag may not survive the harness's page.** A page can relabel code blocks with its own guessed
  language. So a reply that is nothing but one code block holding a JSON object with a `name` and
  `arguments` also counts as a call; a JSON example inside a normal answer never does.
  (Seen in Copilot: [module.md](../../packages/harness-ms/docs/module.md#page-lessons).)
- **Calls a reply only suggests are offered, never run on their own.** A reply that makes no call but holds
  blocks that look like calls to tools Reiner or a plugin answers (a question with alternatives: "send
  this; if the file does not exist, send that") shows them as a tick list: "Copilot suggested 2 tool calls
  but did not make them. Run the ticked ones?" (`cli/src/tui/suggested.ts`). One suggestion starts ticked;
  several start unticked, since they are usually alternatives; Esc runs none. What is ticked is answered
  as if the model had called it, and turned-off tools are still refused. A block naming no known tool is
  an example and is left alone. **Why:** with the tag lost and text around the blocks, such a reply
  stopped the turn, and the user had to type the call back.
- **Several calls in one reply** are several `reiner-tool` blocks, one object each. They are all answered
  in one message. (The API calls this parallel function calling.)
- **Only `name` and `arguments` are needed.** `type` and `call_id` may be left out, and the text the
  model is given shows that short form: `{"name":"grep","arguments":{"pattern":"TODO"}}`. Fewer fields
  mean fewer ways to get a call wrong, and plainer text in the harness's custom instructions
  ([packs.md](../../packages/exchange-packs/docs/packs.md#instructions-and-sections)).
- **No other shape is read.** The first built shape, `{"tool":"grep","pattern":"TODO"}`, is reported
  back as not being a function call (it was dropped). Run `/instructions sync` to save the current
  text.
- **Every call is untrusted input.** The arguments are checked with the tool's zod schema; a block that
  does not parse, names an unknown tool or fails its schema is reported back to the model.

## Who answers a call

- **`glob` and `grep` are core's.** They only read what the share rules allow, so any harness can have
  them: `answerSearchCall` in `core/src/tools/run.ts`.
- **`run_task` is the host's.** Whoever answers a reply's calls passes it to the host
  (`ToolRunOptions.runTask`), which owns the project's config and the y/N ([below](#project-tasks)).
- **A plugin's tools (an MCP server's, `<server>__<tool>`) are the host's** too, through
  `ToolRunOptions.callExternal`: the host passes each call to the plugin that names it
  ([plugins.md](plugins.md), [below](#external-tools-mcp)).
- **`share_files` and `share_project` are an exchange's.** They send files, and how files are sent is the
  harness's business ([file-exchange.md](file-exchange.md)).
- A harness with an exchange has it answer every call in a reply (`ProjectExchange.runTools`); the pack
  exchange uses core for the two search tools. A harness without one still gets `glob` and `grep`: the
  host calls core's `runSearchTools`, which also tells the model that the file tools are not available.
- The text that teaches the format (`TOOL_FORMAT_TEXT`) and the search tools (`SEARCH_TOOLS_TEXT`) is
  core's too. The pack exchange puts it in its `tools` section; a harness without packs that wants tools
  puts it in its own instructions.

A registry that tools are added to, with permissions, is still proposed ([plan.md](../plan.md)).

## Project tasks

Built. `run_task` lets the model ask for one of the project's checks by name:
`{"name":"run_task","arguments":{"name":"test"}}`. The names and their commands are the user's, in the
project's `tasks` ([project-config.md](project-config.md#tasks)); the call carries no command, and any
other argument is dropped.

- **The answer** is the task's summary and the end of its output:
  `test: failed (exit code 1) in 12.3 s`, then the last lines. An unknown name gets the list of names; a
  "no" from the user gets "the user declined".
- **Asking.** y/N the first time a task is asked for in a session, and again after an applied patch
  touched a build manifest or a script. The question shows the command.
- **The same tasks run after an apply**, without the model asking, when marked `afterApply`. A failing
  one is sent to the model only if the user says yes; then its output goes as the next prompt, and the
  usual reply handling follows.
- **How the model learns of it.** Not from the saved instructions: once per chat, the prompt gets a line
  naming the project's tasks and the call. So adding or renaming a task needs no `/instructions sync`,
  and the wording Copilot accepted for the instructions stays as it is.
- **Where the code is.** `core/src/tools/tasks.ts` runs a task with its limits; `cli/src/tui/checks.ts`
  holds the questions, the session's approvals and the after-apply run.

Why names and not commands: everything a model writes is untrusted. With a free command, one poisoned
file and one tired "y" would be enough. With names, the worst a model can do is run your own tests.

## External tools (MCP)

Built, as a plugin: `@co-reiner/mcp` ([plugins.md](plugins.md)), which the `@co-reiner/reiner` package hands
to the CLI; the CLI itself has no MCP code. Not yet: MCP tools in `reiner -p` ([plan.md](../plan.md)).

Besides its own tools, Reiner can offer the tools of MCP servers the user configures
([project-config.md](project-config.md#mcp-servers)), Figma's desktop server first. The model calls one
like any other tool, in the same function-call shape, under the name `<server>__<tool>`:
`{"name":"figma__get_metadata","arguments":{"nodeId":"1:2"}}`.

- **Who answers.** The MCP plugin, through the host: every exchange passes such calls to
  `ToolRunOptions.callExternal` (`answerExternalCalls` in `core/src/tools/external.ts`), and the host passes
  them to the plugin that names the tool. Without the hook, or without the plugin, the model is told the tool
  is not available.
- **Parsing.** `extractToolCalls(markdown, names)` reads a call to one of the names the host gives as an
  external call. The `__` keeps those names apart from Reiner's own tools, which always win. The arguments
  are passed on as given (up to 20,000 characters of JSON): the server checks them against its own schema,
  and its error goes back to the model. A `reason`, which Reiner's own tools take, is dropped unless the
  tool has one.
- **Results.** Text as it is, up to 20,000 characters. A longer result goes in numbered parts
  (`mcp/src/plugin/parts.ts`): the first part is headed "Partial result of <tool>: part 1 of 3 (characters
  1–20,000 of 57,544)", tells the model to read the remaining parts before deciding and not to call another
  tool for the same data, and ends with the exact call for the next part,
  `{"name":"reiner__result_part","arguments":{"id":"r1","part":2}}`. Reiner keeps the last 10 long results
  for the session; fetching a part calls no server. **Why:** a bare "[cut: 37544 more characters. Ask for a
  smaller part.]" read as a dead end, and Copilot went to another MCP server instead.

  **Or uploaded whole.** Before splitting, when the harness takes uploads now (`ProjectExchange.uploads`:
  Copilot unless files go quoted in the messages), Reiner asks: "<tool>'s result is 57,544 characters,
  more than one answer carries (20,000). Upload it to Copilot as <tool>-result.txt instead of sending it
  in 3 parts? (y/N · a always)". A yes saves the whole result under `.reiner/mcp/results/` and sends it as
  that file, with an answer that says it is complete; `a` does the same for that tool's long results for
  the rest of the session without asking; no gets the parts (`mcp/src/plugin/upload.ts`). **Why:** with
  parts, Copilot struggled to put a Confluence page back together and tried to download it from
  Confluence instead; a file in its sandbox reads whole.

  The answer says where the result is and what it holds, not just that a file is attached: "The result
  of <tool> (57,544 characters, complete) is not in this message: it is in the file <tool>-result.txt,
  uploaded with this message. Open that uploaded file with your code or file tools and read it there."
  Then what the file holds (`mcp/src/plugin/describe.ts`): JSON with its top-level keys and the path of
  its longest text, whether that reads as Markdown or HTML ("The main text is the string at
  data.body.value (55,210 characters, Markdown)"), or plain text with its line count. Last, what not to
  do: it is not a project file, so no `share_files` or `list_files`, and no new download from its source.
  **Why:** told only that the result was "attached", Copilot went for `share_files` and talked of
  downloading from SharePoint; once told the file's name it found it in its sandbox and parsed the JSON. An image (a
  Figma screenshot) is saved and goes with the answer message as an attachment; a harness that cannot
  upload gets a line saying it was left out. Several images can pass the harness's limit on files per
  message; the answer then goes in parts ([messages in parts](#messages-in-parts)). A tool error (`isError`) goes back as `error: …`, so the
  model can try again (Figma answers "Nothing is selected" without a `nodeId`).
- **Servers.** The plugin starts them before the first prompt that needs them
  (`mcp/src/plugin/session.ts`), and closes them on quit; `/mcp` lists them with their tools, and `/mcp reload` restarts them from the
  config. Each one is connected and its tools listed. One that fails to connect is
  reported and left out; the others work. A started process's error output is kept, never printed, so it
  cannot break the TUI.
- **Teaching the model.** As with tasks, not in the saved instructions, so adding or removing a server
  needs no `/instructions sync`: once per chat the prompt gets a line naming the tools. By default it
  gives the names only, and the model guesses from a name or looks a tool up with
  `reiner__describe_tool` (`{"name":"reiner__describe_tool","arguments":{"name":"figma__get_metadata"}}`),
  which answers with the tool's description (up to 2,000 characters) and each argument's type, allowed
  values and description. A wrong guess costs little: the server's error goes back, and the model can
  look the tool up then. `"toolDetail": "arguments"` (or `/mcp detail arguments`) adds the argument
  names to the line, optional ones marked `?` (`figma__get_metadata(nodeId?, …)`), names only past
  1,500 characters. The descriptions never go in the line (Figma's run to 1,300 characters each).
  **Why names by default:** the line goes into the chat once for every chat, and most chats
  call few of the tools; a name like `get_screenshot` says enough to try. The lookup needs no y/N: it only
  reads what the server listed. The server name `reiner` is reserved for it.
- **Choosing.** `/mcp tools` shows the servers and their tools as a tree to tick. What is unticked is
  not offered from the next prompt on: a tool goes into its server's `off` list, a server with nothing
  ticked is turned off (`enabled: false`) and the servers restart. Each chat is told the new list on its
  next prompt; a call to a tool turned off is answered as not available and never reaches its server.
  **Why:** fewer tools mean a shorter line and fewer wrong calls, and a server that is not
  needed for a while need not run.
- **Asking.** A read-only tool (`readOnlyHint`) is asked about the first time it is used in a session,
  unless the server's `allow` names it. A tool that may change things is asked about every time, whatever
  `allow` says. The question names the server, the tool and its arguments (`mcp/src/plugin/tools.ts`), up
  to 2,000 characters of them, and says how many more there are. `/mcp reload` forgets what was agreed
  to: a server of the same name may now be another command.
- **What a server may name.** A tool or argument name goes into the prompt, so only plain ones are taken
  (letters, digits, `_`, `-`, `.`, 64 characters at most); others are left out and counted in `/mcp`. A
  tool list is read for 50 pages at most.
- **A broken `mcp` block** in the config is reported once and no MCP tool is offered until it is mended;
  the chat goes on without them.

**Why this is not reverse-engineering.** The motto is about the harness: Copilot is still
only driven through its page. An MCP server is a tool the user chose to run, like `grep`, and MCP is the
way it is meant to be called. Nothing is taken from the browser.

## Downloading files

Built. `reiner__download` (`packages/downloader`, a plugin bundled with Reiner; npm refuses the name `@co-reiner/download`, so the package is `@co-reiner/downloader`) saves a file from a URL into
the project folder, the one that holds `.reiner`: an article an MCP server exported as Word, a generated
report. It is not tied to any one service. The model gives `url` (http or https), `path` (relative to the
project) and, optionally, `headers`.

- **Where it may land:** the same rules as a model's change (`safeTarget`): inside the project, never
  `.git/` or `.reiner/`, no `..`, no links. A refused path is answered at once, without asking.
- **The user says yes first**, every time: the question shows the whole URL with its query, each header
  with its value (a long value is cut at 80 characters, with its length; a sign-in header such as
  `Authorization` or `Cookie` shows only its first 12) and where the file goes. **Why:** a URL or a header
  the model chose can carry project data out, and a download writes into the project, so the user sees
  everything that leaves the machine.
- **A file already there** is replaced only once the download is complete; the old one goes to the recycle
  bin. A failed download leaves nothing new behind. A `path` that is an existing folder is refused.
- **Redirects** are followed only within the same origin (scheme, host and port), five at most. One that
  leads elsewhere is not followed: the answer gives the new URL, and the model asks again, so the user is
  asked about that site too. **Why:** the yes was for one site, and a redirect could otherwise end on an
  address inside the user's network.
- Limits: 200 MB and 2 minutes. The answer says what was saved, its size and type.
- **A failure says why** (`downloader/src/errors.ts`). Node reports a network failure only as "fetch
  failed"; the answer gives its cause instead, in words and with its code: the host name not found
  (`ENOTFOUND`, often a site on an internal network), refused, timed out, a certificate not trusted on this
  machine (a company proxy). A server that refuses gives its status with what it means (401 asks for a
  sign-in, naming `WWW-Authenticate`; 404 may be an expired link), its content type and the first 1,500
  characters of its body, HTML without tags, which usually says why. **Why:** "Not downloaded: fetch
  failed" left the model nothing to act on.
- **Headers are passed as the model gives them.** The model has no sign-in of its own, so a link that needs
  the user's account (an export URL behind an Atlassian sign-in) only works when the service returned it
  signed, or with a header the model was given. Reiner never takes a token from an MCP server or the
  browser to add one ([the motto](../../../AGENTS.md#motto-we-puppet-harnesses)).

The plugin names the tool in the tools line once per chat, as the MCP plugin does ([plugins](plugins.md#the-contract)).

## Turning tools off

Built. `/tools` lists every tool the model may call: Reiner's own (`share_files`, `share_project`, `glob`,
`grep`, `run_task`) and each plugin's (MCP servers' tools, `reiner__download`, `voice__speak` while voice
mode is on), to tick. What is unticked is saved in the project's config as `tools.off` and takes effect
from the next reply. A call to a turned-off tool is not run: it is answered under the call's own id
(`ParsedTools.answered`, sent by every exchange through `earlyAnswers`) with "grep is turned off by the user
(/tools). Do without it, or ask the user to turn it on." (`cli/src/tui/tools-off.ts`), so the model gets an
answer for every call it made.
Plugins leave turned-off tools out of their tools lines (`toolsOff` in core), and Reiner's own answers
never point at a turned-off tool: a large project's list says to use `list_files` pages only when
`list_files` is on, and suggests `glob` only when `glob` is on (`HarnessContext.toolsOff`). Reiner's own tools are still
described in the custom instructions; the refusal covers them. `/mcp tools` stays the way to turn MCP
servers off, so they are not started at all.

## Result format (built)

Reiner answers in one plain user message, not in a code block: the facts line every Reiner message
starts with, then one `function_call_output` item per call, each on one line, then "Continue the task."

```
[Precise] project=myapp next-patch=003
{"type":"function_call_output","call_id":"call_1","output":"2 lines in 1 file match /TODO/ in *.ts:\nsrc/a.ts:4: // TODO tidy\nsrc/a.ts:9: // TODO test"}
Continue the task.
```

| Field | Meaning |
| --- | --- |
| `type` | Always `"function_call_output"`. |
| `call_id` | The id of the call this answers. A block that could not be read as a call at all is answered with `invalid_call`. |
| `output` | The result as text: what was attached, the matching paths or lines, or why the call was refused. Line breaks inside it are JSON-escaped. |

A pack that answers a call goes with the message as an attachment, as with any prompt; the `output` names
it. So does an image an MCP tool returns. A message with more files than the harness takes goes in parts
([below](#messages-in-parts)). At most `toolRounds` tool rounds follow one prompt (5 by default, 1 to 50,
`/rounds` sets it; [project-config.md](project-config.md#example-configjsonc)). The limit was a fixed 3
at first; a Figma session needs more, since the model often looks a tool up before calling it. It
stays a limit, so a model cannot loop on tool calls in a chat nobody is watching; `/continue` carries on.

Known cost: because `output` is a JSON string, quotes and backslashes in `grep` lines are escaped. The
live check (`pnpm live:tools`) has not been run since the change; if the model misreads escaped lines,
the output can go back to plain text under the item.

## Messages in parts

Built. A harness can take only so
many files with one message: Copilot takes at most three
([its file exchange](../../packages/harness-ms/docs/file-exchange.md#three-files-per-message)). A module
says so in `HarnessModule.maxAttachments`, and the host keeps to it for every message it sends, a typed
prompt or a tool answer: when a message has more files, it goes in parts.

- **Part 1** starts with what to expect: "This answer is too large for one message, so it comes in 3
  parts. Wait for part 3 before you continue, and reply to the parts before it only with "waiting"."
  It carries the first files.
- **The parts between** say "Part 2 of 3." and carry the next files.
- **The last part** says "Part 3 of 3, the last." and carries the rest of the files and the whole text
  of the answer (the facts line, the tool results, "Continue the task."), so the model reads the text
  with every file already in the chat.
- **Replies to the earlier parts are not read** for tool calls or changes. They are shown to the user,
  and a part that was stopped (Esc) stops the rest; the message is then not recorded as sent. Only the
  reply to the last part goes on as usual.
- **Where the code is.** `messageParts` in `core/src/parts.ts` makes the parts; `sendRound` in
  `cli/src/tui/send.ts` sends them.
- **Order.** The files keep their order: a pack first, then the images a tool returned.

Why the host and not each exchange: the limit is the harness's page, every exchange's message meets it,
and an MCP tool can add images to any of them. Why the text goes last: a model that reads the request
before its files arrive tends to answer at once, without them.

## Lessons from the live tests

- Results go back as a plain message, not a fenced block.
- Keep the instruction sections short (near 3,000 characters together), and have the harness module
  check that saving them worked by reading them back.
- Without an explicit "never ask in plain text", the model asks the user to re-send files in prose.
- How reliably the model writes valid calls is still to measure ([plan.md](../plan.md), Measurements).

## Tool set

| Tool | Arguments | Side effect | Permission | Status |
| --- | --- | --- | --- | --- |
| `share_files` | `paths` or `all`, `reason` | uploads files the chat has seen | none needed | built |
| `share_project` | `reason` | uploads a full pack | y/N each time | built |
| `share_folder` | `path`, `reason` | uploads one folder in a pack (asks to upload once where packs are not uploaded) | y/N each time | built |
| `list_files` | `page` | none | none needed | built |
| `list_folders` | `path`, `depth` | none | none needed | built |
| `glob` | `pattern` | none | none needed | built |
| `run_task` | `name` | runs one of the project's own commands | y/N the first time each session | built |
| `grep` | `pattern`, `glob`, `ignoreCase` | none | none needed | built |
| `read_file` | `path`, `offset`, `limit` | none | allow | proposed |
| `list_dir` | `path`, `depth` | none | allow | proposed |
| `write_file` | `path`, `content` | writes | ask | proposed |
| `edit_file` | `path`, `old`, `new` | writes | ask | proposed |
| `run_command` | `command`, `cwd`, `timeout` | anything | ask | proposed, and not planned next: `run_task` covers tests and linting without letting the model choose a command |
| `fetch_url` | `url` | network | ask | proposed |

`list_files` names every file the share rules allow, less the harness's `exclude`, the same list the
`messages` mode's `/pack` sends; `include` does not widen it. Up to 400 files come in one answer. A larger project is never listed cut
short: without `page`, the answer says how many files and pages there are and gives the call for page 1;
each page says which it is (`page 2 of 42, files 401–800 of 16,943`) and gives the call for the next
(`core/src/transfer/share.ts`, `projectFileList`).

`list_folders` names the folders below `path` (the project root by default), `depth` levels down (1 by
default, at most 10), each with how many files it holds, and how many files the start folder holds itself
(`core/src/tools/folders.ts`). The folders come from the files the share rules allow, so a folder git
ignores is never named. A start folder outside the project (absolute, or with `..`) is refused; more than
400 folders asks for a smaller depth or a deeper start.

`glob` and `grep` search only the files the share rules allow, adjusted per harness by `include` and
`exclude` in `.reiner/config.jsonc` ([project-config.md](project-config.md#search-include-and-exclude)).
A glob such as `src/**` narrows the folder; there is no separate `path` argument. A pattern from the model
may hold at most three `**`, and four `*` in any one name: each wildcard multiplies the work of testing a
path, and a pattern must not stall the TUI. Paths are relative to
the project root, and nothing outside it is listed or sent.

For the proposed write tools, JSON escaping of large file contents is error-prone for models. The API has
an answer for that too, a custom tool whose input is plain text rather than JSON; whether to ask for that
shape as text is open.

## Instruction text

The model learns the format from the `tools` section Reiner places in the harness's custom instructions
(or, for a chat that has not had them, the first prompt): one sentence with a call, then one line per
tool, all in plain text. The sentence and the search tools' lines are core's (`protocol.ts`); the pack
exchange adds the lines for its two tools (`exchange-packs/src/instructions.ts`).

Proposed: core renders it from a tool registry (names, one-line descriptions, zod argument schemas
compacted to a short signature), and modules decide where it goes and enforce the harness's size limit.

## Context and message limits (proposed)

- Results longer than a module-defined limit are truncated with a note telling the model how to page
  (`offset`/`limit`), or, for a harness that takes uploads, sent as a file in a pack.
- The session counts harness messages per chat. Near the limit it summarises and starts a fresh chat.
