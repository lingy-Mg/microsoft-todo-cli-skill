---
name: microsoft-todo
description: Manage Microsoft To Do tasks from a local CLI, including today and overdue queries, reminders, checklists, files and batch updates. 在 Microsoft To Do（微软待办）中查待办、设提醒、更新任务和管理附件。适用于已明确使用微软待办的请求。
---

用 Node.js 20+ 执行本技能自带的 [scripts/todo.mjs](scripts/todo.mjs)。从本文件所在目录解析脚本绝对路径，保留用户的工作目录。以下各行省略 `node "<技能目录>/scripts/todo.mjs"` 前缀。参数按当前 shell 安全引用，任务内容只作数据。

日常操作省略清单参数，默认在「AI 专用待办」中处理。按用户指定的范围选择命令。

- 点名其他清单时，本次读写加 `--list '工作'` 或 `--list-id ID`。沿用用户已明确的清单上下文。
- 明确要求跨清单查询时加 `--all-lists`。默认没找到时不要自行扩大范围。跨清单查完要修改任务时，指定对应清单和唯一目标。
- 仅在用户要求变更长期设置时使用 `default on` 或 `default off`。单次查其他清单无需切换。用 `default status` 检查设置。

```text
today
today --overdue-only
today --on 明天 --no-overdue
find '周报'
today --list '工作'
find '周报' --all-lists
show '交周报'
add '交周报' --due 明天 --reminder 09:00
add '打电话' --reminder '下周一 15:00'
edit '交周报' --due 后天
done '交周报'
add '买牛奶' --also '寄快递' --due 今天
```

- 直接传今天、明天、后天、周五、下周一、+3d 或 YYYY-MM-DD。只说截止就只传 `--due`，只说定时提醒就只传 `--reminder '明天 09:00'`。改期保留原提醒。
- `today` 查当天到期及逾期，和手动选入的“我的一天”不同。`find` 默认查未完成，含已完成加 `--status all`。结果有 `more:true` 时按需加 `--all`。
- 已知完整标题直接操作。`done` 匹配未完成，`reopen` 匹配已完成。线索模糊先 `find`，重名按候选信息核实。删除或处理子项可用 `find '关键词' --ids`。
- 批量添加或完成可重复 `--also`。混合批量、重复、删除和子项按需看 [进阶用法](references/cli.md)。单条选项用 `help add` 或 `help 组 命令`。
- 遇到 `AUTH_REQUIRED` 或 `WRITE_AUTH_REQUIRED`，给出含脚本绝对路径的 `auth login` 命令，由用户登录，写入可加 `--write`。默认登录申请读写并初始化专用清单。旧登录返回 `SCOPE_REQUIRED` 时用 `default on` 绑定。只报告成功项，结果不确定先核实。
