# Event-driven sync proposal

**This is a proposed design.** Codex Sync 0.3.0 imports chats when `sync` or `pull` runs. The proposal covers selected chats in a folder vault. Skill synchronization and Git transport remain independent.

The goal is to open a completed chat on another device without running a command or waiting for a scheduled job. A notification starts a check. The receiver decides when it can safely write.

```text
Device A             Local vault A       Local vault B            Device B
turn completes
  └─ publish ──────> snapshot + manifest
                           └─ Syncthing ─> files arrive
                                                └─ notify ─────> verify version
                                                                    ├─ apply
                                                                    ├─ wait
                                                                    └─ conflict
```

## Detect a completed turn

Run one background worker per device. Watch the local session directories and the vault. Coalesce changes by thread ID, then read the current files. Directory watches tolerate file replacement better than a watch on a single file. See the [Node.js file watching caveats](https://nodejs.org/docs/latest-v22.x/api/fs.html#caveats).

On the sending side, publish only through the latest complete turn with matched tool outputs. A pause in file writes can occur while the model is still working. If the first turn is pending, withhold its title and preview as well. Apply the same rule to selection records, project catalogs and reports.

On the receiving side, a vault change wakes the worker. With Syncthing, a successful [ItemFinished](https://docs.syncthing.net/events/itemfinished.html) event for a relevant file update can also wake it. [RemoteIndexUpdated](https://docs.syncthing.net/events/remoteindexupdated.html) only tells us that a peer announced changes. One chat can arrive as several files in any order.

## Identify the version

Each device publishes its own manifest for a thread. Write the snapshot and its metadata first, then the manifest. A receiver verifies all referenced bytes even if it sees the manifest first.

| Field | Purpose |
| --- | --- |
| Thread ID | Group copies of the same chat across devices. |
| Snapshot digest and byte length | Identify the exact completed JSONL bytes and detect partial transfers. |
| Metadata digest | Ensure the title, preview and other portable fields belong to this revision. |
| Parent dependencies | For every inherited range, record the parent ID, exclusive record and byte cutoffs, and the digest of the exact source prefix. |

Hash a deterministic encoding of these fields to get a revision ID. Exclude device identity, local paths and transfer timestamps. Two offline devices can both call their next version `v8` after leaving `v7`. Content digests distinguish those edits. Byte-prefix comparison and matching parent dependencies establish which history extends the other.

For paginated forks, preserve the original byte ranges. Verify the parent's exact bytes through the recorded offset and check the record count before following the reference. If normalization changed an inherited range, block the import.

Keep each device's last published, pending and applied revisions locally. Derive the candidate from the available device heads on each receiver. This avoids several devices racing to update a shared `canonical.jsonl`. A change to the vault format would need a coordinated upgrade.

## Decide when to write

Process changes for a thread one at a time. Re-read the local version just before writing. If it changed during validation, restart the comparison.

| Condition | Action |
| --- | --- |
| Already applied, or local history extends the incoming history | Skip the body write. Avoid republishing the same imported revision. |
| Same history with a metadata change | Reconcile the changed fields separately. Keep conflicting edits pending. |
| A file or parent is missing, or bytes do not yet match the manifest | Keep the revision pending. Retry on arrival of any dependency. Never silently export an unselected parent. |
| Complete versions diverge, or a verified parent prefix differs | Preserve both histories. Block automatic replacement and surface the conflict. |
| A client holds the chat, or exclusive access is uncertain | Stage the revision locally. Retry when the client releases the chat or exits. |
| All dependencies match, the destination is free and the local history is absent or a strict prefix | Back up the local copy, install the verified snapshot, then refresh the local indexes. |

An idle chat can still hold old model context. The existing operation lock coordinates Codex Sync processes only. Until a client can coordinate safe replacement and reload, keep updates pending while it may hold the thread. See [the loaded-chat test](chat-history.md#a-loaded-chat-can-keep-old-context).

Track **received**, **applied to disk** and **verified after resume** separately. If the process exits between replacing the file and updating indexes, reconcile the on-disk revision and finish the index update before acknowledging it.

## Recover from missed events

Reconcile selected threads on startup, wake, reconnect, watcher failure or a gap in the [Syncthing event stream](https://docs.syncthing.net/rest/events-get.html). Ignore temporary files, reports and the worker's own unchanged writes. Keep manual sync available for recovery. A silent missed notification can delay an update until the next reconciliation.

## Acceptance checks

- A completed turn reaches a closed destination without a manual command. A duplicate event produces no further export.
- A manifest arriving before its data causes no write. Delivery of the last missing file triggers a retry.
- An open destination keeps its original rollout until release. A new local turn during the wait forces another comparison.
- Two divergent parents with the same ID block the wrong fork, even when both files are long enough.
- After a restart, the paginated view and the next model request contain the same expected turns.
