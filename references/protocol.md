# Codex Sync protocol and edge cases

## Contents

1. Local and shared state
2. Conversation reconciliation
3. Selection events
4. Skill reconciliation
5. Device reports and cold start
6. Syncthing project folders
7. Git transport
8. Scheduler and locking
9. Security and portability boundaries
10. Conflict recovery

## 1. Local and shared state

```text
vault/
  .codex-sync/
    vault.json
    maintenance.json
    selections/<device>.json
    project-catalogs/<device>.json
    device-reports/<device>.json
  conversations/<thread-id>/
    metadata.json
    metadata/<device>.json
    canonical.jsonl
    heads/<device>.jsonl
    archived-heads/...
    conflict.json
  skills/<collection>/...
  conflicts/skills/<collection>/...
```

Local-only state lives under `~/.codex-sync`:

- `config.json`: device ID, local vault path, Codex home, sources, projects, and schedule settings;
- `projectBindings` and `pendingProjects` in the config hold local decisions and unresolved candidates.
- `views/<device>/<thread-hash>.json` records the source and local roots, lengths and digests of the exact shared and local prefixes.
- `state/`: last synchronized skill hashes for three-way comparison;
- `conflicts/conversations/`: local history backups created during explicit resolution;
- scheduler specification and local operation lock.

Never synchronize local config or base state between devices. They contain device-specific paths and identity.

## 2. Conversation reconciliation

Treat Codex rollout JSONL as append-only. Read a snapshot once and keep byte offsets of completed turns. A partial final record stays local. Ordinary import skips that destination while the record is incomplete.

Before publishing, validate syntax, event semantics, and desktop projection compatibility. Pair every `custom_tool_call`/`function_call` with its output and close every older turn with `task_complete` or `turn_aborted`. A repaired abort must match Codex's native projection shape: an associated `<turn_aborted>` developer marker followed by `reason: "interrupted"`, numeric `completed_at`, and numeric `duration_ms`. Treat calls belonging to the latest open turn as transient. Never publish that active turn; if the prefix before its `task_started` event is independently stable, publish that completed prefix as a checkpoint. This prevents long-running Goals from starving sync when a new turn starts immediately after each completion.

Each device publishes its stable local snapshot to `heads/<device>.jsonl`. Require at least one `task_started` with a matching `task_complete` and all pending calls paired with outputs of the correct kind and ID. A pause, a final answer or an interruption alone cannot advance the snapshot. Preserve the exact bytes through the last eligible record, including line endings. Older versions normalized line endings and removed empty lines. If this produces different histories, preserve both copies and inspect the conflict.

- when every shorter head is a byte prefix of the longest, promote the longest to `canonical.jsonl`;
- when any pair diverges, retain the existing canonical, preserve all heads, and write `conflict.json`;
- never interleave turns or invent a merged event order.

Ignore semantically incomplete or projection-unsafe heads and canonical files. Continue skill and project synchronization instead of failing the entire run. Once a valid longer head arrives, it can replace an invalid old canonical without treating the invalid copies as merge candidates.

Import only a semantically complete canonical into the platform-appropriate `~/.codex/sessions/YYYY/MM/DD` path. Update that thread in `state_5.sqlite`, `session_index.jsonl`, and an existing local desktop catalog row. Do not copy database files between devices.

**Paginated forks.** Record the digest of the inherited parent range in `parentSha256`. Require the same parent ID, completed prefix, record count and digest. A path change can move the end of that range in bytes. Render the verified prefix with the parent's own mapping to calculate the local `history_base.end_byte_offset`. When a new fork originates on a mapped device, locate the same boundary in the shared parent by record count and verify the local bytes before first publication. Later parent turns lie outside this comparison.

On the first import of a paginated fork the local Codex history index must already cover its parent range. If needed, resume the parent once, release the client and retry. Defer missing or conflicting parents, unverified boundaries and multi-level dependencies. A loaded client can retain older context. See [Chat IDs, versions, and forks](../docs/chat-history.md).

Keep `metadata.json` portable and stable. Each device writes an allowlist of portable fields to `metadata/<device>.json`. Associate the title and preview with the exported bytes using `snapshotSha256`. While a later turn runs, reuse display fields for that exact digest or derive them from the completed history. Ignore unrelated or unversioned display fields on import. Keep complete SQLite rows and live rollout paths local. Repairs update the local indexes and use the normal publication checks on the next sync.

### Project paths and shared history

The initial `metadata.json` records a source workspace root and device. When available it includes a separate Syncthing project folder ID and root, a normalized Git remote digest or a directory identity digest. Existing rollouts can already contain Git metadata. Keep discovery candidates and binding decisions local. Prefer a revalidated binding or path map, then the project folder, then a unique Git checkout. Incomplete searches and multiple clones need review. Never choose a checkout by branch, commit or name alone. See [finding local projects](usage.md#find-a-local-project).

On import, render a device-local rollout. Map only `cwd` and `runtime_workspace_roots` in `session_meta` and `thread_settings_applied.thread_settings`. Preserve nested paths, message text, historical tool arguments, whitespace and line endings. Validate the initial directory and active settings against the real local root. Update the local indexes and associate the thread with a matching project on compatible Codex stores. Unavailable destinations stay in the vault while unrelated chats continue.

Before publishing a mapped rollout, verify the local prefix against the saved digest. Recover the exact original prefix from a verified canonical or device head. Translate only newly completed settings back to the original root and check that a forward translation reproduces the local bytes. Advance the saved digests after publication. If verification fails, keep both copies and warn. A shared prefix never changes just because another device uses a longer directory name.

## 3. Selection events

The local `conversationMode` controls discovery. New profiles use `all`. Configurations created before this setting retain `selected` behavior. In `all`, each run combines indexed local chats, standard rollout files in `sessions/` and published chat directories in the vault. Skip automatic publication for archived chats, background tasks and forks that reference an explicitly excluded parent. In `selected`, only explicit selection events participate. Set the mode independently on each device.

Automatic discovery never writes a selection event. Merge manual events first, then apply the local default only to IDs with no event. This lets an exclusion survive a restart, a project scan or a mode change. `pull` and standalone reports leave newly discovered local chats private until their first export. See [chat sync settings](usage.md#choose-which-chats-to-sync).

Store per-device selection events in `.codex-sync/selections`. Merge by `updatedAt`, with device ID as a deterministic tie-breaker. A selection stays local until a completed snapshot exists. Share only the ID, selected flag and event timestamp under the originating device. Publish a deselection only for a previously shared ID.

- keep device clocks synchronized;
- use a unique device ID per installation;
- treat unselect as stopping future synchronization, not deleting exported content;
- reissue select/unselect after correcting a clock skew.

## 4. Skill reconciliation

At initialization, `skillSources` maps the Codex skills path and any existing standard Agents and Hermes skills paths to named directories in the vault. The Codex path can receive files even when it does not exist yet. Each sync walks the saved paths and applies the same exclusions on both sides. `skills discover` only lists candidates. Removing a path preserves both copies and upgrades keep the saved path list. See [personal skill paths](usage.md#synchronize-personal-skills).

Compare local hash, vault hash, and the last successful local base hash for each relative file:

- equal local and vault -> record the common base;
- one side equals base -> copy the changed side;
- one side is absent -> restore/copy the existing side because deletion is non-propagating;
- both sides changed differently -> preserve originals and write conflict copies.

Skip symlinks because targets and permissions are not portable. Exclude `.system`, plugin caches, `.git`, `node_modules`, `__pycache__`, and generated Codex Sync conflict copies.

Keep ecosystems in separate collections. `skills/hermes/foo` can be centrally stored without installing it into Codex on every device.

Case-only file or directory names are unsafe across Windows and default macOS filesystems. Normalize them before synchronization.

## 5. Device reports and cold start

`device report` applies the same selection and completion checks as sync. It publishes platform, Node version, protocol revision, script SHA-256, eligible task health, registered projects, configured collection counts, scheduler state and the last run's result. Detailed warnings, errors and local paths for the vault and skill roots stay local. A normal sync includes its own result before transport commit. If that commit fails, it marks the run failed. `device list` reads all propagated reports. Verify the script hash as well as the revision on every writer. Earlier clients can still publish private metadata, and upgrades do not erase previously shared data.

The first sync on a new device usually follows these steps.

1. Merge local and remote selections.
2. Look for eligible local snapshots to export.
3. Reconcile and import available completed histories.
4. Publish eligible selection events and process enabled skill collections.
5. Publish the project catalog and device report.

Consequently, the first result can show `conversationsPushed: 0` and `conversationsPulled: 1`. A second sync publishes the newly imported local head. This is expected, not data loss.

`scriptSha256` covers the concatenated bytes of `codexsync.mjs`, `project-paths.mjs` and `history-paths.mjs`, in that order. A report proves the explicit bootstrap reached the reporting step. To prove automatic scheduling, verify the scheduler's last result and observe a later report or head timestamp.

## 6. Syncthing project folders

Conversation/skill vault synchronization works whenever an external tool keeps the vault directory synchronized; Codex Sync does not require the Syncthing executable for this core path.

The executable is required for Syncthing folder administration, `syncthing add-device`, rescans and automatic project sharing. Local path discovery, binding and deferral work without it. Store its device-specific executable path only in local config.

Register each project as a sibling independent Syncthing folder pointing at its real path. Reject parent/child overlaps. Generate the folder ID once on the originating device; other devices accept the advertised ID and choose local paths.

`project add` selects each non-archived local thread whose `cwd` is the project root or a descendant unless `--no-tasks` is set. Local discovery can inspect all projects. Per-device files under `.codex-sync/project-catalogs/` list only selected tasks with completed history. Explicit folder registrations still advertise the folder ID, label, source path, ignore patterns and Syncthing device ID even when no task is shared. A target acceptance records an explicit source-to-local path map before importing tasks and registers the local root with Codex. Path matching is separator-aware and boundary-aware so `F:\Projects\MUON` maps safely to `/Volumes/Lab/MUON` without also matching a sibling such as `MUON-old`.

Transport-level `.sync-conflict-*` files indicate Syncthing observed concurrent changes outside a single reconciled view. Preserve them and resolve manually before resuming automatic sync.

## 7. Git transport

Before reconciliation, run `git pull --rebase --autostash` when an upstream exists. After reconciliation, stage only Codex Sync vault paths, commit when changed, and push only with an upstream.

Stop on any Git error. Never reset, force-push, or auto-resolve a Git conflict. Do not expose conversation data through a public repository.

## 8. Scheduler and locking

In v0.3.0, a file arriving in the vault does not start an import. The [event-driven sync proposal](../docs/event-driven-sync.md) describes a future alternative to scheduled runs.

Use Task Scheduler on Windows and a per-user LaunchAgent on macOS. Store the exact Node executable, skill script, and config path in the scheduler definition. Record every non-dry automatic result under local `~/.codex-sync/runs/<device>-last.json`.

Use a local operation lock to suppress overlapping runs on one device. The lock cannot serialize disconnected devices; protocol-level heads and three-way hashes provide cross-device safety.

Create `.codex-sync/maintenance.json` before repairs, protocol migrations, or fleet upgrades. New clients refuse normal writes while it exists; use `--force` only for the one controlled maintenance write. Older clients do not understand this marker, so disable their schedulers before reconnecting them.

Report local rollout health separately from vault health. During maintenance, show unsafe heads without failing the local repair gate. Outside maintenance, make `doctor` fail until the canonical and every device head are stable; this prevents a healthy Win A from masking stale corrupted heads elsewhere.

Reinstall the scheduler after Node moves, the skill path changes, the config path changes, or the interval changes. A mapped, removable, or network drive must be mounted in the scheduler's user context.

## 9. Security and portability boundaries

Include only selected rollout JSONL, portable thread metadata, user skill contents, selections, project registrations, and device reports.

Exclude:

- `auth.json`, API keys, installation IDs, and device credentials;
- `config.toml`, full SQLite/WAL databases, logs, caches, and models;
- attachments and generated images;
- system and plugin-managed skill caches;
- arbitrary project contents unless registered separately.

Conversation bodies and skill contents remain plaintext in the vault. Use trusted encrypted endpoints, an encrypted container, or a private Git repository.

## 10. Conflict recovery

### Conversation

1. Stop editing the task on every device.
2. Inspect `conflict.json` and hash every file in `heads/`.
3. Choose the one history that should continue.
4. On each affected device run:

```text
node <skill-dir>/scripts/codexsync.mjs conversation resolve <thread-id> --from-device <chosen-device>
```

5. Sync again on each device and require `conflict.json` to disappear.

Resolution archives nonchosen vault heads and backs up a differing local history under `~/.codex-sync/conflicts/conversations` before replacement.

### Interrupted tool call or stale turn

1. Disable the scheduler and pause the transport folder.
2. Back up the rollout, state database, session index, desktop catalog database, and vault task directory.
3. Run `conversation audit <id>`.
4. Run `conversation repair <id> --title <known-title>`. The repair appends an explicit interrupted-output placeholder and aborts only stale older turns using Codex's native projection-compatible event shape; it does not fabricate the original output or close the currently executing turn.
5. Require zero persistent dangling calls, zero stale open turns, zero projection-unsafe abort events, and consistent titles across indexes.
6. Leave invalid old heads quarantined until a stable local final turn publishes a valid replacement canonical.

### Skill file

1. Stop automatic runs if edits are ongoing.
2. Compare the local original, vault original, and files under `vault/conflicts/skills`.
3. Write the intentionally chosen or manually merged content to both the configured local root and vault path.
4. Remove only obsolete conflict copies after backup.
5. Run sync twice and require zero new skill conflicts.

### Stale operation lock

Codex Sync considers a local operation lock stale after its safety interval. Before removing a lock manually, confirm no scheduler or interactive Codex Sync process is still running.
