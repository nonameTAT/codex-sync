# Roadmap

**English** | [简体中文](roadmap.zh-CN.md)

**First release goal for this fork** — Choose what to sync once. Finish a turn on A, continue the same chat on B, then switch back to A. No manual sync command should be needed between devices.

Version 0.3.0 already exports selected chats to a folder, compares device snapshots and updates local indexes. A 27-turn round trip passed with two isolated Linux profiles, Syncthing, Codex CLI and app-server, and simulated model replies. We triggered sync manually. The milestones below are planned work.

## Delivery order

| Milestone | What users get | Release condition |
| --- | --- | --- |
| 1 · Safe imports | Only completed history within the chosen scope leaves a device. Unsafe updates wait. | No leaked prompts, lost turns or mismatched parent histories in the [regression cases](chat-history.md). |
| 2 · Automatic handoff | A background worker on each device reacts to completed turns and incoming files. | Pass the two-device checklist below. Milestones 1 and 2 make up the first release. |
| 3 · Keep One | Choose a branch once and have every device honor that decision. | An offline peer reconnects without reviving the same conflict or losing newer work. |
| 4 · Keep Both | Continue the two branches as separate chats on either device. | Each branch survives a round trip and restart with the correct context. Feasibility is still open. |

## First release

### 1. Make writeback safe

- Include existing and new non-archived chats across projects by default. Support individual exclusions and a manual selection mode. Keep excluded titles, paths and IDs out of shared catalogs and unfinished prompts out of metadata, previews and reports.
- Verify each fork's parent bytes and record boundaries. If a required parent is outside the selected scope, explain what is missing and wait. Never expand the selection silently.
- **First engineering task** — reproduce the [loaded-chat failure](chat-history.md#a-loaded-chat-can-keep-old-context) in an automated test. By default, stage incoming changes until all clients using the destination store have stopped and exclusive access can be established. Never force a client to quit.
- Apply the same checks to background, CLI and Skill imports. Recheck local changes before replacement. Back up the rollout, recover interrupted index updates and honor the receiving device's project path. On divergence, keep both snapshots and pause only that chat.

### 2. Automate the normal round trip

Keep Syncthing and the folder vault. Follow the [event-driven design](event-driven-sync.md). Watch session and vault changes, verify content revisions and retry when a dependency arrives or a client releases the store. Reconcile after startup, wake or reconnect. Show whether a revision is received, waiting, applied or verified on resume.

Start with a long-running Linux `systemd --user` service. Validate Windows and macOS background workers separately. Keep the CLI and the Codex Sync Skill for status, recovery and manual control. New profiles sync personal skills by default and allow users to exclude individual directories.

**Release checklist** — Run with two physical devices including Linux, different project paths and at least two Codex clients.

- [ ] Finish a turn on A, continue on B, then return to A without issuing a sync command. A single chat contains every turn in order.
- [ ] While B holds the chat, its file stays untouched. After release and restart, paginated history and the next model request contain the expected turns.
- [ ] Duplicate or out-of-order events, missing files, a restart during import and reconnects cause no duplicate chats, feedback loops or lost updates.
- [ ] Unselected and unfinished test prompts never appear anywhere in the vault. A wrong parent or an offline edit on both devices blocks that chat's import.
- [ ] Upgrading a test vault preserves the selected chats and backups. Incompatible versions cannot write to it concurrently.

## After the first release

**Keep One.** Tie the decision to the exact competing revisions and archive the unchosen copy. If a returning peer has additional edits, preserve them and request a new decision.

**Keep Both.** First prove that each branch can carry its own complete history or a verified chain of parents. A new thread ID alone cannot guarantee this. Until both branches pass resume and restart tests, keep the snapshots available for recovery.

**Always-open clients.** Test coordinated thread release with a known app-server. A separate server's empty loaded list cannot prove the store is free. Require a way to prevent another client reopening the chat during import before enabling this by default.

## Outside the first release

Live task migration, automatic interleaving of divergent conversations, a custom transport and a dashboard are out of scope. Existing Git transport and project-file features remain separate from the automatic chat workflow.
