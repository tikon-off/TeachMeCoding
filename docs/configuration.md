# Configuration

Remind Me How To Code has two types of configuration:

- **Startup options**: ports, listen address, data directory, and more. Set these through environment variables or a `.env` file in the project root. Changes require a restart.
- **Application settings**: models, search, MCP, and Skills. Manage these on the application's **Settings** page. They are saved in the data directory and apply to Agent runs started afterward.

Credentials can only be saved through the Settings page. The application does not read credentials from `.env`, environment variables, or other applications' sign-in files.

## Startup options

Precedence is **startup environment > root `.env` > defaults**. Copy [`.env.example`](../.env.example) to `.env` and adjust it as needed. If you already have a `.env` file, merge the settings manually.

| Variable | Default | Description |
| --- | --- | --- |
| `RMHTC_DATA_DIR` | `~/.remind-me-how-to-code/` | Data directory; must be an absolute path |
| `PORT` | `4310` | API port; also serves the interface in production mode |
| `RMHTC_WEB_PORT` | `5173` | Frontend port in development mode |
| `RMHTC_PREVIEW_ORIGIN` | Not set | Editor preview origin allowed to embed the interface; see [Embedded editor previews](#embedded-editor-previews) |
| `RMHTC_AGENT_DEBUG_SNAPSHOTS` | `0` | Set to `1` to write complete model requests to `agent-debug/` in the data directory |
| `RMHTC_LOG_LEVEL` | `warn` | Diagnostic log level on stderr: `error`, `warn`, `info` or `debug`; see [Diagnostic logging](#diagnostic-logging) |

- Earlier releases called these variables `TMC_DATA_DIR`, `TMC_WEB_PORT`, `TMC_PREVIEW_ORIGIN`, `TMC_AGENT_DEBUG_SNAPSHOTS` and `TMC_LOG_LEVEL`. **Deprecated:** the old names still work for this release, in the environment and in `.env`, and the server prints one warning per old name at startup. When both names are set, the `RMHTC_*` one wins and the warning says the old one is ignored. The old names are removed in the next release.
- Only the six entries in the table above are read. Other keys are ignored and are not injected into the process environment.
- Values in `.env` are read literally; `~`, `${VAR}`, and commands are not expanded. Quote paths containing spaces, for example, `RMHTC_DATA_DIR="/Users/me/Learning Data"`.
- Explicitly set empty values also take effect; the server refuses to start if a port, the data directory, or the preview origin is empty.
- The startup command determines the mode: `pnpm dev` uses development mode, and `pnpm start` uses production mode.
- Inline environment examples below use Bash syntax.
- `.env` is located relative to the code, so you can run `node /path/to/apps/server/dist/index.js` from any directory.

> [!CAUTION]
> Debug snapshots may contain source code, file paths, and private grading rubrics. Do not commit or make files in `agent-debug/` public. Disabling snapshots does not delete existing files; stop the server before cleaning them up manually.

### Diagnostic logging

The server writes diagnostic lines to stderr. `RMHTC_LOG_LEVEL` selects the detail: `error`, `warn` (default), `info` or `debug`. At `warn` you see unexpected server errors and features that failed to start, such as an unreadable MCP or Skills configuration. The API still returns the same error codes as before; the log adds what the response hides.

For an unexpected error the log records only its name, its code and its stack frames. It never records the error message, request content, model or search responses, API keys or other credentials. When you report a problem, attach the relevant lines.

## Models

In **Settings → Model configuration**, choose a provider, model, reasoning effort, and sign-in method (API Key or OAuth).

- New selections apply to runs started afterward; ongoing runs continue using their original model.
- Credentials are saved in `credentials.json` in the data directory (POSIX mode `0600`) and are not sent back to the browser.
- Authentication methods that depend on external cloud identity files are not supported: Amazon Bedrock is not currently available; Google Vertex AI supports only saved API Keys and does not read Google ADC or service account files.
- Without a configured model, you can still browse existing data and use the terminal. The Settings page indicates which configuration is missing.

## Data directory

The default is `~/.remind-me-how-to-code/`. Keep learning data outside the source checkout.

Earlier releases used `~/.teach-me-coding/`. When `RMHTC_DATA_DIR` is not set, the new folder does not exist and the old one does, the first start renames the old folder to the new path in one step; nothing is copied, merged or deleted. If another instance is using the old folder, the start fails with the "already in use" message. If the rename fails, the server keeps using the old folder and prints a warning naming both paths. If both folders exist, the server uses the new one and prints a warning that the old one is left untouched.

| Path | Contents |
| --- | --- |
| `app.db` | SQLite database: learning spaces, requirements, roadmaps, lessons, conversations, assessments, and Agent run records |
| `projects/<space-id>/` | Project files for each learning space; the contents on disk are authoritative |
| `library/` | Original files uploaded to the reference library |
| `skills/` | Skills installed through the application |
| `credentials.json`, `search.json`, `mcp.json` | Model credentials, search configuration, and MCP configuration (POSIX mode `0600`) |
| `bash-output/` | Temporary Agent Bash output, cleaned up when the run ends or the server restarts |
| `agent-debug/` | Created only when debug snapshots are enabled |
| `app.db.before-migration-14` | A copy of `app.db` made by the first start after an upgrade from v0.2.0 (or older), before the server merges the stored per-token events of finished runs. That merging cannot be undone. Every upgrade attempt writes a fresh copy under a temporary name and renames it over any earlier one only when complete; if no copy can be made the server does not start the upgrade. Delete it when you no longer need it. Not created for a new database |
| `app.lock` | Instance lock |

- New data directories request POSIX mode `0700`. Avoid shared or other-user-readable directories and protect backups the same way.
- Only one instance can use a data directory at a time, including development and production instances. Do not delete `app.lock` to start a second instance; to run instances in parallel, set a different `RMHTC_DATA_DIR` for the other instance.
- An empty directory is initialized automatically on first startup, and the database is migrated by version after upgrades. If migration fails, the database version is newer than the current application, or the database cannot be opened, the server exits with an error message. It does not delete and recreate the data.
- When the server restarts, unfinished Agent runs, commands, and code executions are marked as interrupted and are not replayed automatically.

### Backup and restore

1. Shut down the server normally.
2. Copy the entire data directory, including any `-wal` and `-shm` files SQLite may have created.
3. To restore, stop the server, then point `RMHTC_DATA_DIR` to the backup copy or replace the original directory with the backup.

Do not copy only `app.db` while the server is running, and do not edit the database files directly.

## Using it from another device

The server listens only on `127.0.0.1`, and there is no option to change that: it has no login or user isolation, so it must not be reachable from a network. The former `HOST` option was removed; a leftover `HOST=...` line in `.env` is ignored, and a value other than `127.0.0.1` prints a warning at startup.

To use the app from another computer, tunnel to the machine that runs it. On the other computer:

```sh
ssh -L 4310:127.0.0.1:4310 <host>   # then open http://127.0.0.1:4310 on the other computer
```

Use the same port on both sides, because the server only accepts `127.0.0.1` and `localhost` with its own port in the `Host` header. In development mode tunnel the frontend port instead (`-L 5173:127.0.0.1:5173`). The same works over a private network such as Tailscale: use the machine's private name as `<host>` and keep the tunnel to localhost; do not publish the port with a proxy or `tailscale serve`.

## Embedded editor previews

Editors such as Devin Desktop proxy preview pages through another local port. The default access protections reject this origin and prevent the page from being embedded in an iframe. To use an embedded preview, set `RMHTC_PREVIEW_ORIGIN` to the actual preview address provided by the editor, then restart the server:

```sh
RMHTC_PREVIEW_ORIGIN=http://127.0.0.1:54492 pnpm dev   # Replace the port with the one actually used by the editor
```

- Only one exact local HTTP origin is accepted (`127.0.0.1` or `localhost`, with an optional port). Other hosts, paths, and wildcards are not accepted; `localhost` and `127.0.0.1` are not interchangeable.
- Once enabled, same-origin pages, that preview origin, and VS Code-based editor webviews can embed the interface. API and terminal requests still require a request token, and CORS remains disabled.
- If the preview port changes, update the configuration and restart. Remove the setting and restart to restore the default policy.

## Search services

In **Settings → Search services**, choose a provider and turn on the master switch (off by default). Once enabled, all teaching scenarios can search through the `web_search` tool; the teaching model does not need native search support.

There are 13 supported providers: Brave Search, Tavily, Exa, Firecrawl, Parallel, Perplexity Search, MiniMax Search, Gemini, Grok, Kimi, DuckDuckGo, Firecrawl Free, and Ollama Web Search.

- **No API Key required**: DuckDuckGo and Firecrawl Free. Anonymous searches may encounter rate limits or CAPTCHAs.
- **Other providers**: use their own API Keys. Gemini, Grok, and Kimi allow a separate search model to be specified; MiniMax and Kimi offer Global or China regions; MiniMax Search requires a Coding Plan that supports the search API; Ollama Web Search calls the hosted service at `ollama.com`, not a local Ollama instance.

Usage notes:

- The configuration is saved in `search.json` in the data directory (POSIX mode `0600`). Switching providers does not overwrite other providers' settings. **Remove key** next to "Credentials saved" deletes the selected provider's key from that file; other providers' keys stay.
- **Test search** calls the current provider directly, without going through the teaching model. Both tests and Agent searches may incur charges, and query content is sent to the provider.
- Turning off the master switch blocks subsequent searches and cancels in-flight requests, but does not affect other ways of accessing the network, such as web fetching or MCP.
- Provider failures are reported directly; there is no automatic fallback to another provider.
- Standard searches return result snippets with titles and links (5 by default, up to 10); Gemini, Grok, and Kimi return answers with sources. Search does not fetch full page content.

## Web fetching

The `web_fetch` tool is always available, requires no API Key, and is not controlled by the search switch. Use it to read public web pages or links from search results. A site that the learner has not typed, that is not exactly a search result and that is not a well-known documentation host is shown to the learner for approval first (see [SECURITY.md](../SECURITY.md)).

- Sends only HTTP(S) GET requests, without cookies or any credentials.
- Extracts the main content from HTML with Readability, then converts it to Markdown or plain text. Markdown, plain text, and JSON are also supported. It does not execute JavaScript or support pages requiring sign-in or PDFs.
- Downloads at most 750,000 bytes and follows at most 3 redirects per request, with an overall time limit of 30 seconds.
- Rejects local, private-network, cloud metadata, and reserved addresses, and pins the validated DNS result when connecting to prevent DNS rebinding.
- Connects directly to the destination without using the system proxy. Fetching may fail on networks that depend on proxies or fake-IP.

## MCP

Add MCP servers in **Settings → MCP**, either through the form or by pasting JSON:

```json
{
  "mcpServers": {
    "remote": {
      "url": "https://example.com/mcp",
      "headers": { "Authorization": "Bearer <your-token>" },
      "enabled": false
    }
  }
}
```

| Field | Applies to | Description |
| --- | --- | --- |
| `command`, `args` | stdio | Executable name and arguments, not a shell command string |
| `cwd` | stdio | Working directory; defaults to the learner's home folder. Use an absolute path or one starting with `~/`; other relative paths are refused |
| `env` | stdio | Additional environment variables |
| `url`, `headers` | Streamable HTTP | Server address and request headers |
| `enabled` | All | The server does not start when set to `false` |
| `trusted` | All | `true` lets the server's tools run without asking you first (**Run tools without asking** in the server's settings). Without the field, or `false`, every call waits for your approval; servers saved before this field existed are untrusted. Saving a trusted server with a different `command`, `args`, `cwd`, `env` entry or `url` drops it (turn it on again in a save of its own); a rename, a timeout or a header change keeps it |
| `timeout` | All | In seconds, up to 86,400; defaults to 60 |

- `env` and `headers` accept only literal values; `${VAR}` references and command expansion are not supported. Put authentication information in these fields, not in URLs or startup arguments.
- The configuration is saved in `mcp.json` in the data directory (POSIX mode `0600`). The Settings page hides the values of `env` and `headers`; saving an unchanged mask preserves the original value only while the server's address (or command, arguments, working directory and the other environment entries) is unchanged; after changing any of them, enter the values again.
- A tool result is cut to its first 50,000 characters of text (the result is marked as cut), and images larger than 1 MB, or beyond 2 MB per result, are dropped.
- The list of available tools is fixed at the start of each Agent run. Configuration changes apply to subsequent runs. A run waits at most about 5 seconds for servers that are still connecting and uses the ones that are ready; the others join later runs, and a server that was still connecting after one such wait is not waited for again.
- Before a tool of an untrusted server runs, the conversation shows the server, the tool and all of its arguments (invisible characters written out as escapes) and waits for **Approve** or **Reject**; a call whose text is too long to show whole (arguments over 100,000 characters) is not made, and a server name can have at most 200 characters; a call nobody answers expires after 30 minutes and does not run. The **Auto-run commands, web pages and tools** switch in the Agent panel skips the question for the conversation. Changing `trusted` does not restart the server and applies to the next call, also inside a run that is already working.
- MCP tools are available in conversations only. Background tasks (lesson, assessment and evaluation generation) do not get them, because nobody is there to watch their calls.
- Legacy SSE transport, remote OAuth sign-in, and MCP resources and prompts are not currently supported.

> [!WARNING]
> Tools of a server you mark **Run tools without asking** are called by the Agent without per-call confirmation, and so are all tools when the conversation's auto-run switch is on. They may read learning materials or cause external side effects. stdio servers run with the local account's permissions. Turn the switch on only for servers you trust.

## Skills

Manage skills in **Settings → Skills**:

- **Skill marketplace**: browse the All Time, Trending, and Hot leaderboards on [skills.sh](https://skills.sh), or search all skills.
- **Install from link**: supports skills.sh skill pages, HTTPS repositories or publishing sites, and `owner/repo` shorthand. Specify the skill name when a source contains multiple skills. A skill installed from the marketplace or from a link arrives switched off and its details open at once, so you can read `SKILL.md` and the file list before pressing **Enable skill**.
- **Import local directory**: reference a local skill directory or a single Markdown file (using an absolute path or a path starting with `~/`).
- **Installed**: view details, enable or disable, check for updates, and uninstall.

Installation uses a pinned version of the [Skills CLI](https://github.com/vercel-labs/skills) to fetch files in a separate temporary directory, without passing through model credentials, SSH agent access, or Git configuration. Files are validated before being placed in `skills/` in the data directory; a skill source that contains a symbolic link, or that reaches its skill folder through one, is refused, and so is a local source path that is itself a link. The repository is cloned into a folder under the system temporary directory (removed afterwards); only the copy and the move into `skills/` happen in the data directory. Installation does not run scripts in the package or install dependencies, but fetching still runs with local account permissions. Local modifications detected during an update check are not overwritten. Removing a local reference only hides the skill; it does not delete the original files.

Enabled skills are listed by name and description in the system prompt, and the model uses the `read` tool to read their full content when needed. Skills declaring `disable-model-invocation: true` are not listed automatically. Any enabled skill can be invoked explicitly by starting a message with `/skill:name your request`. Skill changes apply to runs started afterward.
