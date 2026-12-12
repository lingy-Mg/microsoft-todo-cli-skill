import { CliError, flag, integer, invalid, jsonFile, object, oneOf, own, required, string } from './core.mjs';
import { collect, listsPath, listPath, taskPath, tasksPath, stripMetadata } from './graph.mjs';
import { calendarDay, dueDay, fieldsFromOptions, statuses, taskOptions, taskSummary, timezone, today, validateFields } from './task-fields.mjs';
import { relatedCommands } from './related.mjs';
import { login, scopeStatus, turnOn } from './scope.mjs';

export const windowOptions = { limit: string, all: flag, full: flag };
export const listOptions = { list: string, 'list-id': string };
const readLists = { ...listOptions, 'all-lists': flag };
export const queryOptions = { ...windowOptions, ...readLists, status: string, tz: string };
const id = { id: string };
const deletion = { yes: flag };
const delta = { cursor: string, full: flag };

export const command = (usage, description, options, run) => ({ usage, description, options, run });

export function limitOf(options) {
  if (options.all && options.limit) throw invalid('Choose --limit or --all.');
  return options.all ? Infinity : integer(options.limit ?? '20', '--limit', 1, 1000);
}

export function deletionRequested(options) {
  if (!options.yes) throw invalid('Deletion requires --yes and a confirmed target ID.');
}

async function deleteResource(graph, path, resourceId) {
  await graph.request(path, { method: 'DELETE' });
  return { id: resourceId, deleted: true };
}

function listSummary(list) {
  return { id: list.id, name: list.displayName, kind: list.wellknownListName === 'none' ? undefined : list.wellknownListName,
    shared: list.isShared || undefined, removed: own(list, '@removed') ? true : undefined };
}

export const nameKey = text => text.normalize('NFC').trim().toLowerCase();

export async function selectedList(graph, options, fallback) {
  if ([options.list, options['list-id'], options['all-lists']].filter(value => value !== undefined).length > 1) {
    throw invalid('Choose only one of --list, --list-id or --all-lists.');
  }
  if (options['all-lists']) return null;
  if (options['list-id'] !== undefined) return { id: required(options['list-id'], '--list-id') };
  if (options.list === undefined && graph.defaultList) return listSummary(await graph.defaultList());
  const name = options.list ?? fallback;
  if (name === undefined) return null;
  required(name, '--list');
  const kind = name === '@default' ? 'defaultList' : name === '@flagged' ? 'flaggedEmails' : undefined;
  const matches = [];
  for await (const list of graph.items(listsPath)) {
    if (kind ? list.wellknownListName === kind : nameKey(list.displayName ?? '') === nameKey(name)) matches.push(listSummary(list));
  }
  if (!matches.length) throw new CliError('LIST_NOT_FOUND', `No list matched ${JSON.stringify(name)}. Check the requested list name.`, 5);
  if (matches.length > 1) throw new CliError('AMBIGUOUS_LIST', 'Multiple lists have that name. Choose a --list-id.', 5, { matches });
  return matches[0];
}

async function selectedTask(graph, options) {
  const task = required(options.id, '--id');
  const list = await selectedList(graph, options);
  if (!list) throw invalid('Supply --list-id or --list for this task.');
  return { list, task, path: taskPath(list.id, task) };
}

export async function relatedPath(graph, options, segment) {
  const task = required(options.task, '--task');
  const { path } = await selectedTask(graph, { ...options, id: task });
  return `${path}/${segment}`;
}

function fullOr(summary, options) {
  return options.full ? value => ({ ...stripMetadata(value), ...(own(value, '@removed') && { removed: value['@removed'] }) }) : summary;
}

const list = {
  ls: command('[--all-lists] [--limit N | --all] [--full]', 'Show the default list. Use --all-lists to discover other lists.',
    { ...windowOptions, 'all-lists': flag }, async ({ graph }, options) => {
      const limit = limitOf(options);
      const source = graph.defaultList && !options['all-lists'] ? [await graph.defaultList()] : graph.items(listsPath);
      return collect(source, { limit, project: fullOr(listSummary, options) });
    }),
  get: command('--id LIST_ID [--full]', 'Get a list by ID.', { ...id, full: flag }, async ({ graph }, options) =>
    fullOr(listSummary, options)(await graph.request(listPath(options.id)))),
  add: command('--name NAME', 'Create a task list.', { name: string }, async ({ graph }, { name }) =>
    listSummary(await graph.request(listsPath, { method: 'POST', body: { displayName: required(name, '--name') } }))),
  rename: command('--id LIST_ID --name NAME', 'Rename a custom list.', { ...id, name: string }, async ({ graph }, { id, name }) =>
    listSummary(await graph.request(listPath(id), { method: 'PATCH', body: { displayName: required(name, '--name') } }))),
  delete: command('--id LIST_ID --yes', 'Delete a custom list and its tasks.', { ...id, ...deletion }, ({ graph }, options) => {
    deletionRequested(options);
    return deleteResource(graph, listPath(options.id), options.id);
  }),
  delta: command('[--all-lists] [--cursor URL] [--full]', 'Read changes across lists. With a default list set, specify --all-lists.', { ...delta, 'all-lists': flag }, async ({ graph }, options) => {
    if (graph.defaultList && !options['all-lists']) throw invalid('list delta is account-wide. Use list delta --all-lists or task delta for the default list.');
    const result = await graph.delta(`${listsPath}/delta`, options.cursor);
    return { items: result.items.map(fullOr(listSummary, options)), cursor: result.cursor };
  }),
};

const task = {
  ls: command('[--list NAME | --list-id ID | --all-lists] [--status open|all|STATUS] [--limit N | --all] [--full]',
    'List open tasks within the active scope.', queryOptions, ({ graph }, options) => queryTasks(graph, options)),
  search: command('--query TEXT [--list NAME | --list-id ID | --all-lists] [--status open|all|STATUS] [--in-notes] [--limit N | --all]',
    'Find tasks by title in scope, including completed tasks by default.', { ...queryOptions, query: string, 'in-notes': flag },
    ({ graph }, options) => queryTasks(graph, options, 'search')),
  today: command('[--list NAME | --list-id ID | --all-lists] [--on DAY] [--no-overdue | --overdue-only] [--limit N | --all]',
    'List open tasks due today and overdue, ordered by due date.', { ...windowOptions, ...readLists, tz: string, on: string, 'no-overdue': flag, 'overdue-only': flag },
    ({ graph, now }, options) => queryTasks(graph, options, 'today', { now })),
  get: command('(--list-id ID | --list NAME) --id TASK_ID [--summary]', 'Read a task including notes, dates, repetition and labels.',
    { ...listOptions, ...id, summary: flag, tz: string }, async ({ graph }, options) => {
      const target = await selectedTask(graph, options);
      const entity = await graph.request(target.path);
      return { ...(options.summary ? taskSummary(entity, timezone(options.tz)) : stripMetadata(entity)), listId: target.list.id };
    }),
  add: command('--title TITLE [--list NAME | --list-id ID] [task fields]', 'Create a task in the active scope.',
    { ...listOptions, ...taskOptions }, async ({ graph, now }, options) => {
      const fields = await fieldsFromOptions(options, { create: true, now });
      const list = await selectedList(graph, options, '@default');
      const entity = await graph.request(tasksPath(list.id), { method: 'POST', body: fields });
      return { ...taskSummary(entity, timezone(options.tz)), listId: list.id };
    }),
  update: command('(--list-id ID | --list NAME) --id TASK_ID [task fields]', 'Update the supplied task fields.',
    { ...listOptions, ...id, ...taskOptions }, async ({ graph }, options) => {
      const fields = await fieldsFromOptions(options);
      return patchTask(graph, options, fields);
    }),
  complete: command('(--list-id ID | --list NAME) --id TASK_ID', 'Mark a task completed.', { ...listOptions, ...id },
    ({ graph }, options) => patchTask(graph, options, { status: 'completed' })),
  reopen: command('(--list-id ID | --list NAME) --id TASK_ID', 'Return a task to not started.', { ...listOptions, ...id },
    ({ graph }, options) => patchTask(graph, options, { status: 'notStarted' })),
  delete: command('(--list-id ID | --list NAME) --id TASK_ID --yes', 'Delete a task.', { ...listOptions, ...id, ...deletion }, async ({ graph }, options) => {
    deletionRequested(options);
    const target = await selectedTask(graph, options);
    return deleteResource(graph, target.path, target.task);
  }),
  batch: command('--file FILE|- [--yes]', 'Apply a JSON array of add, update, complete, reopen or delete actions.',
    { file: string, yes: flag }, ({ graph, now }, options) => batchTasks(graph, options, now)),
  delta: command('(--list-id ID | --list NAME) [--cursor URL] [--full]', 'Read changes in a list and return a reusable sync cursor.',
    { ...listOptions, ...delta, tz: string }, async ({ graph }, options) => {
      const zone = timezone(options.tz);
      const list = await selectedList(graph, options);
      if (!list) throw invalid('Supply --list-id or --list.');
      const result = await graph.delta(`${tasksPath(list.id)}/delta`, options.cursor);
      return { listId: list.id, items: result.items.map(fullOr(entity => taskSummary(entity, zone), options)), cursor: result.cursor };
    }),
};

export async function patchTask(graph, options, fields) {
  const zone = timezone(options.tz);
  const target = await selectedTask(graph, options);
  const entity = await graph.request(target.path, { method: 'PATCH', body: fields });
  return { ...taskSummary(entity ?? { id: target.task, ...fields }, zone), listId: target.list.id };
}

export async function queryTasks(graph, options, mode = 'list', { concise = false, titles, now } = {}) {
  const zone = timezone(options.tz);
  const limit = limitOf(options);
  const scope = mode === 'today' ? 'open' : options.status ?? (mode === 'search' ? 'all' : 'open');
  oneOf(scope, ['open', 'all', ...statuses], '--status');
  const text = mode === 'search' ? nameKey(required(options.query, '--query')) : undefined;
  const day = mode === 'today' ? calendarDay(options.on ?? 'today', today(zone, now), '--on') : undefined;
  if (options['no-overdue'] && options['overdue-only']) throw invalid('Choose --no-overdue or --overdue-only.');
  const onlyList = await selectedList(graph, options);
  const lists = onlyList ? [onlyList] : (await collect(graph.items(listsPath), { limit: Infinity, project: listSummary })).items;
  const filter = entity => {
    if (titles && !titles.has(nameKey(entity.title ?? ''))) return false;
    if (scope === 'open' ? entity.status === 'completed' : scope !== 'all' && entity.status !== scope) return false;
    if (text && !nameKey(entity.title ?? '').includes(text) && !(options['in-notes'] && nameKey(entity.body?.content ?? '').includes(text))) return false;
    if (!day) return true;
    const due = dueDay(entity.dueDateTime, zone);
    if (!due) return false;
    if (options['overdue-only']) return due < day;
    return options['no-overdue'] ? due === day : due <= day;
  };
  const results = [];
  let more = false;
  for (let start = 0; start < lists.length; start += 4) {
    const pages = await Promise.all(lists.slice(start, start + 4).map(list => collect(graph.items(tasksPath(list.id)), {
      limit: day ? Infinity : limit - results.length, filter,
      project: raw => ({ raw, list, due: day ? dueDay(raw.dueDateTime, zone) : undefined }),
    })));
    for (const page of pages) {
      more ||= page.more;
      results.push(...page.items);
    }
    if (!day && (more || results.length > limit)) break;
  }
  if (day) results.sort((a, b) => (concise && (Number(b.due === day) - Number(a.due === day))) ||
    a.due.localeCompare(b.due) || String(a.raw.title).localeCompare(String(b.raw.title)));
  return {
    ...(day && { day, ...(concise ? { overdueCount: results.filter(item => item.due < day).length } : { timezone: zone }) }),
    items: results.slice(0, limit).map(({ raw, list, due }) => ({
      ...fullOr(entity => taskSummary(entity, zone), options)(raw), listId: list.id, list: list.name,
      ...(day && { due, overdue: due < day || undefined }),
    })), more: more || results.length > limit,
  };
}

export async function resolveTitles(graph, scope, lookups) {
  const titles = new Map(lookups.map(({ match }) => [nameKey(required(match, 'Task title')), []]));
  const { items } = await queryTasks(graph, { ...scope, all: true, status: 'all' }, 'list', { titles });
  for (const item of items) titles.get(nameKey(item.title)).push(item);
  return lookups.map(({ match, action }) => {
    const matches = titles.get(nameKey(match)).filter(item => {
      if (action === 'complete') return item.status !== 'completed';
      if (action === 'reopen') return item.status === 'completed';
      return true;
    });
    if (!matches.length) throw new CliError('TASK_NOT_FOUND', 'No eligible exact title. Try find with a shorter phrase.', 5, { title: match, action });
    if (matches.length > 1) throw new CliError('AMBIGUOUS_TASK', 'Use --list or choose a specific ID.', 5,
      { title: match, matches: matches.slice(0, 5), more: matches.length > 5 });
    return matches[0];
  });
}

async function batchTasks(graph, options, now) {
  const operations = await jsonFile(required(options.file, '--file'));
  return prepareBatch(graph, operations, options, now);
}

// Resolve every target and validate the entire plan before the first write.
export async function prepareBatch(graph, operations, options = {}, now = new Date()) {
  if (!Array.isArray(operations) || !operations.length || operations.length > 1000) {
    throw invalid('Batch input must be a JSON array with 1 to 1000 operations.');
  }
  const groups = new Map();
  const plan = [];
  for (const [index, operation] of operations.entries()) {
    if (!object(operation)) throw invalid(`Operation ${index + 1} must be an object.`);
    const { action, listId, list, taskId, match, fields, ...changes } = operation;
    oneOf(action, ['add', 'update', 'complete', 'reopen', 'delete'], `Operation ${index + 1} action`);
    if (listId !== undefined && list !== undefined) throw invalid('Choose list or listId.');
    if (listId !== undefined) required(listId, 'listId');
    if (list !== undefined) required(list, 'list');
    if (action === 'delete') deletionRequested(options);
    if (action === 'add') {
      if (match !== undefined || taskId !== undefined) throw invalid('An add cannot have an existing target.');
    } else if (taskId !== undefined) {
      required(taskId, 'taskId');
      if (match !== undefined || (!graph.defaultList && !list && !listId)) throw invalid('A taskId requires a list and cannot be combined with match.');
    } else {
      if (action === 'delete') throw invalid('A deletion requires a taskId.');
      required(match, 'match');
    }
    const item = { action, listId, taskId, match };
    if (action === 'add' || action === 'update') {
      if (fields !== undefined) {
        if (Object.keys(changes).length) throw invalid('Choose either Graph fields or simple task options.');
        item.fields = validateFields(fields, action === 'add');
      } else {
        for (const [key, value] of Object.entries(changes)) {
          if (!own(taskOptions, key) || key === 'fields') throw invalid(`Unsupported batch field: ${key}`);
          const spec = taskOptions[key];
          if (spec.multiple ? !Array.isArray(value) || value.some(v => typeof v !== 'string') : typeof value !== spec.type) {
            throw invalid(`Invalid batch value for ${key}.`);
          }
        }
        item.fields = await fieldsFromOptions(changes, { create: action === 'add', now });
      }
    } else if (fields !== undefined || Object.keys(changes).length) throw invalid(`Unexpected task fields for ${action}.`);
    const name = list ?? (!listId && !graph.defaultList && action === 'add' ? '@default' : undefined);
    const key = JSON.stringify([listId, name]);
    if (!groups.has(key)) groups.set(key, { scope: listId ? { 'list-id': listId } : { list: name }, items: [] });
    groups.get(key).items.push(item);
    plan.push(item);
  }
  for (const { scope, items } of groups.values()) {
    const list = await selectedList(graph, scope);
    const lookups = items.filter(item => item.match !== undefined);
    if (list) for (const item of items) item.listId = list.id;
    if (!lookups.length) continue;
    const resolved = await resolveTitles(graph, list ? { 'list-id': list.id } : {}, lookups);
    lookups.forEach((item, i) => Object.assign(item, { listId: resolved[i].listId, taskId: resolved[i].id }));
  }
  return sendBatch(graph, plan);
}

async function sendBatch(graph, operations) {
  const targets = new Set();
  const requests = operations.map((operation, index) => {
    const { action, listId, taskId, fields } = operation;
    if (action !== 'add') {
      const target = JSON.stringify([listId, taskId]);
      if (targets.has(target)) throw invalid('Batch contains multiple actions for one task. Combine its changes into a single update.');
      targets.add(target);
    }
    const url = action === 'add' ? tasksPath(listId) : taskPath(listId, taskId);
    const body = action === 'add' || action === 'update' ? fields
      : ({ complete: { status: 'completed' }, reopen: { status: 'notStarted' } })[action];
    const method = action === 'add' ? 'POST' : action === 'delete' ? 'DELETE' : 'PATCH';
    return { id: String(index + 1), url, method, ...(body && { body, headers: { 'Content-Type': 'application/json' } }) };
  });
  const results = [];
  for (let start = 0; start < requests.length; start += 20) {
    const chunk = requests.slice(start, start + 20);
    let response;
    try {
      response = await graph.request('/$batch', { method: 'POST', body: { requests: chunk } });
    } catch (error) {
      if (start === 0 && error.code !== 'WRITE_UNCERTAIN') throw error;
      for (const { id } of chunk) results.push({ index: +id, ok: false, code: error.code, uncertain: error.code === 'WRITE_UNCERTAIN' });
      for (const { id } of requests.slice(start + 20)) results.push({ index: +id, ok: false, code: 'NOT_SENT' });
      break;
    }
    const replies = new Map((Array.isArray(response?.responses) ? response.responses : []).map(value => [value.id, value]));
    for (const { id } of chunk) {
      const reply = replies.get(id);
      if (!reply || !Number.isInteger(reply.status)) {
        results.push({ index: +id, ok: false, code: 'RESPONSE_MISSING', uncertain: true });
        continue;
      }
      const ok = reply.status >= 200 && reply.status < 300;
      results.push({ index: +id, ok, status: reply.status, id: reply.body?.id ?? (ok ? operations[+id - 1].taskId : undefined),
        code: reply.body?.error?.code, uncertain: reply.status >= 500 || reply.status === 408 || undefined,
        retryAfter: new Headers(reply.headers).get('retry-after') ?? undefined });
    }
    if (results.slice(start).some(result => result.uncertain)) {
      for (const { id } of requests.slice(start + 20)) results.push({ index: +id, ok: false, code: 'NOT_SENT' });
      break;
    }
  }
  const succeeded = results.filter(result => result.ok).length;
  const value = { succeeded, failed: results.length - succeeded, items: results };
  if (value.failed) throw new CliError('BATCH_INCOMPLETE', 'Some batch actions did not succeed. Check each result before retrying.', 6, value);
  return value;
}

const auth = {
  login: command('[--write] [--tenant TENANT] [--client-id UUID]', '默认申请读写并初始化 AI 专用清单。取消默认清单后登录默认只读。',
    { write: flag, tenant: string, 'client-id': string }, login),
  status: command('', 'Show the local session and its permission mode.', {}, ({ auth }) => auth.status()),
  logout: command('', 'Remove the project’s saved session.', {}, ({ auth }) => auth.logout()),
};

const scope = {
  status: command('', '查看本地默认清单设置和绑定，不访问微软。', {}, ({ auth }) => scopeStatus(auth)),
  on: command('', '设「AI 专用待办」为默认清单。已登录时检查或创建该清单。', {}, turnOn),
  off: command('', '取消默认清单，恢复跨清单查找和内置清单新增，不删除远程数据。', {},
    ({ auth }) => auth.configureScope(false, () => ({ enabled: false }))),
};

export const groups = { auth, default: scope, scope, list, task, ...relatedCommands({ command, selectedList, relatedPath, limitOf, deletionRequested, deleteResource, windowOptions, listOptions }) };
