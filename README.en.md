# Microsoft To Do CLI + Skill

[简体中文](README.md) · [MIT license](LICENSE)

Run Microsoft To Do from a local terminal or an agent that supports Agent Skills. The Node.js 20+ runtime calls Microsoft Graph v1.0 directly and returns compact JSON. The CLI runs without npm dependencies or an MCP server.

## Run from a terminal

```sh
git clone https://github.com/lingy-Mg/microsoft-todo-cli-skill.git
cd microsoft-todo-cli-skill
node todo.mjs auth login
node todo.mjs today
```

The first login prints a Microsoft verification URL and a one-time device code. It requests the delegated `Tasks.ReadWrite` permission and creates or reuses a default list named `AI 专用待办` (AI To Do). For a read-only login, first run `node todo.mjs default off`, then `node todo.mjs auth login`. Explicit list names and IDs can override the default for a command.

```sh
node todo.mjs add 'Send the report' --due tomorrow --reminder 09:00
node todo.mjs find 'report' --list 'Work'
node todo.mjs today --all-lists
node todo.mjs done 'Send the report'
```

`--all-lists` expands a read to other lists. `--all` controls pagination within the current selection. Use `node todo.mjs help` for checklist items, linked resources, attachments, batch writes and delta queries. Chinese relative dates such as `明天` and `下周一` also work.

## Install the Skill

Run this from the project where you want to use Codex.

```sh
npx skills add lingy-Mg/microsoft-todo-cli-skill --skill microsoft-todo --agent codex
node ./.agents/skills/microsoft-todo/scripts/todo.mjs auth login
```

Then invoke `$microsoft-todo` in Codex. The [installation guide](INSTALL.md) covers updates, removal, user-level scope and other agents. The [CLI reference](.agents/skills/microsoft-todo/references/cli.md) has task, batch and attachment examples.

## Local credentials and tests

`node todo.mjs doctor` shows the runtime and credential-cache location. The Windows cache is protected by DPAPI for the current user; other systems use user-only file permissions. `node todo.mjs auth logout` clears the credentials for this installation. [Microsoft device-code flow](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-device-code)

Run `node --test` to exercise the packaged CLI against a mocked Graph API. Live smoke tests with synthetic data also verified text notes and upload/download round trips for TXT, PNG and PDF, including a PNG over 3 MB. [Microsoft Graph attachment documentation](https://learn.microsoft.com/en-us/graph/todo-attachments)

Microsoft has scheduled the standalone To Do apps to retire on June 30, 2027. The API has a separate retirement timeline. [Microsoft transition notice](https://support.microsoft.com/en-us/planner/to-do-to-planner)
