# Security policy

## Supported versions

Security fixes target the latest release and the `main` branch.

## Reporting a vulnerability

Do not disclose vulnerability details in public issues. On the repository's Security page, click **Report a vulnerability** to submit a private report. Include the scope of the impact, steps to reproduce, and affected commits.

## Security model

TeachMeCoding is a local, single-user application. The AI Agent reads files, executes commands, and accesses the network with the permissions of the system account running the server. Use it only in an environment where you trust the model, tools, and reference materials. The following behaviors are intentional design trade-offs and are not considered vulnerabilities:

- **This is not a sandbox.** The Agent's `bash` and `read`/`ls`/`find`/`grep` tools, the local terminal, approved file modifications and commands, and coding assessments all use the server account's permissions. Project directories, the reference library directory, and working directories are not permission boundaries. The Agent may read private files such as credentials and send them to the model provider.
- **The Agent asks before it runs a shell command.** Only a single read-only command from a short fixed list (`ls`, `pwd`, `cat`, `head`, `tail`, `wc`, `grep`, `rg`, `find` without actions, `git status`/`log`/`diff`/`show`, and `<tool> --version`, with no pipes, redirections, `;`, `&&`, `$(...)` or other shell syntax) runs at once. Every other command is shown in the conversation and runs only after you press **Confirm execution**; a rejected, expired or stopped command never runs. The decision comes only from your clicks in the interface, never from the model's tool arguments. An approved command has the full permissions of the server account (it is not sandboxed, may reach the network, and may even call this app's local API), so read what you approve. Stopping the Agent cancels a running command but cannot undo side effects that have already occurred. An approved command runs for at most 10 minutes (you can stop it earlier) and keeps the last 256 KiB of its output. **Approving a command trusts it with everything the account can do, including turning on the auto-run switch or approving later requests through this app's local API.** The approval box shows the whole command, every line, and refuses control and bidirectional-override characters.
- **Auto-run commands** is a per-conversation switch, off by default, that lets the Agent run any command in that conversation without asking. It is saved with the conversation and can be turned off again at any time; it applies to that conversation's own replies, not to background tasks (lesson, assessment and evaluation generation), which can only run the read-only commands. Turning it on gives a prompt-injected model the same power as you have on this machine.
- **The read-only list is a best-effort filter, not a security boundary.** The listed commands cannot write files or reach the network, but they can read any file the account can read, as the Agent's `read` tool can, and `git` runs with the common ways a repository can start a program switched off: `core.fsmonitor`, `diff.external`, hooks, textconv and external diff, `.gitattributes` filter drivers (the attributes of the working folder are ignored), and a bare repository found by accident. This is a best-effort list, not a guarantee that no repository setting can run a program. The attribute override needs Git 2.42 or newer and the configuration override Git 2.31 or newer; an older Git ignores them, and then filter drivers and the other settings stay active. The Agent may not propose file changes under any `.git` directory (in any letter case) or with invisible or control characters in the path. Commands without approval stop after 60 seconds. Do not open untrusted repositories in a learning space.
- **YOLO mode**, once enabled, automatically accepts roadmap adjustments, lesson changes, file modifications, and learning conclusions in that conversation. It does not approve shell commands.
- **Enabled MCP tools can be called directly by the Agent**, without per-call confirmation. Add only servers you trust.
- **The app has no login authentication or user isolation; it is reachable only from this machine.** The server listens only on `127.0.0.1`. Anyone who can reach that port, including through an SSH tunnel or any other forwarding you set up, can read and write learning data, call models, and use the Agent and local terminal. Do not forward it to untrusted users or the public internet.

Protections provided by the application:

- Request tokens, Host/Origin allowlists, and Fetch Metadata checks are used to prevent external web pages from abusing local interfaces. They are not a login system and cannot defend against processes with local permissions.
- Model, search, and MCP credentials are saved only through the Settings page in the data directory (POSIX mode `0600`) and are not sent back to the browser. The application does not read credentials from `.env`, environment variables, or other applications' sign-in files. Do not put secrets in `VITE_*` variables, URLs, or command arguments.
- New data directories request POSIX mode `0700`. Avoid shared or other-user-readable directories and protect backups the same way.
- Agent subprocesses inherit only allowlisted environment variables; web fetching rejects local and private-network addresses.
- `TMC_AGENT_DEBUG_SNAPSHOTS=1` writes complete model requests to `agent-debug/` in the data directory. These may contain source code, paths, and private grading rubrics. Do not commit or make these files public.

See [Architecture](docs/architecture.md) and [Configuration](docs/configuration.md) for details of these mechanisms.
