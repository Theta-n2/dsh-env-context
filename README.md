# dsh-env-context

A small DSH host plugin that keeps a compact fact card about the local machine and injects only the relevant parts at the start of each task. It is Linux-first and probe-based: the full card is produced where common Linux desktop tools exist, while missing tools are treated as optional rather than fatal.

## Compatibility

**Linux is the only supported platform today.** The plugin is intentionally tolerant of different Linux distributions and desktop stacks, but the coverage depends on which tools are installed.

| Environment | What works | What is limited |
| --- | --- | --- |
| Linux with systemd, PipeWire/WirePlumber, and NetworkManager | Full system bucket: user-service state, failed units, audio state, and network state. | Probe output follows the installed tools' formatting. |
| Other Linux desktop environments | Base facts, package manager, shell, toolchains, and workspace classification work across distributions. X11 and Wayland sessions are both accepted. | Desktop/compositor details come from `XDG_CURRENT_DESKTOP`, `DESKTOP_SESSION`, `XDG_SESSION_TYPE`, and `fastfetch`. Desktop-specific integrations are not implemented. `niri` is the only compositor with an extra version probe. |
| Linux without systemd, PipeWire, or NetworkManager | The card still renders; unavailable services are omitted and marked as probe failures. | `systemctl --user`, `wpctl`, and `nmcli` are the only probes for systemd, audio, and networking. Other service managers, audio servers, and network managers are not reported. |
| `fastfetch` missing or its JSON shape changing | The fallback reads `/etc/os-release`, the kernel, the login shell, package managers, and toolchains. | Hardware, GPU, display, and package counts may be absent or incomplete. |
| WSL or containers | Basic OS, shell, and toolchain facts still work. | The systemd user bus, audio sinks, and NetworkManager are often unavailable, so the system bucket is partial. |
| macOS, BSD, Windows | Nothing is guaranteed. | These platforms are untested and not supported. The scanner assumes Linux paths and commands, and an unavailable `/etc/os-release` can make the OS name fall back to `Linux`. |

All probes are optional and time-limited. A failed probe is recorded in the snapshot's `failures` list (`partial=true`) while the rest of the card remains usable. No root privileges or network access are required. Toolchain detection covers Node.js, Python, Rust, Go, C/C++, and Java tools that are present on `PATH`.

## Why a host plugin

DSH already has all the hooks this feature needs:

- `apply(ctx)` runs when the profile starts, so the snapshot can be refreshed without a separate daemon.
- `agent/pre-step` sees the first user message of a task, so the card can be selected from the actual task and workspace.
- The injected message uses the same snapshot source contract as DSH's built-in context plugins, and the card can ask the agent to update project notes at the end of the task.

Alternatives considered:

| Approach | Why not chosen |
| --- | --- |
| Skill | Loads on demand, costs a tool call, and does not guarantee refresh at startup or injection at task start. |
| Static `AGENTS.md` / system prompt | Always injected, becomes stale, and has no task-level filtering. |
| Prefix/suffix prompt plugin | Great for fixed text, but cannot classify a task or refresh local facts. |
| External MCP server | Extra process and lifecycle; still requires the agent to request data. |
| Shell wrapper / manual script | Refreshes, but no automatic task-time selection or correction loop. |

The feature is implemented as a host-only plugin. System probes reuse `fastfetch --json` when available and standard Linux tools (`uname`, `systemctl`, `nmcli`, `wpctl`, `git`, etc.).

## How it works

```text
dsh starts
  -> plugin apply()
  -> background refresh (fastfetch + system tools)
  -> $DSH_HOME/env-context/snapshot.json (0600)

new user task
  -> agent/pre-step (step 1)
  -> classify task + inspect workspace markers
  -> select base facts + matching language/system buckets
  -> read global known-issues.md + <workspace>/.dsh/env-context.md
  -> inject one <system-reminder> environment card

task ends
  -> card reminds the agent to write corrections with write/edit
  -> corrections are read by the next task
```

### Startup refresh

`apply` schedules a refresh without blocking session startup. The refresh has an 8 second budget by default. If it fails, the previous snapshot is kept and marked `stale=true`; a failed optional tool does not discard the rest of the snapshot. `refreshOnStart: false` disables this and leaves the CLI/manual refresh path.

### Task-time injection

The card always starts with a one-line base fact card (OS, kernel, compositor, shell, package manager, detected toolchains). It then adds only matching buckets:

- `system`: system repair/admin (systemd, logs, package manager, network, audio, display/device).
- `node`, `python`, `rust`, `go`, `cpp`, `java`: selected from workspace markers and task keywords.

At most `maxLanguageBuckets` language buckets are selected. A project with no recognizable markers falls back to the base card only. Injected messages carry `source.kind = "env-context"`, which DSH records as a context snapshot.

Within a session, an identical card (same workspace, buckets, notes fingerprint, and snapshot) is not injected again. A changed task type, workspace, notes file, or refreshed snapshot produces a new card.

### Task-end correction

The last line of the card tells the agent to use `write`/`edit` on `.dsh/env-context.md` in the workspace. That file can hold project-specific facts or corrections. Project notes are workspace-scoped; `known-issues.md` is the cross-project file and is intended for the user (or an agent with write access outside the workspace).

## Token cost

Estimated with the built-in estimator (`ceil(characters / 4)`, not a tokenizer):

| Example card | Approximate tokens |
| --- | ---: |
| Representative system repair task | ~200 |
| Representative Python task | ~130 |
| Default hard cap (`maxCardTokens`) | 450 |

Actual counts vary with the installed toolchains, workspace markers, and notes. The base line, matching buckets, notes, and hint are budgeted together. If the budget is exceeded, lower-priority lines are removed first; the hint is kept last.

## Files

```text
package.json            local bundle manifest and bin scripts
cordis.patch.yml        bundle entry and defaults
lib/index.js            lifecycle, startup refresh, pre-step injection, dedup
lib/scan.js             fastfetch/system probes, snapshot read/write
lib/classify.js         task classification and workspace detection
lib/notes.js            safe notes reader
lib/render.js           card rendering, budgeting, token estimate
bin/env-context.mjs     refresh/show CLI
test/*.test.js          Node test suite
locale/*.json           plugin metadata
icon.svg                plugin icon
```

## Data

- `$DSH_HOME/env-context/snapshot.json`: latest generated facts, timestamp, probe errors, `stale`/`partial` flags.
- `$DSH_HOME/env-context/known-issues.md`: global, line-oriented issues. Lines beginning with `- ` are used as facts; comments are ignored.
- `<workspace>/.dsh/env-context.md`: project notes, same simple format.

Snapshot and notes files are created with mode `0600`. The scanner does not collect file contents, command history, environment secrets, or task prompts; it stores version and status strings. The injected task text is only used locally to pick buckets.

## Install and enable

Install the bundle directory through DSH's plugin manager (the Plugins page, or the `plugin_manager` install action with a checkout of this repository as the target), then enable the resulting `env-context` entry if it is not already enabled. Keeping the installation as a local link is convenient when developing the plugin. Changes to host plugin code require a plugin reload or a DSH restart; a client HMR reload is not enough for this host plugin.

The plugin requires a DSH version exposing the host plugin APIs it uses; the package declares its DSH engine range in `package.json`.

## Configuration

Defaults live in `cordis.patch.yml` and can be overridden by a profile patch entry with the same id. Available fields:

| Field | Default | Meaning |
| --- | --- | --- |
| `inject` | `true` | Master switch for pre-step injection. |
| `refreshOnStart` | `true` | Refresh the snapshot on plugin activation. |
| `refreshTimeoutMs` | `8000` | Startup scan budget (1000–60000). |
| `maxCardTokens` | `450` | Approximate card budget (minimum 150). |
| `maxLanguageBuckets` | `2` | Maximum language buckets per task (1–6). |
| `maxNotesChars` | `300` | Per-workspace notes character limit. |
| `maxNoteLines` | `4` | Notes line limit (1–20). |
| `notesFile` | `.dsh/env-context.md` | Workspace-relative notes path. |
| `showPromptHint` | `true` | Append the correction hint. |
| `promptHint` | built-in Chinese hint | Replace the hint text. |

## Verify

```bash
cd /path/to/dsh-env-context
npm test
node bin/env-context.mjs refresh
node bin/env-context.mjs show --prompt "Fix systemd user service failure"
node bin/env-context.mjs show --prompt "Run Python tests" --max-tokens 200
```

`show` prints the card and writes its approximate token count to stderr. A fresh DSH task or a new subagent should receive a `<system-reminder>` beginning with `环境卡（...）`.

## Permissions and limits

- Startup refresh runs with the DSH host process's user permissions. It does not need root.
- The snapshot lives under `$DSH_HOME`, outside a normal workspace; installing the plugin and refreshing that file requires the host plugin/profile write access. Inside a workspace-write session the agent can edit project notes, but the global `known-issues.md` may require full access or the user.
- If `fastfetch` is absent the scanner uses its fallback probes; if a probe fails, the card still renders from what succeeded.
- Token figures are estimates, not a tokenizer count.
- Classification is heuristic. Use `--bucket` with the CLI or add a project note if a task is misclassified.

Compatibility reports and probe additions for other Linux desktops or distributions are welcome.
