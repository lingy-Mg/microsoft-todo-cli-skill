# Microsoft To Do CLI + Skill

[English](README.en.md) · [安装与管理](INSTALL.md) · [MIT](LICENSE)

用一个本地 Node.js 脚本操作微软待办。脚本直接访问 Microsoft Graph v1.0，输出单行 JSON。项目只需要 Node.js 20 或更新版本，无需 npm 安装、MCP、后台进程或修改 `PATH`。

## 快速开始

作为独立 CLI 使用时，克隆仓库、登录微软账号，再查询今日待办。

```sh
git clone https://github.com/lingy-Mg/microsoft-todo-cli-skill.git
cd microsoft-todo-cli-skill
node todo.mjs auth login
node todo.mjs today
```

也可以直接把 Skill 装进现有 Codex 项目，然后调用 `$microsoft-todo`。详细步骤见 [安装与管理](INSTALL.md)。

```sh
npx skills add lingy-Mg/microsoft-todo-cli-skill --skill microsoft-todo --agent codex
```

终端会显示微软登录地址和一次性设备代码。默认申请 `Tasks.ReadWrite` 用于创建清单和管理任务。个人账号可指定 `--tenant consumers`，工作或学校账号可指定 `--tenant organizations`。升级后保留已有登录和绑定。旧版本已授权但尚未绑定时，可执行 `node .\todo.mjs default on`。

## 默认清单

不指定清单时，查询、新增、修改和完成都在「AI 专用待办」里进行。**可以直接指定其他清单，无需修改默认设置。** 微软账号授予的任务权限不变。

```powershell
node .\todo.mjs today
node .\todo.mjs today --list '工作'
node .\todo.mjs find '周报' --all-lists
node .\todo.mjs list ls --all-lists --all
node .\todo.mjs add '交周报' --list '工作' --due 明天
```

`--list` 和 `--list-id` 指定本次操作的清单。只读查询支持 `--all-lists` 跨清单查找，`--all` 仅取完当前范围内的结果。跨清单查找后，写入时仍需选定一张清单。

「AI 专用待办」是你在微软待办中能直接看到的独立**清单**。微软应用中的**组**可容纳多张清单，[Graph v1.0 To Do API](https://learn.microsoft.com/en-us/graph/api/resources/todo-overview?view=graph-rest-1.0) 提供的是清单和任务接口。需要在界面上归组时，可以把这张清单拖入[应用里的组](https://support.microsoft.com/en-us/todo/organize-your-lists)。

| 命令 | 效果 |
| --- | --- |
| `node .\todo.mjs default status` | 离线查看设置。enabled 表示是否启用默认清单，bound 表示已有绑定。 |
| `node .\todo.mjs default on` | 设置默认清单，已登录时立即核实或初始化。未登录时等登录完成再建。 |
| `node .\todo.mjs default off` | 持久取消默认清单。恢复跨清单查询和按完整标题唯一匹配，新增默认放到微软内置任务清单。所有清单和任务都保留。 |

初次绑定时只检查清单元数据，复用唯一同名、本人所有且未共享的自定义清单。若存在歧义，请在微软待办中核对并调整名称，再运行 `default on`。默认操作会校验绑定 ID、名称和私有状态，校验失败会停止，避免误查或误写其他清单。此时仍可明确指定其他清单。

以前的 `scope status/on/off` 命令仍可用。开关保存在本地，登出后仍保留，使用同一状态目录的副本共享该设置。取消默认清单后的新登录默认申请只读 `Tasks.Read`，需要写入时用 `auth login --write`。

## 日常用法

以下每行都是独立示例。写入命令会实际修改账号里的任务。

```powershell
node .\todo.mjs add '交周报' --due 明天
node .\todo.mjs add '交申请' --due 下周一 --reminder 09:00
node .\todo.mjs add '回电话' --reminder '明天 15:00'
node .\todo.mjs today --on 明天 --no-overdue
node .\todo.mjs today --overdue-only
node .\todo.mjs find '周报'
node .\todo.mjs show '交周报'
node .\todo.mjs edit '交周报' --due 后天
node .\todo.mjs done '交周报'
node .\todo.mjs reopen '交周报'
node .\todo.mjs add '取快递' --also '买咖啡' --due 今天
node .\todo.mjs done '取快递' --also '买咖啡'
```

查找按关键词匹配，默认只看未完成。完成按完整标题匹配未完成任务，重开只查已完成，详情和修改查全部。重名时返回候选，不执行写入。只有区分同名任务或操作子项等情况才需要 `find '周报' --ids`。

**日期和提醒分开处理。** `--due` 和 `--start` 只接受日期。今天、明天、后天、3天后、+3d、周五、下周一、today、tomorrow 和 YYYY-MM-DD 均可直接使用。周一为每周起点，“周五”含今天在内取最近的未来或当日，“本周五”固定指本周。CLI 读取本机日期和时间。提醒可以独立设置，只有同一条命令给出截止日时才能简写为时分。修改截止日会保留原提醒。

CLI 给 Graph 发送日历日期时采用同日 UTC 零点，定时提醒才换算为实际时刻。旧版非零点 UTC 截止值按原来的本地换算方式读取。模拟测试覆盖两种格式，实际服务端归一化和手机通知尚未用真实账号验证。[微软的截止日与提醒说明](https://support.microsoft.com/en-us/todo/add-due-dates-and-reminders-in-microsoft-to-do)

## 授权和本地存储

默认复用 Microsoft Graph Command Line Tools 的公用客户端标识。如果组织限制这个应用或设备代码登录，请按组织要求使用获批的 Entra 应用。应用应启用公共客户端流程，并具有相应的委托任务权限。使用 `auth login --client-id UUID --tenant TENANT`，或在单次运行的环境中提供 `TODO_CLIENT_ID` 和 `TODO_TENANT`。无需客户端密钥。 [微软设备代码流程](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-device-code)

项目安装的登录状态保存在 `.todo-state/`。Windows 用当前用户的 DPAPI 加密，其他系统使用仅当前用户可读写的本地文件权限。保存凭据时会在缓存目录创建忽略规则。`doctor` 显示状态目录，`auth logout` 可清除当前安装位置的登录。分享项目时应排除这个目录。

## 在 Codex 里用

把这个文件夹作为 Codex 项目打开，输入 `$microsoft-todo 帮我看下今天的待办和逾期任务`。项目已包含 [microsoft-todo 技能](.agents/skills/microsoft-todo/SKILL.md)，无需另行注册。要在其他项目或用户范围安装和管理，见 [安装与管理](INSTALL.md)。

整个 `.agents/skills/microsoft-todo/` 文件夹就是可独立复制的技能包。根目录的 `todo.mjs` 与技能内的 `scripts/todo.mjs` 运行同一份代码。用 `node .\todo.mjs doctor` 离线查看版本、实际脚本与缓存目录。新项目的副本默认独立登录，升级时可保留包外缓存。如需指定其他缓存目录，可将环境变量 `TODO_STATE_DIR` 设为绝对路径。

## 命令

| 命令组 | 功能 |
| --- | --- |
| `auth` | 登录、状态、退出 |
| `default` | 查看、启用或取消默认清单 |
| `list` | 列出、详情、新建、重命名、删除、增量变更 |
| `task` | 查找、今日与逾期、详情、新建、修改、完成、重开、删除、批量操作、增量变更 |
| `step` | 查看、新建、修改、勾选、删除检查项 |
| `link` | 查看、新建、修改、删除关联链接 |
| `attachment` | 查看、上传、下载、删除文件附件 |
| `extension` | 创建、查看、更新、删除清单或任务的开放扩展字段 |

`node todo.mjs help add` 或 `node todo.mjs help task update` 可查单条命令。查询默认输出 20 条摘要，`more` 表示是否截断。用 `--limit` 调整数量，`--all` 获取全部，`--full` 保留额外字段。`today` 优先列出当天到期任务，随后列出逾期任务，`overdueCount` 为逾期总数。只看当天加 `--no-overdue`。混合批量用 `batch --file actions.json`，部分失败会返回逐项结果和非零退出码。见 [CLI 用法](.agents/skills/microsoft-todo/references/cli.md)。

旧版分组命令及授权缓存仍可使用。旧版显式设置的 `TODO_TZ` 或 `--tz` 仍会覆盖本机默认设置。旧脚本如将时分写入截止日或开始日，需拆成日历日期和单独提醒。

此项目以 Microsoft Graph v1.0 暴露的 To Do 能力为范围。应用里的「我的一天」手动选入、界面排序、共享邀请和原生跨清单移动没有对应的稳定 To Do 命令。 [Graph To Do API](https://learn.microsoft.com/en-us/graph/api/resources/todo-overview?view=graph-rest-1.0)

微软计划在 **2027 年 6 月 30 日**停用 To Do 应用，底层服务和 API 的停用日期另行公布。 [微软停用公告](https://support.microsoft.com/zh-cn/planner/to-do-to-planner)

## 验证

运行 `node --test`，测试用模拟微软接口覆盖查询、写入、登录状态、出错恢复和文件传输，无需绑定真实账号。

也用合成数据实测了中文多行备注的新增及修改，以及 TXT、PNG、PDF 和约 3.5 MB PNG 的上传、列出和逐字节下载验证。微软 To Do API 标注单文件最高 25 MB。 [附件接口文档](https://learn.microsoft.com/en-us/graph/todo-attachments)

设计参考了 [MAG-Cie 的任务和批量操作](https://github.com/MAG-Cie/mcp-microsoft-todo)、[Fabien Butz 的权限设计](https://github.com/fabienbutz/microsoft-todo-mcp)和 [QingyaoAi 的 Skill 用法](https://github.com/QingyaoAi/Microsoft-To-do-MCP)。本项目独立实现，运行时仅使用 Node.js 和微软 API。
