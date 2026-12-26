# Codex Sync usage guide

## Example three-device topology

| Device | Device ID | Local vault | Personal skill roots | Schedule |
| --- | --- | --- | --- | --- |
| Windows desktop | `win-main` | `D:\CodexSyncVault` | `~/.codex/skills` | every 5 minutes |
| Windows laptop | `win-travel` | `E:\CodexSyncVault` | `~/.codex/skills` | every 15 minutes |
| macOS | `mac-main` | `~/CodexSyncVault` | `~/.codex/skills`, `~/.hermes/skills` | LaunchAgent installed |

Different local paths are expected. In this example, all paths represent the same Syncthing folder ID, `codex-sync-vault`.

## Invocation

Use `$codex-sync` for native Codex skill invocation. `/codex-sync` is a conversational alias interpreted by the skill.

| Request | Result |
| --- | --- |
| `$codex-sync current` | Select the current Codex task, then synchronize it. |
| `$codex-sync` | Sync chats and personal skills now. New profiles include ordinary non-archived chats and standard personal skill paths. |
| `$codex-sync mode all` | Automatically include existing and future chats on this device. |
| `$codex-sync exclude current` | Stop sharing this chat on future runs. |
| `$codex-sync status` | Show local configuration, selected tasks, sources, conflicts, and scheduler state. |
| `$codex-sync devices` | Show reports received from every bootstrapped device. |
| `$codex-sync skills` | Inspect available local roots and enabled collections without changing them. |
| `$codex-sync doctor` | Check Node, Codex storage, vault, SQLite index, Syncthing access, and forbidden files. |
| `$codex-sync audit <task>` | Check JSONL syntax, tool-call/output pairs, turn closure, and local index agreement. |
| `$codex-sync repair <task>` | Back up and repair interrupted tool events and stale older turns without inventing output. |
| `$codex-sync auto` | Install or refresh the local automatic task. |
| `$codex-sync project discover` | List Codex desktop projects and the local tasks grouped under each root. |
| `$codex-sync project current` | Register the current project and select every non-archived task under it. |
| `$codex-sync projects` | List project folder IDs and their real local paths. |

## Daily workflows

### Choose which chats to sync

New profiles use `all`. Run `codexsync sync` or invoke `$codex-sync` once per handoff, or set up the scheduler. Each run discovers existing and newly created chats across projects. Project file sharing and personal skill collections remain separate. Archived chats and background subagents are outside automatic discovery.

Until the first turn completes, the prompt, title and preview stay local. Later syncs share the last completed history while a new turn or tool result is pending. The same boundary applies to catalogs and standalone device reports. Close the receiving client before importing a chat it has loaded.

Use the following commands to inspect the current device and preview a switch. Counts include candidates that are still waiting for a completed turn.

```sh
codexsync conversation mode
codexsync conversation list
codexsync conversation mode all --dry-run
```

Older configurations without a mode keep the previous `selected` behavior. Switch each device that should participate in automatic handoffs with `codexsync conversation mode all`. This only changes local configuration. The next `sync` or `push` can publish all existing eligible chats, including those from unrelated projects.

To use manual selection, pass `--conversation-mode selected` at initialization or run `codexsync conversation mode selected`. This device then follows only explicit selections, including those received from peers. A chat discovered automatically on another device requires an explicit selection to reach a device in `selected` mode. Use `codexsync conversation select "<title-or-thread-id>"` or invoke `$codex-sync current`. If a title is ambiguous, use the full thread ID.

### Stop future synchronization

Run `codexsync conversation unselect "<id-or-title>"` before the first sync to keep a chat private. For a previously shared chat, run `sync` to propagate the exclusion. Other devices stop sharing it when they receive the update. Existing local and vault copies remain in place. Use `conversation select` to restore the chat. Changing modes, rescanning and selecting a project preserve individual exclusions.

### Synchronize personal skills

Run `codexsync sync` on each device. New profiles automatically include the following paths. Each name maps a local directory to `<vault>/skills/<name>/`. The local paths can differ across devices.

| Name | Local path | Included at setup |
| --- | --- | --- |
| `codex` | `$CODEX_HOME/skills` (normally `~/.codex/skills`) | Even on a fresh device with no skills yet |
| `agents` | `~/.agents/skills` | If present |
| `hermes` | `~/.hermes/skills` | If present |
| `hermes-config` | `~/.config/hermes/skills` | If present |
| `hermes-macos` | `~/Library/Application Support/Hermes/skills` | If present |

Each sync picks up new files within those directories. Upgrades keep the saved paths and exclusions, including an empty list. Use `skills list` to view configured paths and `skills discover` to inspect available directories. Both commands are read-only.

To stop syncing a directory, run `codexsync skills remove codex` (or substitute the name from `skills list`) on that device. Existing local files, vault files and conflict copies remain in place. Run this before the first sync if the directory should stay private.

Use `skills add` for paths created after setup, custom paths or exclusions. For example, to keep a directory named `private` local, set the exclusion before syncing.

```text
node <skill-dir>/scripts/codexsync.mjs skills add --name codex --path "<skill-root>" --exclude private
node <skill-dir>/scripts/codexsync.mjs sync
```

To use a different receiving directory and pull immediately, run the following command. Use `--no-sync` to postpone the pull. The normal pull also processes chats in scope and other enabled collections.

```text
node <skill-dir>/scripts/codexsync.mjs skills install codex --to "<local-root>" --exclude private
```

Each enabled root participates in future syncs in both directions. Exclusions apply to uploads and downloads on that device. The built-in exclusions include `.system`. Simultaneous edits produce conflict copies. A missing file on one side can be restored from the other.

### Find a local project

Quit the receiving Codex client before importing a chat it has open. Run `codexsync pull` or `codexsync sync`. A chat started in `D:\work\api\tests` on A can resume in `/workspace/backend/tests` on B when the checkouts match. You can keep different directory names and branches. Have the files available on B first. Discovery never clones a repository or switches branches.

1. Codex Sync rechecks saved choices and explicit path maps. It can match a shared Syncthing project by folder ID. The vault's own ID is excluded.
2. It checks known Codex workspaces, common development directories and Git worktrees for a unique checkout with a matching Git remote. SSH and HTTPS forms can identify the same repository. Several clones or worktrees require a choice even if one is on the same commit. Add search locations with `CODEX_SYNC_PROJECT_ROOTS`, using the system's PATH separator.
3. For unresolved searches, a read-only `codex exec` can suggest directories. The CLI checks the paths again. A similar directory name or the agent's recommendation alone cannot authorize an import. The model provider may receive project names, paths and file excerpts. Use `--no-agent` or set `CODEX_SYNC_NO_AGENT=1` in the process running sync to disable this step. A dry run never calls the agent.
4. In a terminal, choose a numbered candidate, enter an existing **project root** or press Enter to defer. One choice covers all the project's chats. A successful choice triggers another pull. With `--json`, `--quiet` or no terminal, the command returns without prompting. Inspect unresolved projects and make a choice later with the commands below.

```sh
codexsync project pending
codexsync project bind <key> --to "<local-project-root>"
codexsync pull
```

Use `codexsync project defer <key>` to silence the same question until evidence changes. Deferred history stays in the vault. Other projects continue syncing. The next pull retries discovery. To explicitly map a source prefix, use `codexsync project map --from "<source-root>" --to "<local-root>"`. Choose an existing directory with the required subdirectories.

If a fork is waiting for its parent's index, resume the parent once in Codex, quit that client and run `pull` again. A missing, excluded or divergent parent or an unverified range keeps the fork pending. See [fork boundaries](protocol.md#2-conversation-reconciliation).

### Register a project

Use this workflow to sync the project **files** themselves through Syncthing. Automatic chat path discovery works independently.

First inspect the roots and task grouping known to Codex:

```text
node <skill-dir>/scripts/codexsync.mjs project discover
```

Run this once on the originating device from the actual project root:

```text
$codex-sync project current
```

`project add` explicitly selects non-archived tasks under that project except individually excluded chats. Use `--no-tasks` to skip that selection step. The device's chat mode still applies. Run `sync` to publish the portable project catalog and completed histories.

On another device, inspect and accept the advertised folder ID:

```text
node <skill-dir>/scripts/codexsync.mjs project catalogs
node <skill-dir>/scripts/codexsync.mjs project accept <folder-id> --path "<local-project-path>"
node <skill-dir>/scripts/codexsync.mjs sync
```

`project accept` preserves the source Syncthing folder ID, maps the source path to the target path for imported task metadata, and registers the local root in the Codex desktop Projects list. Do not independently create a second folder ID for the same project.

### Verify health

Run:

```text
$codex-sync doctor
$codex-sync status
$codex-sync devices
```

Healthy output has `ok: true`, no conversation or skill conflicts, `rolloutExists: true`, `indexedInStateDb: true`, and a device report for each expected device. Require the same current `protocolRevision` and `scriptSha256` across the fleet, plus `lastRunOk: true` after automatic scheduling is restored.

For an actively running task, `stable: false` is expected until its final answer. Require `semanticOk: true`, zero persistent dangling calls, and zero stale open turns. Codex Sync publishes only the independently stable prefix before the active turn; if no healthy prefix exists, it skips the task while continuing skills and projects.

## Interpreting sync results

- `conversationsPushed/Pulled`: complete selected-task snapshots published or imported in this run.
- `skillFilesPushed/Pulled`: changed files copied after three-way comparison.
- `conversationConflicts`: independently continued histories that require an explicit choice.
- `skillConflicts`: files changed differently on both sides; originals remain untouched.
- `projectSharesAdded`: configured projects newly shared with paired Syncthing devices.
- `warnings`: actionable conditions; do not ignore them during deployment.
- `projectsPending` counts unresolved workspaces, including deferred choices. `pendingProjects` lists the ones that need attention on this device.
- `conversationsSkipped` counts incomplete histories and chats waiting on a directory or parent. Check the warnings for details.
- `conversationErrors`: per-task failures contained without stopping unrelated collections.

A new device commonly reports `conversationsPushed: 0` and `conversationsPulled: 1` on its first sync. That is normal: it had nothing local to publish. Its next manual or scheduled sync publishes its own device head.

## Manual CLI locations

- Windows: `%USERPROFILE%\.codex\skills\codex-sync\scripts\codexsync.mjs`
- macOS: `~/.codex/skills/codex-sync/scripts/codexsync.mjs`
- Local configuration: `~/.codex-sync/config.json`
- Local three-way state and recovery copies: `~/.codex-sync/state` and `~/.codex-sync/conflicts`

Always pass `--config <path>` for alternate profiles. Never copy `~/.codex-sync/config.json` between devices because device IDs and local paths must remain unique.

## Data boundary

Codex Sync includes selected conversation JSONL, portable thread metadata, user-defined skill files, selections, and device reports. It excludes authentication, Codex configuration, full SQLite/WAL databases, logs, caches, generated attachments, system skills, and plugin caches.

Conversation messages that reference local attachments or project files still synchronize as text, but the referenced files do not. Register the containing project separately or transfer those files through an approved storage path.

## Maintenance and repair

Before a repair or fleet upgrade:

```text
node <skill-dir>/scripts/codexsync.mjs maintenance on --reason "repair"
node <skill-dir>/scripts/codexsync.mjs conversation audit <id>
node <skill-dir>/scripts/codexsync.mjs conversation repair <id> --title "<known title>"
```

Disable each device scheduler and pause the Syncthing folder separately; old clients do not understand the maintenance marker. After validation, publish the updated skill with one controlled `sync --force`, remove maintenance with `maintenance off`, resume the transport, and reinstall/re-enable schedulers.

## Git helper crash note

Folder-transport deployments do not invoke `git-remote-https.exe` during routine Codex Sync runs. A `git-remote-https.exe` application error therefore comes from another Git operation or a damaged/misconfigured Git installation, not from conversation or skill reconciliation. Keep folder transport active while repairing Git. Follow the Git helper crash runbook in [deployment.md](deployment.md).
