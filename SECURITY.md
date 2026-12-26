# Security and privacy

**English** | [简体中文](SECURITY.zh-CN.md)

## Reporting a vulnerability

Use GitHub's private security-advisory flow for vulnerabilities or suspected data exposure. Do not open a public issue containing conversation text, local paths, device identifiers, credentials, or vault contents.

Include the affected Codex Sync version, platform, reproduction steps using synthetic data, and the expected security boundary. Remove secrets before attaching logs.

Before every push or release, run `npm run privacy:scan`. If a credential has already reached Git history or a remote, revoke or rotate it; deleting it in a later commit is not sufficient.

## Data model

New Codex Sync profiles share completed history from all ordinary non-archived chats across projects by default. This includes chats created before setup. Review `codexsync conversation list` and exclude private chats with `codexsync conversation unselect <id>` before the first sync. For manual selection, initialize with `--conversation-mode selected`. Older profiles keep manual selection until switched.

New profiles also sync the Codex skills directory and detected Agents and Hermes skill directories by default. This includes scripts and supporting files. Review `codexsync skills list` and use `codexsync skills remove <name>` to keep a directory local before the first sync. Both bootstrap scripts sync immediately, so configure exclusions before running them. Upgrades preserve existing paths and exclusions.

Project discovery can invoke an ephemeral read-only Codex CLI agent during `pull` and `sync`, including unattended runs. The request lists project names, relative subdirectories and local search roots. It omits chat text, thread IDs and raw remotes. The model provider may see paths and files the agent inspects. The agent ignores the user's Codex configuration and can use the default provider and local authentication. To keep discovery entirely local, set `CODEX_SYNC_NO_AGENT=1` in the environment of the bootstrap, CLI or scheduled task, or pass `--no-agent` to a single sync or pull.

The vault may contain plaintext conversation bodies and source code. Codex Sync does not encrypt the vault. Use encrypted disks, trusted Syncthing peers, or a private Git repository with appropriate access controls.

Codex Sync must not copy:

- Codex authentication or API credentials;
- complete Codex databases or WAL files;
- local configuration containing installation identity;
- logs, caches, models, attachments, or plugin/system skill caches;
- private keys, environment files, or unrelated project directories.

## Operational safety

- Back up rollout and index state before repair.
- Disable old schedulers before reconnecting devices during a protocol migration.
- Use maintenance mode for repair and fleet upgrades.
- Never force-reset or force-push a Git vault.
- Treat unexpected `.sync-conflict-*` files as a transport incident.
- Review `device report` output before sharing it outside a trusted vault because it can contain local paths.

## Supported versions

Security fixes are applied to the latest version on the default branch. Older snapshots should be upgraded before troubleshooting.
