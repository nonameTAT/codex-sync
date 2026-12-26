# Testing a conversation handoff

Run these tests from the repository root on Linux with Node.js 24 and `codex` 0.178.0 on `PATH`. The fixture checks the Codex version because it relies on this release's paginated history API and persistence behavior. The regular `npm run check` suite works without a Codex installation.

```sh
codex --version
npm run test:app-server
```

The command runs the [loaded chat regression](../scripts/integration/loaded-chat.mjs) in baseline mode, the [publication test](../scripts/integration/publication.mjs) and the [project path tests](../scripts/integration/project-paths.mjs). **A passing baseline means the known loaded-chat bug was reproduced.** Close the receiving client before importing.

Each scenario creates two temporary homes with separate Codex profiles and vaults. The first two tests use a common project path. Real `codex app-server` processes use a recording Responses stub listening on the loopback interface. The fixture supplies synthetic messages and its own environment. It needs no login, API key or network model. Directory copies simulate delivery of the vault, so Syncthing timing and file ordering are outside the test. The fixture removes the profiles on exit.

## Loaded and released chats

A completes turn A1 and B imports it. B resumes the chat. The test checks that the same app-server lists the thread in `thread/loaded/list` while `thread/read` reports `idle`. A completes A2. The three cases vary when B imports A2 and whether B releases its thread first. B then asks B3.

The following results were reproduced on Codex Sync 0.3.0 (`cd44802`) with Linux, Node.js 24.22.3 and Codex CLI 0.178.0. Each label represents the prompt and its reply, except B3 in the request column where only the prompt exists.

| B before asking B3 | B's file | Actual request | File and paginated history after restart |
| --- | --- | --- | --- |
| Stop app-server, import, restart and resume | A1, A2 | A1, A2, B3 | A1, A2, B3 |
| Keep loaded, skip second import | A1 | A1, B3 | A1, B3 |
| Keep loaded and import | A1, A2 | **A1, B3** | **A1, A2** |

Each import must produce byte-identical rollouts. The stub requires full request input. The test compares ordered message markers, restarts B and reads `thread/turns/list` one turn at a time through the final page. Missing, repeated or reordered messages fail the comparison. Repeated turn IDs and cursor loops also fail.

To require **correct** behavior in all three cases, run the strict assertion directly.

```sh
node scripts/integration/loaded-chat.mjs
```

On 0.3.0 this exits with status 1 at `loaded model context` after printing all three observations. To reproduce just the expected failure pattern with both controls passing, add `--baseline`. An unrelated failure fails both modes. When imports are deferred for loaded threads, update the loaded case to check for unchanged files and indexes, release the thread, retry the import, then require all three turns.

## Publication while a turn is running

```sh
node scripts/integration/publication.mjs
```

The test leaves both devices in the default `all` mode and excludes one unrelated chat. It never explicitly selects the chat being handed off. The stub holds the first and second replies until local prompts are persisted. At each pause the test scans filenames and bytes in both vaults, including reports from the receiver. It expects the first turn to remain local, the second to leave the first snapshot unchanged and the excluded chat to stay private. Once both turns finish, B resumes the chat and sends a follow-up. Both exchanges must appear exactly once in order in the paginated history and in the recorded request.

## Different project paths and forks

```sh
node scripts/integration/project-paths.mjs
```

The Git case makes A's source path unavailable on B. B has a renamed checkout one commit ahead, an SSH remote matching A's HTTPS remote and an unrelated project with A's directory name. No path map is supplied. A → B → A → B must keep one thread, the exact shared prefix, the correct project and every exchange. The test checks `thread/list` with directory and project filters, `project/list`, `thread/resume` without overrides, a real `pwd`, a settings change to another subdirectory, restart and the full model input.

An existing copy is also moved to a longer directory and then a shorter one after the receiving client has already indexed the history. Each restart must show the same turns and the new local path.

The fork case uses explicit mappings with different path lengths. Both devices fork the same parent. The first child must wait for the receiving client's parent index. On both devices, the child must include inherited messages in paginated history and in the next request. An unfinished child blocks a parent move. Once the histories are complete, both children must retain the correct boundary when the parent moves.

The agent case puts the target checkout outside normal search roots. A test wrapper routes the real ephemeral `codex exec` to the loopback stub, which returns a controlled candidate. The test checks the structured request and that the CLI verifies the repository and remembers the binding. It exercises integration with Codex CLI. It does not measure a model's ability to search.
