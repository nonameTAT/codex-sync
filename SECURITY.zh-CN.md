# 安全与隐私

[English](SECURITY.md) | **简体中文**

## 报告漏洞

对于漏洞或疑似数据暴露，请使用 GitHub 私有安全公告流程。不要在公开 Issue 中包含会话文本、本地路径、设备标识、凭据或 vault 内容。

请提供受影响的 Codex Sync 版本、平台、使用合成数据的复现步骤，以及预期的安全边界。附加日志前先删除敏感信息。

每次 push 或 release 前运行 `npm run privacy:scan`。如果凭据已经进入 Git 历史或远端，必须撤销或轮换；仅在后续提交中删除并不足够。

## 数据模型

新配置默认同步所有项目中未归档的普通聊天，包括安装前已有的聊天，只发布已完成的历史。首次同步前可运行 `codexsync conversation list` 查看范围，用 `codexsync conversation unselect <id>` 排除私密聊天。如需手动选择，初始化时加上 `--conversation-mode selected`。旧配置在主动切换前保留手选模式。

新配置也默认同步 Codex 的个人 Skills 目录，以及初始化时检测到的 Agents 和 Hermes Skills 目录，包括其中的脚本和配套文件。首次同步前可用 `codexsync skills list` 查看路径，用 `codexsync skills remove <名称>` 排除整个目录。两个引导脚本都会立即执行同步，如需排除目录，请在运行脚本前先配置好。升级会保留原有路径和排除项。

在 `pull` 和 `sync` 期间，包括无人值守的任务，自动发现项目可能会调用临时的只读 Codex CLI agent。请求中包含项目名、相对子目录和本机搜索目录，不附带聊天正文、聊天 ID 或原始 Git 远端地址。模型服务商可能看到路径以及 agent 查看过的文件。该调用忽略用户的 Codex 配置，可能使用默认模型服务商和本机登录凭据。如需让搜索完全在本机完成，请在引导脚本、CLI 或定时任务的运行环境中设置 `CODEX_SYNC_NO_AGENT=1`，也可为单次同步或拉取加上 `--no-agent`。

Vault 可能包含明文会话正文与源码。Codex Sync 不加密 vault。请使用加密磁盘、可信 Syncthing 对等设备或具备适当访问控制的私有 Git 仓库。

Codex Sync 不得复制：

- Codex 身份验证信息或 API 凭据；
- 完整 Codex 数据库或 WAL 文件；
- 包含安装身份的本地配置；
- 日志、缓存、模型、附件或插件/系统 Skill 缓存；
- 私钥、环境文件或无关项目目录。

## 操作安全

- 修复前备份 rollout 与索引状态。
- 协议迁移期间，在重新连接设备前禁用旧调度器。
- 修复和设备集升级必须使用维护模式。
- 不得强制重置或强制推送 Git vault。
- 将意外的 `.sync-conflict-*` 文件视为传输事故。
- `device report` 可能包含本地路径，在可信 vault 外分享前必须检查。

## 支持版本

安全修复应用于默认分支的最新版本。排查问题前应先升级旧快照。
