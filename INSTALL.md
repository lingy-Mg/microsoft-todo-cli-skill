# 安装和管理 Microsoft To Do Skill

直接克隆仓库时，将它作为 Codex 项目打开，再输入 `$microsoft-todo 帮我查今天到期和逾期的任务`。Codex 会自动发现项目里的 Skill。首次执行 `node todo.mjs auth login`，默认申请读写权限并创建或复用「AI 专用待办」。已有登录但尚未绑定时可执行 `node todo.mjs default on`。 [Codex 技能发现](https://learn.chatgpt.com/docs/build-skills#where-codex-loads-local-skills)

## 从公开仓库安装到别的项目

在目标项目的终端运行以下命令。Windows PowerShell 可用 `npx.cmd`。本项目验证过的 Vercel Skills CLI `1.10.1` 需要 Node.js 22.20 或更新版本；Skill 自带的 To Do CLI 需要 Node.js 20 或更新版本。 [Vercel Skills CLI 手册](https://github.com/vercel-labs/skills/blob/main/docs/commands.md)

```sh
npx skills add lingy-Mg/microsoft-todo-cli-skill --skill microsoft-todo --agent codex
```

完整技能包会装到目标项目的 `.agents/skills/microsoft-todo/`，包含 `SKILL.md`、参考文档和 `scripts/todo.mjs`。在 Codex 中打开该项目后，使用同一个 `$microsoft-todo` 名称。可以先核对脚本路径和状态目录，再在新副本上登录。不同状态目录有独立的登录缓存和默认清单设置，同一账号的副本默认复用同一张远程专用清单。

```sh
node ./.agents/skills/microsoft-todo/scripts/todo.mjs doctor
node ./.agents/skills/microsoft-todo/scripts/todo.mjs auth login
node ./.agents/skills/microsoft-todo/scripts/todo.mjs default status
```

平时直接用 `today`，单次查看其他清单用 `today --list '工作'`，明确跨清单查询用 `today --all-lists`。只有需要长期取消默认设置时才运行 `default off`，此操作保留所有任务。首次登录前取消默认设置会跳过建清单，登录默认申请只读权限，写入需加 `--write`。重新开启用 `default on`。详见 [默认清单](README.md#默认清单)。

支持 Agent Skills 的其他本地客户端可以用 Skills CLI 选中对应的 `--agent`，或复制整个 `microsoft-todo` 文件夹到该客户端的技能目录。它们需要能从本机运行 Node.js。 [Agent Skills 标准](https://agentskills.io/specification)

## 查看、更新和卸载

在目标项目中运行对应命令。通过 GitHub 安装的副本可用 `update` 跟进仓库版本。从本地目录安装的副本可再次用 `add` 指向源目录更新。

```sh
npx skills list --agent codex
npx skills update microsoft-todo --project
npx skills remove microsoft-todo
```

卸载时指定技能名并省略 `--agent`，让管理器移除目标项目共享目录里的技能副本。`skills list --agent codex` 可再次确认。要一并清除这个副本的登录，先用已安装脚本执行 `auth logout`。项目里的登录保存在项目的 `.todo-state/`，技能升级不会把它打进安装包。 [共享目录的卸载行为](https://github.com/vercel-labs/skills/issues/810)

## 可选的用户级安装

要让同一份技能出现在 Codex 的各个项目里，在安装命令中加入 `--global`。Codex 的用户技能目录是 `~/.agents/skills/`。查看、更新和卸载这个副本时也使用 `--global`。若项目和用户级目录同时有同名技能，Codex 可能会同时显示两份。 [Codex 技能范围](https://learn.chatgpt.com/docs/build-skills#where-codex-loads-local-skills)

`doctor` 显示当前副本实际使用的状态目录。需要多个副本复用同一个已有登录时，在启动 CLI 或 AI 客户端的进程环境里把 `TODO_STATE_DIR` 设为原项目 `.todo-state` 的绝对路径。Windows 登录缓存绑定当前 Windows 用户。
