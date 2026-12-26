# Codex Sync

**Continue your local Codex conversations on another trusted computer.**

Codex Sync is a local-first continuity layer for developers who move between Windows and macOS and want their selected projects, task histories, and personal skills to travel safely with them.

> The product and Codex Skill are **Codex Sync** / `$codex-sync`. The shell CLI is `codexsync`—not `sync`—to avoid colliding with operating-system utilities. Local protocol state lives under `.codex-sync/`.

```text
$ codexsync conversation mode
conversationMode: all

$ codexsync sync
conversationsPushed: 1   conversationConflicts: 0

$ codexsync doctor
ok: true
```

## Why Codex Sync exists

Local Codex work is rooted in the computer where it runs: a task records its transcript and working directory, while a local project connects to folders on that machine. That is a useful safety boundary, but signing into the same account on another trusted computer does not by itself recreate the same local workspace and task history.

Imagine a normal day. You start a project on an office workstation in the morning. In the afternoon, you open a MacBook beside a river or at the beach and want to continue. After dinner, while the family settles into a long TV episode, you open a Windows laptop on the couch—and expect the morning's Codex project, tasks, and context to be there. Your Git repository may already have the code, but the local Codex continuity can still be stranded on another device.

**That continuity gap—not generic backup—is why Codex Sync exists.**

Blindly copying `~/.codex` is not the answer: it mixes credentials, device identity, live SQLite state, caches, and partially written turns. Generic file synchronization also cannot tell which Codex events form a complete, recoverable conversation.

Codex Sync adds that missing semantic layer:

- discover existing and new chats across projects on each sync, with individual exclusions
- publish only complete JSONL and stable, closed turns;
- keep independent device heads and promote a canonical history only when they are byte-prefix compatible;
- quarantine incomplete or divergent history instead of inventing a merge;
- synchronize personal skill collections with three-way hashes and preserved conflict copies;
- update local Codex indexes without copying another device's database;
- find a local checkout automatically and keep each device's project path when resuming a chat.

## Quick start

Requirements: Node.js 22+, Codex initialized once on each device, and a trusted shared folder or checked-out private Git vault.

> **Upgrading an existing fleet to v0.3:** pause vault transport and stop the scheduler installed by the earlier release on every device first. Back up the shared vault and each device's local state, then rebootstrap all devices as one coordinated upgrade. The Skill, state directory, and scheduler identities changed; pre-v0.3 and v0.3 writers must never share a live vault.

Install as a Codex skill:

```sh
git clone https://github.com/ToussaintKnight/codex-sync.git
npm install --global ./codex-sync
mkdir -p "$HOME/.codex/skills/codex-sync"
cp -R codex-sync/. "$HOME/.codex/skills/codex-sync/"
```

Initialize one device:

```sh
codexsync init \
  --vault "$HOME/CodexSyncVault" \
  --transport folder \
  --device mac-main
```

**New profiles sync all ordinary, non-archived chats by default.** Run `codexsync sync` or invoke `$codex-sync`. Each run discovers existing and new chats across projects. The first turn stays local until it completes. Later runs share the last completed history while a new turn is in progress.

Use `codexsync conversation unselect <id>` before the first sync to keep a chat private. Use `codexsync conversation select <id>` to include it again. To start with only explicitly selected chats, add `--conversation-mode selected` to `init`.

Upgrades keep the previous selection behavior. To switch an existing device, run `codexsync conversation mode all`, then `codexsync sync`. Check the mode on each device with `codexsync conversation mode`. See [chat sync settings](references/usage.md#choose-which-chats-to-sync). Run `$codex-sync doctor` before enabling automatic scheduling.

**Personal skills sync by default.** New profiles include the Codex skills directory (normally `~/.codex/skills`) and any standard Agents or Hermes skill directories present at setup. New files under those paths sync automatically on the next run. Use `codexsync skills list` to review paths and `codexsync skills remove <name>` to exclude a directory before the first sync. Upgrades keep existing choices. See [personal skill paths](references/usage.md#synchronize-personal-skills).

**Project paths can differ.** During `pull` or `sync`, Codex Sync reuses your local mapping, matches the Syncthing project folder or finds a unique Git checkout. It preserves subdirectories. If discovery is inconclusive, a read-only Codex agent can look for more candidates. This can send workspace information to a model provider. Pass `--no-agent` to skip that step. If a choice is still needed, pick a directory once for the whole project or defer it. See [finding local projects](references/usage.md#find-a-local-project).

Windows and macOS cold-start commands are in the [deployment guide](references/deployment.md).

> **Privacy** — The vault stores completed conversation text and enabled skill files in plaintext. Messages may contain sensitive data. Review `codexsync conversation list` and use only storage and peers you trust. See [Security and privacy](SECURITY.md).

## How it works

```mermaid
flowchart LR
  A["Device A stable head"] --> V["Syntax + semantic + projection validation"]
  B["Device B stable head"] --> V
  C["Device C stable head"] --> V
  V -->|"all heads share a byte-prefix history"| K["Canonical conversation"]
  V -->|"divergence or incomplete event"| Q["Preserved quarantine / conflict"]
  K --> I["Import JSONL + update local indexes"]
```

Syncthing or private Git moves files between devices. In v0.3.0, the receiving device imports selected conversations when it runs `codexsync sync` or `codexsync pull`. The built-in scheduler runs `sync` on a timer.

**Before importing**, make sure the receiving client has released the thread. If in doubt, quit that client first. A loaded chat can keep using old context after the file changes. Forked chats also depend on matching parent history. See [Chat IDs, versions, and forks](docs/chat-history.md) for the failure cases.

## Evidence that it works

```sh
npm run check
```

The deterministic suite covers folder and Git transports, project discovery and task selection, path mapping, interrupted-event recovery, stable checkpoints, conflicts, Windows extended paths, desktop catalog updates, maintenance mode, device reports, default skill sync and directory exclusions. It scans the vault for unselected and unfinished conversation data.

On Linux with Codex CLI 0.178.0, `npm run test:app-server` also checks what reaches the next model request. The [app-server test guide](docs/app-server-tests.md) explains the known loaded-chat failure and the passing controls.

GitHub Actions runs the same privacy gate and tests on Windows, macOS, and Linux with Node.js 22. The fixtures use isolated temporary Codex homes and synthetic conversations; they never read the user's real vault.

## Data boundaries

Included:

- rollout JSONL for chats in scope through the last completed turn
- portable task metadata matched to that snapshot
- files from enabled skill collections
- device selection events and health reports
- per-device project catalogs with registered folders and eligible tasks

Excluded:

- `auth.json`, tokens, API keys, installation and device credentials;
- `config.toml`, complete SQLite/WAL databases, logs, caches, and models;
- attachments and generated images;
- system and plugin-managed skill caches;
- arbitrary project content unless registered separately.

## Limitations

- Conversation attachments are not copied.
- Independently continuing the same task while devices are disconnected creates an explicit conflict requiring a human choice.
- Older writers can publish unselected titles and unfinished prompts. Upgrade every writer. This change leaves previously shared files in place and does not redact messages you choose to share.
- Codex Sync does not encrypt the vault itself.
- Older clients do not understand maintenance mode; disable their schedulers before a fleet upgrade.
- Windows and macOS are supported today. iPhone and Android continuity is future scope and depends on compatible Codex storage and execution surfaces.
- Codex storage formats may evolve; run `doctor` and the test suite after Codex upgrades.

## Documentation

- [Demonstration](docs/demo.md)
- [Architecture](docs/architecture.md)
- [Chat IDs, versions, and forks](docs/chat-history.md)
- [Event-driven sync proposal](docs/event-driven-sync.md)
- [Usage guide](references/usage.md)
- [Deployment and cold start](references/deployment.md)
- [Protocol and recovery](references/protocol.md)
- [Roadmap](docs/roadmap.md)
- [Security policy](SECURITY.md)
- [Contributing](CONTRIBUTING.md)

## Project status

Codex Sync is an early, tested engineering project. The current release is intended for users comfortable inspecting local files, backups, and synchronization health. Safety and recoverability take priority over automatic conflict resolution.

## License

MIT. See [LICENSE](LICENSE).
