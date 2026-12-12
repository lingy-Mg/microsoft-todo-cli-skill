# 进阶用法

以下命令省略 `node "<技能目录>/scripts/todo.mjs"` 前缀。批量和附件的相对文件路径按当前工作目录解析。用 `help task update` 等查询选项。

## 查询与登录

- `today --no-overdue` 只看今天到期，`today --overdue-only` 只看逾期。当前范围内未完成用 `task ls`，已完成用 `task ls --status completed`。
- `default status` 显示本地开关和绑定。登录时自动创建或复用本人唯一同名的私有「AI 专用待办」清单。应用里的组由用户在界面管理。`default on` 可恢复默认设置或初始化清单。`default off` 持久恢复跨清单查询和按标题唯一匹配，新增默认放入内置任务清单。旧命令 `scope` 仍可用。
- `today`、`find`、`show`、`task ls/search/today` 支持 `--all-lists` 跨清单只读查询。`--all` 仅取消结果数量限制。常规命令找不到时保持原范围，默认绑定失效时核实清单状态。
- `doctor` 离线返回版本、脚本和缓存路径。安装到其他项目后若账号状态不同，用相同脚本运行 `auth status` 核实。请用户自行在这一安装位置登录，避免复制凭据。

## 定位和修改

- `list ls` 默认返回绑定的清单。用户要求列出所有清单时用 `list ls --all-lists --all`。已知清单 ID 可直接 `list get --id L`。指定其他清单时 `--list 工作` 按完整名称匹配，内置清单可用 `--list '@default'` 或 `--list '@flagged'`。重名用 `--list-id LIST_ID`。
- `find '周报' --status all --ids` 给出 `listId` 和任务 `id`。已有两者可直接用 `task get --list-id L --id T`，把 get 换成 update、complete、reopen 或 delete。明确授权删除指定对象后才加 `--yes`。清单删除会连同任务一起删除。
- `add` 与 `edit` 支持 `--notes`（转义为 HTML）、`--html`、`--start`、`--due`、`--reminder`、`--reminder-off`、`--importance high|normal|low` 和 `--status`。重复传 `--category 名称` 会覆盖整个分类数组，追加前先 `show` 保留原有值。
- `edit '交周报' --clear due --clear reminder` 同时移除截止日和提醒。可清除 due、start、reminder、repeat、notes、categories。仅禁用提醒用 `--reminder-off`。
- `add '交周报' --due 下周五 --reminder 16:00 --repeat weekly --every 2` 表示隔周五重复。频率可选 daily、weekly、monthly、yearly。锚点依次取本次提供的开始日、截止日、今天。修改重复规则若需保留特定起点，先查原任务。
- `--fields 文件` 或 `--fields -` 可传 UTF-8 JSON [Graph 任务属性](https://learn.microsoft.com/en-us/graph/api/resources/todotask?view=graph-rest-1.0)，用于复杂重复规则等。显式选项覆盖同名字段。

## 混合批量

`batch --file actions.json` 或 `batch --file -` 读取 UTF-8 JSON 数组。PowerShell 管道编码不确定时优先用 UTF-8 文件。

```json
[
  {"action":"add","title":"预约体检","due":"明天","reminder":"09:00"},
  {"action":"update","match":"交周报","due":"下周五","importance":"high"},
  {"action":"complete","match":"报销"},
  {"action":"reopen","match":"复查数据"}
]
```

未指定清单的操作各自使用默认设置。用户点名其他清单时，仅给对应条目加 `"list":"工作"` 或 `"listId":"L"`。简单字段沿用 CLI 选项名，去掉两个短横线，category、clear 用字符串数组。高级写法用 `fields` 对象替代简单字段。删除需提供 taskId 和命令行 `--yes`，未启用默认清单时还需清单。一次 1 到 1000 项，每个已有任务只能出现一次。全部目标解析成功才开始写入，每次最多提交 20 项。服务端可能部分成功。按从 1 开始的 index 核对结果，uncertain 项先查询，NOT_SENT 表示尚未提交，遇到 retryAfter 按指定秒数等待。

## 子项和变化跟踪

- 步骤、链接和附件统一加 `--list-id L --task T`，子项自身用 `--id`。例如 `step ls`、`step add --name '准备材料'`、`step update --id S --checked true`、`link add --name '官网' --url https://example.com`。
- `attachment add --file PATH` 上传用户指定的文件。`attachment download --id ID --out PATH` 写入新文件，不覆盖已有文件。
- `extension` 支持 ls、get、add、update、delete。指定清单，操作任务时另加 `--task T`。新增用 `--name NAME --file FILE`，更新用 `--id ID --file FILE`，JSON 对象应包含全部要保留的自定义属性。某些读取也需要写权限。
- `task delta --list-id L` 返回变化和游标。下次在同一账号和范围用 `--cursor URL` 原样传回。游标过期就省略它重新同步。用户要求同步所有清单变化时用 `list delta --all-lists`。
