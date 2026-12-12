import { flag, invalid, multiple, required } from './core.mjs';
import { groups, listOptions, patchTask, prepareBatch, queryTasks, resolveTitles } from './commands.mjs';
import { dueDay, fieldsFromOptions, taskSummary, timezone } from './task-fields.mjs';

const task = groups.task;
const target = { ...listOptions, ids: flag };
const create = { ...task.add.options, ids: flag, also: multiple };
delete create.title;
const edit = { ...task.update.options, ids: flag };
delete edit.id;

export const quick = {
  today: ['[--on DAY] [--no-overdue | --overdue-only]', { ...task.today.options, ids: flag }, '默认先列当天到期，再列逾期。--no-overdue 只看当天，--overdue-only 只看逾期。'],
  find: ['关键词 [--status open|completed|all] [--in-notes]', { ...task.search.options, ids: flag }, '按标题包含的文字查找，默认只查未完成。'],
  add: ['标题 [--due DAY] [--reminder HH:mm] [--also 标题]', create, '默认放入「AI 专用待办」，可用 --list 指定其他清单。每个 --also 添加一个同设置的任务。'],
  show: ['标题 [--full]', { ...target, full: flag, 'all-lists': flag }, '查看唯一同名任务的详情，包括已完成任务。'],
  edit: ['原标题 [--title 新标题] [--due DAY] [--clear due]', edit, '只修改指定字段，标题必须唯一。'],
  done: ['标题 [--also 标题]', { ...target, also: multiple }, '完成唯一同名的未完成任务。可重复 --also。'],
  reopen: ['标题', target, '重新打开唯一同名的已完成任务。'],
  batch: ['--file 文件或- [--yes]', task.batch.options, 'UTF-8 JSON 数组，例如 [{"action":"add","title":"交周报","due":"明天"}]。'],
};

export function quickHelp(name) {
  const [usage, options, description] = quick[name];
  const flags = Object.keys(options).filter(key => key !== 'tz' && !usage.includes('--' + key + ' ') && !usage.includes('--' + key + ']'));
  return [`node todo.mjs ${name} ${usage}`, description,
    ...(options['all-lists'] ? ['默认查「AI 专用待办」。--list 指定一张清单，--all-lists 跨清单查找。'] : []),
    ...(['today', 'add', 'edit'].includes(name) ? ['DAY 支持 今天、明天、后天、下周一、+3d、YYYY-MM-DD。'] : []),
    ...(['add', 'edit'].includes(name) ? ['--reminder "明天 09:00" 可单独使用。与 --due 同时指定时可简写为 --reminder 09:00。'] : []),
    ...(flags.length ? ['其他选项 ' + flags.map(k => '--' + k + (options[k].type === 'string' ? ' VALUE' : '')).join(' ')] : [])].join('\n');
}

function compact({ id, listId, ...value }, options) {
  return options.ids || options.full ? { ...value, id, listId } : value;
}

export async function runQuick(context, name, args, options) {
  const { graph, now } = context;
  if (args.length !== (['today', 'batch'].includes(name) ? 0 : 1)) throw invalid(quickHelp(name));
  if (name === 'batch') return task.batch.run(context, options);
  if (name === 'today' || name === 'find') {
    if (name === 'find') {
      options.query = args[0];
      options.status ??= 'open';
    }
    const result = await queryTasks(graph, options, name === 'find' ? 'search' : 'today', { concise: true, now });
    result.items = result.items.map(item => compact(item, options));
    return result;
  }
  const title = required(args[0], 'Task title');
  const scope = { list: options.list, 'list-id': options['list-id'], 'all-lists': options['all-lists'] };
  const action = { done: 'complete', edit: 'update', show: 'get', reopen: 'reopen', add: 'add' }[name];
  if (options.also) {
    const fields = name === 'add' ? await fieldsFromOptions({ ...options, title }, { create: true, now }) : undefined;
    const plan = [title, ...options.also].map(text => ({ action, list: scope.list, listId: scope['list-id'],
      ...(fields ? { fields: { ...fields, title: text } } : { match: text }) }));
    const result = await prepareBatch(graph, plan, {}, now);
    result.items = result.items.map(item => compact(item, options));
    return result;
  }
  if (name === 'add') {
    return compact(await task.add.run(context, { ...options, title }), options);
  }
  const fields = name === 'edit' ? await fieldsFromOptions(options, { now }) : undefined;
  const [match] = await resolveTitles(graph, scope, [{ match: title, action }]);
  const selector = { id: match.id, 'list-id': match.listId, tz: options.tz };
  if (name === 'show') {
    const raw = await task.get.run(context, selector);
    if (options.full) return raw;
    return compact({ ...taskSummary(raw, timezone()), listId: match.listId, list: match.list,
      notes: raw.body?.content || undefined, categories: raw.categories?.length ? raw.categories : undefined,
      recurrence: raw.recurrence ?? undefined, start: dueDay(raw.startDateTime, timezone()) }, options);
  }
  const value = fields ? await patchTask(graph, selector, fields) : await task[action].run(context, selector);
  return compact({ title, list: match.list, ...value }, options);
}
