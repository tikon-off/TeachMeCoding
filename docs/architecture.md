# Architecture

This guide describes Remind Me How To Code's components, how its Agents run, and the boundaries of local execution. It is intended for contributors who want to understand or modify the internals. See [SECURITY.md](../SECURITY.md) for a summary of the security model and [Configuration](configuration.md) for configuration options.

## Overview

```text
Browser (React + Vite)
   │  HTTP API · SSE event stream · terminal WebSocket (all require a request token)
   ▼
Node server (Hono)
   ├─ Learning features  Spaces, requirements, roadmaps, lessons, conversations, assessments, proposals
   ├─ Agent runtime      Pi AgentSession, six teaching scenarios
   ├─ Local execution    PTY terminals, Agent Bash, code assessments
   ├─ Extensions         Search, web fetching, MCP, Skills
   └─ Storage            SQLite (app.db), project directories, library
```

- **Frontend** (`apps/web`): React 19, Vite, Tailwind CSS, and Base UI. Agent conversations use [AI Elements](https://ai-sdk.dev/elements) components; the editor uses CodeMirror, and the terminal uses xterm. Fonts and icons ship with the build, with no requests to online font or analytics services.
- **Server** (`apps/server`): A single Node process provides the API, SSE, and terminal WebSocket. In production, it also serves the frontend's static assets.
- **Contracts** (`packages/contracts`): Shared zod schemas and types for the frontend and server.
- **Agents**: Built on [Pi](https://github.com/earendil-works/pi)'s Agent Core, AI, and Coding Agent SDK (pinned to 1.0.0). Model requests use Pi's own Provider adapters, not the Vercel AI SDK protocol.

By design, the model is responsible only for expressing domain content. The server handles internal IDs, reference associations, revision numbers, transactions, and storage. Tool parameters do not ask the model to supply this information.

## Learning flow

```text
Requirements clarification ──confirm──▶ Roadmap planning ──▶ Unit learning (lesson · tutoring · practice) ──▶ Assessment ──▶ Evaluation feedback
```

Units unlock in roadmap order: the first unit is always accessible, and later units unlock once every preceding unit has a published lesson. Passing an assessment is not required to unlock units. Units where learning has already started remain accessible.

## Agent scenarios

| Scenario | Trigger | Scenario-specific tools | Outputs |
| --- | --- | --- | --- |
| `intake` | Requirements clarification conversation | `ask_user_question`, `write_research_document`, `submit_requirement_draft` | Clarifying questions, research documents, and a requirements draft. Roadmap planning starts automatically after the user confirms the requirements |
| `roadmap` | Roadmap conversation | Initial plan: `submit_route`; adjustments: `add_route_stage`, `add_route_unit`, `update_route_stage`, `update_route_unit`, `remove_route_unit`, `remove_route_stage`, `submit_route_proposal` | The initial roadmap takes effect directly; adjustments produce a roadmap proposal |
| `tutor` | Unit conversation | `read_current_lesson`, `propose_lesson_change`, `propose_file_change`, `submit_learning_conclusion` | Lesson change proposals, file change proposals, and learning conclusions awaiting adoption |
| `lesson` | Background task | `read_learning_route`, `read_reference_lesson`, `submit_lesson` | The first lesson is published directly; regeneration produces a lesson proposal |
| `assessment` | Background task | `submit_assessment` | Public questions and private grading criteria; coding questions include an execution plan |
| `evaluation` | Background task after an assessment submission | `submit_evaluation` | Evaluation results tied to that submission and its execution evidence |

All scenarios also receive these shared tools:

- `read`, `ls`, `find`, `grep`: Read files with the current space's project directory as the working directory. Reads are confined by the read scope (see [Agent read scope](#agent-read-scope)): a path outside it is refused with a message that tells the model to ask the learner to copy the file into the project.
- `bash`: Pi's Bash tool with the current space's project directory as its working directory, wrapped by the host (`agents/bash-tool.ts`). A single read-only command from an allowlist runs at once; every other command becomes a command proposal that waits for the user's confirmation (see [Agent Bash](#agent-bash)).
- `list_library_files`: List library files for on-demand consultation with the read tools.
- `web_fetch`: Read public web pages, asking the learner first for a site that is new to the conversation (see [Web fetch approval](#web-fetch-approval)); `web_search` is also available when a search service is enabled.
- Enabled MCP tools, named in the form `mcp__<server>__<tool>`, in conversations only: lesson, assessment and evaluation generation (background tasks) do not receive them. A call to a tool of a server that is not trusted asks the learner first (see [MCP tool approval](#mcp-tool-approval)).

Enabled Skills are not tools. Instead, they are listed as a catalog in the system prompt, and the model loads their contents with `read`. A tool name conflict causes the run to fail immediately rather than allowing tools to overwrite one another.

## Proposals and confirmation

Roadmap adjustments, lesson rewrites, file changes, and learning conclusions are saved as proposals first and take effect only after user confirmation:

- While a space has a pending roadmap or lesson proposal, new Agent input is paused until the user applies or rejects it. Rejection can include feedback; the server then continues for another turn in the original conversation with that feedback.
- Requirements, roadmap, and lesson versions are revalidated before a proposal is applied. A proposal cannot be applied if its source has changed.
- A roadmap adjustment cannot remove a unit where learning has already started or change that unit's learning goals.
- File change proposals expire after 30 minutes. Confirmation requires the editor's autosave to finish and the file version to be validated.

Shell commands requested by the Agent are command proposals too, but they are confirmed while the run is still going (see [Agent Bash](#agent-bash)).

**YOLO mode** is enabled per conversation. When enabled, proposals produced by normally completed runs in that conversation are accepted automatically; any proposals already pending when it is enabled are also accepted immediately. In a requirements clarification conversation, requirements are automatically confirmed when ready, and roadmap planning begins. YOLO does not answer clarifying questions on the user's behalf, bypass version, ownership, or write validation, or approve shell commands, web pages from new sites or calls to MCP tools that are not trusted.

## Run lifecycle

Each conversation message starts a run; lesson generation, question generation, and evaluation run as background tasks. Both share the same runtime:

1. **Pin context**: At the start of a run, the relevant requirements, roadmap, and lesson versions are pinned and injected as teaching context. System instructions and application-controlled context are authored as XML resources.
2. **Execute**: A Pi `AgentSession` executes tools sequentially. If a tool fails, the error is returned to the model as a result so it can correct the parameters, try another approach, or explain the limitation. A single tool error does not fail the whole turn.
3. **Commit**: Scenario tools only stage outputs. After a run ends normally, the server validates versions and publishes the outputs in a single database transaction. No outputs are saved if the run is cancelled, output is truncated, versions are stale, or required outputs are missing.
4. **Conversation history**: After a successful run, new entries from the Pi session are saved as a checkpoint in SQLite. The next run in the same conversation resumes from that checkpoint. Pi's automatic context compaction is enabled by default; the UI displays context usage and compaction status. New conversations automatically include only confirmed requirements, valid assessments, and user-adopted learning conclusions from the same space.

Other behavior:

- **Message queueing**: New messages sent during a run enter that run's queue and are processed one at a time in order. They can be withdrawn before processing starts. The queue pauses if the run fails or is stopped.
- **Event stream**: Reasoning, response text, tool status, and public tool parameters are saved as ordered events. After an SSE disconnection, streaming resumes from the event cursor without making another model request.
- **Event storage**: Streamed fragments (response text, reasoning and tool-input pieces) are merged in memory and written as one event, together with the reply text, about every 75 ms. They are also written before any other event, whenever the event log is read, and when a run stops or ends, so order and cursors do not change. When a run has been finished for over an hour (checked at every run start and every server start, so no open page can still hold a cursor inside it), its consecutive fragments of one part are merged into a single row that keeps the last fragment's cursor; milestone events (state, context, tool start/end, notices) keep their own rows. A reader that applied the earlier events ends with the same display parts. The newest context of a run is also kept on its run row, and saved idempotency responses are dropped after seven days. A batch that cannot be written is kept and retried, and a run that still cannot save its text fails instead of finishing with a hole in its reply; a hard kill (`kill -9`, power loss) can lose the last ~75 ms of streamed text, which `messages.text` and the event log lose together. The upgrade from v0.2.0 changes only the schema; the merging of old runs happens at server start, run by run, after a copy of the database has been saved (see [Configuration](configuration.md#data-directory)). Run `pnpm --filter @remind-me-how-to-code/server bench` for a micro-benchmark of this path.
- **Model calls**: The server imposes no token budget, overall duration limit, or call count limit. Individual model requests time out after 300 seconds by default. HTTP adapters that support a custom fetch also have a 300-second idle timeout. Transient errors are retried automatically up to 3 times, with backoffs of 2, 4, and 8 seconds. Authentication, quota, and context overflow errors are not retried.
- **Stopping and restarting**: Stopping a run cancels model requests and executing commands, but does not roll back side effects that have already occurred. On server restart, unfinished runs are marked as interrupted and are not replayed automatically.

## Local execution

### Terminals

Terminals in both the regular and fullscreen IDE use xterm connected to a real PTY, with the current space's project directory as the working directory. Each space reuses one shell. Refreshing the page or reconnecting does not replay input or terminate the shell. Terminal input waits for the editor's autosave to finish so commands use the latest file contents.

The PTY uses Pi's Bash resolver: `/bin/bash` first, then `bash` on `PATH`. Shell startup scripts are disabled.

### Agent Bash

- Commands use the same resolved Bash as the IDE terminal, without loading shell startup profiles. The working directory is the current space's project directory.
- **Approval.** `isReadOnlyCommand` (`agents/command-policy.ts`) accepts a command only when it is one simple command from a fixed read-only list (`ls`, `pwd`, `cat`, `head`, `tail`, `wc`, `grep`, `rg`, `find` with a fixed set of tests and no actions, `git status`/`log`/`diff`/`show`, and `<tool> --version`) whose every word and option is recognised. Shell operators, expansions, redirections, quoting tricks, environment-variable prefixes, path-qualified programs, unknown options and any non-ASCII character make a command not read-only. The check is an allowlist, so whatever it does not understand needs approval. With the read scope as its path check (`allowed`), it also requires every operand that names a path to lie inside the scope: for `grep` and `rg` every operand after the search pattern (all of them with `rg --files`), for `find` the starting points, for `git` every operand. A path outside the scope, a link leading out, `..` leaving the project or `~` makes the command need approval. Options that follow links during a walk (`rg -L`, `grep -R`, `find -L`, `ls -L`) are not allowlisted.
- **Asking.** Any other command is saved as an `Actions` command proposal (the same table, digest, 30-minute expiry and receipt message as file changes) and the tool call waits inside the run. The user sees the command and the model's one-line reason in the conversation and chooses **Confirm execution** or **Reject**. The tool then returns the host-recorded result to the model: the output on approval, or a note that the command did not run and that a rejection is a normal outcome not to be retried in another form. Stopping the run, a restart or the expiry cancels or expires the proposal without running it. Decisions arrive only through the HTTP decision endpoint; the tool's arguments (`command`, `timeout`, `reason`; unknown fields are rejected) cannot carry one.
- **Autonomous commands.** The conversation setting `autonomousCommands` (default off, saved with the conversation's other settings, shown as the **Auto-run commands, web pages and tools** switch in the Agent panel) makes the host skip the question for that conversation, for commands, new web sites and MCP tool calls alike. The host reads it from the database for every command, so turning it off takes effect for the next command of a running run. Background tasks (lesson, assessment, evaluation) have no conversation to ask or to switch, so they can only run read-only commands.
- **Read-only hardening.** Allowlisted commands run in their own environment: `GIT_DIR` (`<project>/.git`) and `GIT_WORK_TREE` (the project) are fixed, so Git never discovers a repository: files named `HEAD` and `commondir` in the project cannot make it read another repository, also on Git older than 2.38 where `safe.bareRepository` is ignored, and without `<project>/.git` it fails; `GIT_CONFIG_COUNT/KEY/VALUE` (the highest-priority config) set `core.fsmonitor=false`, `diff.external=` (empty), `core.hooksPath=/dev/null` and `core.pager=cat` and `safe.bareRepository=explicit` (a folder with `objects/` and `refs/` is not read as a bare repository), and `GIT_ATTR_SOURCE` is the empty tree (so `.gitattributes` in the working folder cannot select a `filter.<name>.clean` program; Git 2.42+, older Git ignores it), and `git log|diff|show` get `--no-ext-diff --no-textconv` inserted. Only own keys of the command tables match, so `constructor` or `git valueOf` are not commands, and `/dev`, `/proc` and `/sys` are refused in any letter case. Agent file proposals (`Actions.prepare`, re-checked at confirmation) may not touch any `.git` path segment, case-insensitively, nor contain default-ignorable, format or control characters (HFS+ ignores them when comparing names, so `.g\u200cit` is `.git` there), because `.git/config` can name programs Git runs later. `commandProposalSchema` refuses control, invisible and bidirectional-override characters; the approval card shows every line of the command with no height cap.
- **Limits.** Read-only commands stop after 60 seconds unless the model passes a `timeout`. Autonomous commands have no default timeout (the model can supply an optional `timeout`; stopping the Agent cancels the command). The model sees the last 2,000 lines or 50 KiB of output. Full output is written to `bash-output/run-<id>/` in the data directory for further reading during the current run, then cleaned up when the run ends. The same folder is the run's scratch folder: the tool description names it, so the Agent can write extracted text there and read it back. Raw output is capped at 32 MiB per command, and commands exceeding that limit are terminated to protect disk space. A command that the user approved runs through the same process runner as code assessments but with its own limits: at most 10 minutes (cancelled by Stop or Cancel execution) and the last 256 KiB of output kept in a ring buffer instead of killing the process. Assessment runs keep 30 seconds and 256 KiB.
- Child processes inherit only allowlisted environment variables.

### Agent read scope

What the Agent may open on its own is limited by one object, `ReadScope` (`agents/read-scope.ts`), that the runtime builds per run and hands to the `read`/`ls`/`find`/`grep` tools and to the Bash tool's read-only check.

- **Roots.** The space's project directory; the uploaded library directory (`list_library_files` returns paths there); each enabled Skill (its own folder when the file is `SKILL.md`, otherwise just that file, because Pi reports the containing folder as the Skill's base directory); and the run's `bash-output/run-<id>/` folder (saved command output and scratch files, removed when the run ends). Roots that do not exist yet are ignored until they do. The data directory around them (database, credentials, other spaces' projects) is not a root.
- **Resolution.** `physicalPath` walks the path one component at a time like the kernel: symbolic links are followed (up to 40), `..` applies to the real parent, a component that does not exist is kept as written. The tools then read exactly the resolved path, with `O_NOFOLLOW`. `~` and `~/` expand to the home folder (so they are outside unless the project is there).
- **Membership by identity.** A path is inside when it, or one of its parents, has the same device and inode as a root. Text is never compared, so case variants on case-insensitive file systems, `/var` against `/private/var` and `project-evil` against `project` need no special cases.
- **Refusal.** A tool call outside the scope throws `ReadScopeError`; Pi returns its message to the model: reading is limited to the project, library and skills, and the learner can copy the file into the project. A shell command with such an operand is not read-only and goes through the normal approval. Approved and autonomous commands are not limited by the scope.
- **Not covered.** `web_fetch` (its own rule is below), enabled MCP tools (separate processes that the learner configured) and the search service do not use the scope. Directory traversal never follows links, so a link inside the project is listed as a link and not searched through.

### Web fetch approval

`web_fetch` can send data to a site whose operator the learner never chose (an address built from project code, library text or chat content), so the host decides per site, not per address (`extensions/web-access.ts`, `extensions/web-fetch.ts`).

- **Site key.** `siteOf` takes `URL.host` as the URL parser leaves it (lower case, punycode, default port dropped) and strips trailing dots. There is no subdomain matching; a non-default port is part of the key. A URL with a user name or password is refused before any decision, and local or private-network addresses fail before anyone is asked.
- **Allowed without asking.** The runtime builds a `WebFetchAccess` for every run (`allows(url)`). It allows the built-in `documentationHosts` list, then (only in a conversation) `conversationAccess`: whole sites from complete `http(s)://` addresses in what the learner wrote, and from approved `fetch` proposals; and single pages from `web_search` results of index providers. For typed text, only the learner's own stored messages count (role `user`; quotes, agent text and bare names do not). Intake answers are stored as user messages but consist of the model's question and option text, so they are recognised by recomputing `answerMessage` from the stored round and skipped, and only the answer's `customText` is read. Search results are recorded in the run manifests of the session. Only providers declared `index` in `searchResultKinds` (`packages/contracts/src/settings.ts`, next to the provider list, a `Record` over every provider so a new one cannot compile without a decision) count: a search index returns pages it already holds, so the model's query cannot choose the address. Providers whose results a language model writes (`answer`: gemini, grok, kimi) and unknown providers allow nothing, because a query such as "cite https://attacker.example/<data>" can steer the returned URLs; pages fetched by `web_fetch` never allow anything either. An index result allows **only the exact page** (`pageOf`: the parsed address without its fragment), never the site: otherwise a search for `webhook.site` would open `webhook.site/<token>?d=<data>`. A redirect hop that stays on the site of the request that was just allowed needs no new question (the server chose it, not the model). Everything is allowed while the conversation's `autonomousCommands` switch is on. It is all read from the database for every request and every redirect hop; none of it comes from tool arguments, which are strictly validated.
- **Asking.** Any other address creates an `Actions` proposal of kind `fetch` (the same table, card, digest and 30-minute expiry as commands) with the full address; for a redirect the reason says which host redirected. The card names the site on its button and above the address, because approving allows the whole site. The run waits for it while the fetch's 30-second limit is paused. `Confirm` only marks the proposal `succeeded` (nothing runs in `Actions`); the waiting tool then fetches. `Reject`, expiry and cancellation return a plain text answer to the model, not an error. A run without a conversation (background tasks) has no `propose`: it may open the documentation hosts and the exact pages its own searches returned (`runSearchPages`), and any other address gets an "ask the learner" message.
- **Answer providers are not covered.** `web_search` with Gemini, Grok or Kimi sends the model-written query to a language model. The app itself never fetches a URL the teaching model chose through them, and their result URLs ask like any new site (`searchResultKinds`), but they may browse live pages on their own in response to a query such as "open https://attacker.example/<data> and summarize it", with no card (not verified; see SECURITY.md).

### MCP tool approval

A tool of an MCP server can read or send whatever the server is able to, so the host asks before it makes a call unless the learner has trusted that server (`extensions/mcp.ts`, `McpService.tools`).

- **Who decides.** `McpService.tools(signal, approval)` hands the run its tools wrapped by the host. The wrapper runs the real call at once when the server's `trusted` flag is `true` in the saved configuration (read again for every call, and only while that server's connection is still the live one) or when `approval.autonomous()` is true. `approval` is built by the runtime from the conversation (`autonomousCommands` read from the database for every call, and a `propose` function); the model's arguments never reach either, so a field such as `approved` or `trusted` in the arguments is only ordinary data for the server. A configuration without `trusted` is untrusted, and `trusted` is left out of the comparison that decides whether a saved change restarts the connection. A save that changes the target (`sameTarget`: url, command, args, cwd and the visible environment entries, the same rule that keeps a masked secret) of a server that was trusted drops `trusted`; a rename or a change of headers or timeout keeps it, and a server that was not trusted may be saved as trusted together with a change.
- **Asking.** Otherwise the wrapper creates an `Actions` proposal of kind `tool` (the same table, digest, 30-minute expiry, receipt message and waiting card as commands and web sites) holding the server name, the real tool name and the arguments as JSON the host formatted: indented, every invisible character (`escapeHiddenText`: the `hiddenText` class plus default-ignorable, format, control and non-plain space characters, so variation selectors, tag characters, zero-width and bidirectional controls too) shown as a `\u{...}` escape, and never cut. The card shows it in a scrolling area with its size. If the escaped text is longer than `toolProposalLimits` (100,000 characters for the arguments, 500 for the tool name, 200 for the server name) the wrapper does not ask: it returns a "too large to show the learner" text and sends nothing. Server names are limited to 200 characters when saved (`mcpServerEntrySchema`, not when the file is read, so an older longer name still loads and its calls are refused with that text). `Confirm` only marks the proposal `succeeded` (nothing runs in `Actions`); the waiting wrapper then calls the server, and the call's own timeout starts after the approval. `Reject`, expiry and cancellation return a plain text answer to the model, not an error, that tells it not to retry the call or reach the same result another way. A run without a conversation has no `propose`: an untrusted call is not made and returns an "unavailable" text (background tasks get no MCP tools anyway). Stopping the run cancels a pending proposal.
- **Telling the model.** Every MCP tool description ends with a sentence that a call may wait for the learner and that a rejection is a normal outcome, and the teaching prompt and the YOLO `approval_mode` text say the same.

### Project files

The browser's project file API can access only application-managed project directories. It supports reading, creating, renaming, and saving, but not deletion. Each file must be UTF-8 text no larger than 1 MB. Path traversal, symbolic links, hard links, and non-regular files are rejected. The editor autosaves after each input. When a save meets a version conflict and the text on disk is not the saved baseline, the editor text, or a text this tab sent (for example an accepted Agent change), the editor keeps its text, stops autosaving that file, and offers Reload from disk or Keep mine. Otherwise it retries with the current editor contents. A file whose latest text is not on disk keeps a mark in its tab and in the file tree.

### Code assessments

- Coding questions include an execution plan with the language, command-line arguments, and expected standard output. Supported languages are Python, JavaScript, TypeScript, Rust, and Bash, using locally installed toolchains on `PATH`.
- Python runs with `python3 -I -X utf8`; JavaScript and TypeScript use `node`. Rust compiles with `rustc` to `answer` and runs that file. Bash programs run with `bash --noprofile --norc`.
- Each run uses a code snapshot and a disposable temporary directory. The entire execution is limited to 30 seconds and 256 KiB of output.
- A coding question passes only if all test cases complete, their output matches expectations, and the model's evaluation also passes. Missing toolchains, errors, timeouts, and cancellations never count as a pass. Users install missing toolchains themselves; the Agent does not automatically install them.
- Evaluation results identify the evidence type: `execution-verified` (real execution evidence), `unverified` (a coding question without valid execution evidence), or `non-execution` (an analysis-only question).
- Private grading criteria are stored separately from public questions. They are not sent to the browser or included in the tutor Agent's default context. This is application-level isolation: the Agent's read tools and Bash run with local permissions and can still read database files directly.

## Data retention

- Saved content includes user messages and quotes, displayable model responses, domain outputs, proposals' before-and-after contents, confirmation results, assessment submissions, and execution evidence.
- The bodies of automatically read tool results are used only during the current run. Persistence retains only call relationships and content hashes, without making additional copies of source code or web content.
- Each model request records a manifest with source versions, hashes, the tool list, actual usage, and transport diagnostics. The manifest does not retain raw Provider error bodies or credentials.

## Local API access control

- The server listens only on `127.0.0.1` by default. Host and Origin must be allowlisted; CORS is not enabled, and forwarded headers are not trusted.
- On startup, the page obtains a request token through `GET /api/access`. All subsequent `/api` requests must include the `X-RMHTC-Token` header. The token is randomly generated on each server start and kept only in page memory, never in files, logs, or URLs.
- The terminal WebSocket (`/api/terminal/socket`) passes the token through the `rmhtc-terminal` and `rmhtc-token.<token>` subprotocols. Query parameters are not accepted.
- These measures prevent external web pages from abusing the local API. They are not a login system and do not defend against processes with local permissions.
