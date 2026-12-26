# Chat IDs, versions, and forks

A chat ID identifies a thread. Two devices can hold different histories under the same ID after both continue offline. A fork gets a new ID and can still depend on specific bytes of the original thread.

These examples use synthetic conversations from Codex 0.178.0 and Codex Sync 0.3.0 on Linux. Two isolated Codex homes exchanged files through Syncthing 1.29.5. A local model stub recorded which messages Codex sent on the next turn.

## How v0.3.0 compares two copies

Codex records events in a JSONL file called a rollout. For each selected thread, each device publishes its own stable snapshot in `conversations/<thread-id>/heads/<device>.jsonl`. A snapshot can end just before an active turn.

The [prefix comparison](https://github.com/nonameTAT/codex-sync/blob/cd4480297a175337b6172d49c910d822f6639357/scripts/codexsync.mjs#L123) asks whether every byte of the shorter snapshot matches the beginning of the longer one. The snapshot reader drops empty lines, normalizes line endings to LF and skips an incomplete final record. It preserves formatting, timestamps and event IDs inside each complete line.

Each letter below represents a complete record.

| Device A | Device B | Decision |
| --- | --- | --- |
| `ABC` | `ABC` | The snapshots agree. |
| `ABC` | `ABCDE` | B extends A. Use B. |
| `ABCF` | `ABCDE` | Both continued after C. Keep both heads and record a conflict. |

All valid heads must be compatible before the longest becomes `canonical.jsonl`. On divergence, the [reconciler](https://github.com/nonameTAT/codex-sync/blob/cd4480297a175337b6172d49c910d822f6639357/scripts/codexsync.mjs#L1141) leaves any existing canonical in place. A stable older canonical can still reach the import step.

## When Codex Sync writes to a device

After the vault files arrive, the receiver runs `sync` or `pull`. The [importer](https://github.com/nonameTAT/codex-sync/blob/cd4480297a175337b6172d49c910d822f6639357/scripts/codexsync.mjs#L1220) checks the canonical snapshot and compares it with the local rollout. A `push` skips this step.

| Local rollout | Ordinary import |
| --- | --- |
| Missing | Create the rollout and update the indexes. |
| A strict prefix of the incoming snapshot | Replace it with the longer snapshot and update the indexes. |
| Identical file, or already further along the same history | Keep the file and refresh the indexes. |
| Diverged | Keep the local file and report a conflict. |

Manual [conflict resolution](https://github.com/nonameTAT/codex-sync/blob/cd4480297a175337b6172d49c910d822f6639357/scripts/codexsync.mjs#L1678) backs up a differing local rollout and replaces it with the chosen head. It can leave stale entries in the local paginated history. In one test, the next model request used the chosen A branch while `thread/turns/list` still showed B.

## Why a fork needs the right parent

In the test, both copies of Chat 001 shared 14 complete records ending at byte 36,222. Each device continued independently and then forked its local copy. The chat labels below stand in for real thread IDs.

```text
Chat 001 on A   [ shared history ][ Apple ]          41,471 bytes
               └─ Chat 002 inherits 23 records from A

Chat 001 on B   [ shared history ][ Berry       ]    43,353 bytes
               └─ Chat 003 inherits 25 records from B
```

Chat 002 stored this reference in the first record of its own rollout.

```json
{
  "history_mode": "paginated",
  "history_base": {
    "thread_id": "Chat 001",
    "end_ordinal_exclusive": 23,
    "end_byte_offset": 41471
  }
}
```

The fork inherits records 0 through 22 from the parent. Its byte range begins at zero and stops just before offset 41,471. These are offsets into the original parent file. Converting line endings can move the boundary.

| What reached the receiver | Observed result |
| --- | --- |
| A child without its parent | The child appeared in the list. Resume failed with `missing source rollout`. |
| Chat 003 on A | The requested 43,353 bytes exceeded A's 41,471-byte parent. Resume failed. |
| Chat 002 on B | Offset 41,471 fell inside a record on B. Resume succeeded, but the next model request included Berry instead of Apple. |
| A child with its matching parent in a separate control test | Opening the child first showed only its new turns. Resuming the parent restored the inherited turns in the paginated view. |

For a fork, verify the exact parent prefix and its record boundary at each level of the chain. A parent may have acquired newer turns beyond the cutoff. Those later turns do not affect the inherited prefix. The [project path implementation](../references/protocol.md#project-paths-and-shared-history) verifies a single parent range and recalculates its local byte boundary. Deeper chains wait for verification.

## A loaded chat can keep old context

In two runs, B opened the original chat and left it idle. A finished another turn. B received the new vault files and ran `pull`. Both runs used the same project path on A and B.

| State of B's app-server during import | Next request from B | After restart |
| --- | --- | --- |
| Thread still loaded | Missed A's new turn even though B's rollout matched A byte for byte | B's subsequent turn was absent from the saved history. |
| App-server stopped before import and restarted after | Included A's new turn | Both new turns were present in order. |

In a follow-up run, B's app-server kept running. After the client called `thread/unsubscribe`, we waited for `thread/closed` and confirmed the thread had left that server's `thread/loaded/list`. The import, next turn and restart all preserved the expected history. Release took about 60 seconds in one run with default settings. A second app-server using the same store had reported the thread as unloaded even while the first still held it. Neither a fixed delay nor a separate process's empty list establishes exclusive access.

With v0.3.0, stop editing on both devices and close clients that hold the destination thread before importing. Keep a backup before resolving a conflict. Check the resumed history before continuing. If the expected parent or branch is missing, preserve both copies and pause that chat's sync.

The [event-driven sync proposal](event-driven-sync.md) describes how to check these conditions before automatic writeback.
