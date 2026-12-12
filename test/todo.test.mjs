import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Auth } from '../.agents/skills/microsoft-todo/scripts/lib/auth.mjs';
import { Graph } from '../.agents/skills/microsoft-todo/scripts/lib/graph.mjs';
import { run } from '../todo.mjs';

const api = 'https://graph.microsoft.com/v1.0';
const lists = '/me/todo/lists';
const taskPath = `${lists}/A/tasks`;
const l = (id, displayName, wellknownListName = 'none') => ({ id, displayName, wellknownListName });
const task = (id, title, status = 'notStarted', due) => ({ id, title, status, ...(due && { dueDateTime: { dateTime: due, timeZone: 'UTC' } }) });
const json = (data, status = 200, headers) => Response.json(data, { status, headers });
const page = (value, next) => json({ value, ...(next && { '@odata.nextLink': next }) });

function setup(respond, token, session) {
  const calls = [];
  const auth = session ?? { token: token ?? (async () => 'fake-credential'), scopeEnabled: async () => false };
  const graph = new Graph(auth, { pause: async () => {}, fetcher: async (url, options) => {
    const path = url.href.slice(api.length);
    const body = typeof options.body === 'string' ? JSON.parse(options.body) : options.body;
    const call = { path, method: options.method, body, headers: options.headers };
    calls.push(call);
    return respond(call);
  } });
  return { calls, graph, auth };
}

async function cli(args, context = {}) {
  let stdout;
  const messages = [];
  const code = await run(args, { ...context, out: value => { stdout = value; }, err: value => messages.push(value) });
  return { code, result: stdout?.startsWith('{') ? JSON.parse(stdout) : stdout,
    error: messages.at(-1)?.startsWith('{') ? JSON.parse(messages.at(-1)) : messages.at(-1), messages };
}

async function folder(t) {
  const dir = await mkdtemp(join(tmpdir(), 'todo-cli-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('help works without network and command parsing rejects duplicate or unknown options', async () => {
  assert.match((await cli(['--help'])).result, /attachment/);
  const response = await cli(['task', 'add', '--title', '甲', '--title', '乙']);
  assert.equal(response.code, 2);
  assert.match(response.error.message, /only be supplied once/);
  assert.equal((await cli(['task', 'ls', '--bogus'])).code, 2);
});

test('search pages and keeps IDs for disambiguating Chinese titles', async () => {
  const context = setup(({ path }) => {
    if (path === lists) return page([l('A', '工作')]);
    if (path === taskPath) return page([task('1', '购物')], `${api}${taskPath}?page=2`);
    return page([task('2', '提交周报'), task('3', '准备周报', 'completed')]);
  });
  const { result } = await cli(['task', 'search', '--query', '周报', '--limit', '1'], context);
  assert.deepEqual(result, { items: [{ id: '2', title: '提交周报', status: 'notStarted', listId: 'A', list: '工作' }], more: true });
  assert.equal(context.calls.length, 3);
});

test('today finds due or overdue tasks in user timezone and keeps results ordered', async () => {
  const context = setup(({ path }) => path === lists ? page([l('A', '工作'), l('B', '个人')]) :
    path === taskPath ? page([task('late', '上周', 'notStarted', '2026-12-10T16:00:00.0000000'),
      task('done', '完成', 'completed', '2026-12-10T16:00:00')]) :
      page([task('today', '今天', 'inProgress', '2026-12-11T16:00:00'), task('tomorrow', '明天', 'notStarted', '2026-12-12T16:00:00')]));
  const result = (await cli(['task', 'today', '--on', '2026-12-12', '--tz', 'Asia/Shanghai'], context)).result;
  assert.deepEqual(result.items.map(value => [value.id, value.due, value.overdue]), [['late', '2026-12-11', true], ['today', '2026-12-12', undefined]]);
});

test('creates in the default list with escaped notes, UTC reminder and weekly recurrence', async () => {
  const context = setup(call => call.path === lists ? page([l('A', '任务', 'defaultList')]) : json({ id: 'new', ...call.body }, 201));
  const { result, code } = await cli(['task', 'add', '--title', '交周报', '--notes', 'A & B\n<文字>', '--due', '2026-12-18',
    '--reminder', '2026-12-18T09:00', '--tz', 'Asia/Shanghai', '--repeat', 'weekly', '--every', '2'], context);
  assert.equal(code, 0);
  assert.equal(result.due, '2026-12-18');
  assert.deepEqual(context.calls[1].body, {
    title: '交周报', body: { contentType: 'html', content: 'A &amp; B<br>&lt;文字&gt;' },
    dueDateTime: { dateTime: '2026-12-18T00:00:00.000', timeZone: 'UTC' },
    reminderDateTime: { dateTime: '2026-12-18T01:00:00.000', timeZone: 'UTC' }, isReminderOn: true,
    recurrence: { pattern: { type: 'weekly', interval: 2, daysOfWeek: ['friday'], firstDayOfWeek: 'monday' },
      range: { type: 'noEnd', startDate: '2026-12-18' } },
  });
});

test('rejects duplicate destinations, invalid dates, and unconfirmed deletions without a write', async () => {
  const context = setup(() => page([l('A', '工作'), l('B', '工作')]));
  assert.equal((await cli(['task', 'add', '--list', '工作', '--title', '试'], context)).error.error, 'AMBIGUOUS_LIST');
  assert.equal((await cli(['task', 'add', '--title', '试', '--due', '2026-02-30'], context)).code, 2);
  assert.equal((await cli(['task', 'delete', '--list-id', 'A', '--id', '2'], context)).code, 2);
  assert.equal(context.calls.every(call => call.method === 'GET'), true);
});

test('auth caches a project-local session, refuses write with read scope and removes it on logout', async t => {
  const directory = await folder(t);
  const calls = [];
  const auth = new Auth(directory, { env: {}, pause: async () => {}, fetcher: async (url, options) => {
    calls.push({ url, body: options.body });
    return url.endsWith('/devicecode') ? json({ device_code: 'private-code', verification_uri: 'https://www.microsoft.com/link',
      user_code: 'VISIBLE', expires_in: 100, interval: 1 }) : json({ access_token: 'test-token', refresh_token: 'test-refresh', expires_in: 3600, scope: 'Tasks.Read' });
  } });
  await cli(['scope', 'off'], { auth });
  const login = await cli(['auth', 'login', '--tenant', 'consumers'], { auth });
  assert.equal(login.code, 0, login.error?.message);
  assert.equal(login.result.access, 'read');
  assert.match(login.messages[0], /VISIBLE/);
  assert.doesNotMatch(login.messages[0], /private-code/);
  assert.equal(calls[0].body.get('scope'), 'https://graph.microsoft.com/Tasks.Read offline_access');
  assert.equal(await auth.token(), 'test-token');
  await assert.rejects(auth.token({ write: true }), { code: 'WRITE_AUTH_REQUIRED' });
  if (process.platform === 'win32') {
    assert.doesNotMatch(await readFile(join(directory, 'session.dpapi'), 'utf8'), /test-token|test-refresh/);
  }
  assert.deepEqual(await auth.logout(), { connected: false });
  assert.deepEqual(await auth.status(), { connected: false });
  assert.deepEqual(await readdir(directory), ['.gitignore', 'scope.off']);
  assert.equal(await readFile(join(directory, '.gitignore'), 'utf8'), '*\n');
});

test('confirmed throttling retries while an uncertain write is never replayed', async () => {
  let tries = 0;
  const limited = setup(() => ++tries === 1 ? json({ error: { code: 'TooManyRequests' } }, 429, { 'Retry-After': '0' }) : json(task('1', '重试'), 201));
  assert.equal((await cli(['task', 'add', '--list-id', 'A', '--title', '重试'], limited)).code, 0);
  assert.equal(limited.calls.length, 2);
  const failed = setup(() => json({ error: { code: 'ServerError' } }, 503));
  const response = await cli(['task', 'add', '--list-id', 'A', '--title', '只发一次'], failed);
  assert.equal(response.error.error, 'WRITE_UNCERTAIN');
  assert.equal(failed.calls.length, 1);
});

test('an untrusted pagination link never receives an authorization header', async () => {
  const context = setup(() => page([], 'https://example.net/v1.0/me/todo/lists'));
  assert.equal((await cli(['list', 'ls'], context)).code, 2);
  assert.equal(context.calls.length, 1);
});

test('mixed batches are correlated by ID and report partial success without replay', async t => {
  const filename = join(await folder(t), 'batch.json');
  await writeFile(filename, JSON.stringify([{ action: 'add', listId: 'A', fields: { title: '一' } },
    { action: 'complete', listId: 'A', taskId: 'B' }]));
  const context = setup(() => json({ responses: [{ id: '2', status: 429, headers: { 'Retry-After': '5' } }, { id: '1', status: 201, body: { id: 'new' } }] }));
  const response = await cli(['task', 'batch', '--file', filename], context);
  assert.equal(response.code, 6);
  assert.equal(response.error.succeeded, 1);
  assert.equal(response.error.items[0].id, 'new');
  assert.equal(response.error.items[1].retryAfter, '5');
  assert.equal(context.calls[0].body.requests[1].body.status, 'completed');
  assert.equal(context.calls.length, 1);
});

test('batch splits at 20 and reports not-sent jobs after an uncertain chunk', async t => {
  const filename = join(await folder(t), 'batch.json');
  await writeFile(filename, JSON.stringify(Array.from({ length: 41 }, (_, index) => ({ action: 'add', listId: 'A', fields: { title: `Task ${index}` } }))));
  const context = setup(({ body }) => body.requests[0].id === '1'
    ? json({ responses: body.requests.map(({ id }) => ({ id, status: 201, body: { id: `new-${id}` } })) })
    : json({}, 504));
  const result = await cli(['task', 'batch', '--file', filename], context);
  assert.equal(result.error.succeeded, 20);
  assert.equal(result.error.items[20].uncertain, true);
  assert.equal(result.error.items[40].code, 'NOT_SENT');
  assert.equal(context.calls.length, 2);
});

test('steps and links select the intended parent and send documented Graph fields', async () => {
  const context = setup(({ body }) => json({ id: 'child', ...body }));
  const step = await cli(['step', 'update', '--list-id', 'A', '--task', 'task/x', '--id', 'step-1', '--checked', 'false'], context);
  assert.equal(step.result.checked, false);
  assert.equal(context.calls[0].path, `${taskPath}/task%2Fx/checklistItems/step-1`);
  await cli(['link', 'add', '--list-id', 'A', '--task', 'task-1', '--name', '官网', '--url', 'https://example.com/a'], context);
  assert.equal(context.calls[1].body.webUrl, 'https://example.com/a');
});

test('attachment transfers omit bytes from output and never overwrite a file', async t => {
  const dir = await folder(t);
  const file = join(dir, '参考.txt');
  await writeFile(file, '中文内容');
  const out = join(dir, '下载.txt');
  const context = setup(({ method, body }) => method === 'GET' ? new Response('中文内容') : json({ id: 'aa', size: 12, ...body }, 201));
  const attached = await cli(['attachment', 'add', '--list-id', 'A', '--task', '1', '--file', file], context);
  assert.equal(attached.result.name, '参考.txt');
  assert.equal(attached.result.contentBytes, undefined);
  assert.equal(Buffer.from(context.calls[0].body.contentBytes, 'base64').toString(), '中文内容');
  const command = ['attachment', 'download', '--list-id', 'A', '--task', '1', '--id', 'aa', '--out', out];
  const downloaded = await cli(command, context);
  assert.equal(downloaded.code, 0, downloaded.error?.message);
  assert.equal(await readFile(out, 'utf8'), '中文内容');
  assert.equal((await cli(command, context)).error.error, 'FILE_EXISTS');
});

test('large attachment upload sends consecutive ranges to the returned Graph session', async t => {
  const dir = await folder(t);
  const file = join(dir, 'image.bin');
  const size = 3 * 1024 * 1024;
  const split = 2 * 1024 * 1024;
  await writeFile(file, Buffer.alloc(size, 0x33));
  const context = setup(({ method, headers }) => {
    if (method === 'POST') return json({ uploadUrl: `${api}/users/U/todo/lists/A/tasks/T/attachmentSessions/session` });
    if (headers['Content-Length'] === String(split)) return json({ nextExpectedRanges: [`${split}-`] });
    return new Response(null, { status: 201, headers: { location: `${api}${taskPath}/T/attachments/last` } });
  });
  const result = await cli(['attachment', 'add', '--list-id', 'A', '--task', 'T', '--file', file], context);
  assert.equal(result.result.id, 'last');
  assert.deepEqual(context.calls.slice(1).map(call => call.headers['Content-Range']), [`bytes 0-${split - 1}/${size}`, `bytes ${split}-${size - 1}/${size}`]);
});

test('delta follows pages and preserves a tombstone and reusable cursor', async () => {
  const endpoint = `${taskPath}/delta`;
  const cursor = `${api}${endpoint}?$deltatoken=example`;
  const context = setup(({ path }) => path === endpoint ? page([task('1', '还在')], `${api}${endpoint}?page=2`) :
    json({ value: [{ id: '2', '@removed': { reason: 'deleted' } }], '@odata.deltaLink': cursor }));
  const result = await cli(['task', 'delta', '--list-id', 'A'], context);
  assert.equal(result.result.items[1].removed, true);
  assert.equal(result.result.cursor, cursor);
});

const now = new Date('2026-12-31T16:30:00Z');

test('calendar days stay intact on both sides of UTC; reminders follow the local clock', async () => {
  for (const [zone, day, alarm] of [
    ['Asia/Shanghai', '2027-01-02', '2027-01-02T01:00:00.000'],
    ['America/Los_Angeles', '2027-01-01', '2027-01-01T17:00:00.000'],
  ]) {
    const context = setup(({ body }) => json({ id: 'new', ...body }, 201));
    const response = await cli(['add', '交周报', '--list-id', 'A', '--due', '明天', '--reminder', '09:00', '--tz', zone], { ...context, now });
    assert.equal(response.code, 0, response.error?.message);
    assert.deepEqual(response.result, { title: '交周报', due: day, reminder: day + 'T09:00:00' });
    assert.equal(context.calls[0].body.dueDateTime.dateTime, day + 'T00:00:00.000');
    assert.equal(context.calls[0].body.reminderDateTime.dateTime, alarm);
  }
});

test('reminders can stand alone, reject DST gaps and overlaps, and accept explicit offsets', async () => {
  const context = setup(({ body }) => json({ id: 'new', ...body }, 201));
  const args = ['add', '开会', '--list-id', 'A', '--tz', 'America/New_York'];
  for (const value of ['09:00', '2027-03-14T02:30', '2027-11-07T01:30', '明天', '今天 24:00']) {
    assert.equal((await cli([...args, '--reminder', value], context)).code, 2, value);
  }
  assert.equal((await cli([...args, '--due', '2027-03-14T09:00'], context)).code, 2);
  assert.equal(context.calls.length, 0);
  const result = await cli([...args, '--reminder', '明天 9:00'], { ...context, now });
  assert.equal(result.result.reminder, '2027-01-01T09:00:00');
  assert.equal(context.calls[0].body.dueDateTime, undefined);
  await cli([...args, '--reminder', '2027-11-07T01:30-05:00'], context);
  assert.equal(context.calls[1].body.reminderDateTime.dateTime, '2027-11-07T06:30:00.000');
});

test('quick today prioritizes current due tasks and counts overdue across the result limit', async () => {
  const context = setup(() => page([
    task('y', '早前', 'notStarted', '2026-12-30T00:00:00'),
    task('t', '今天', 'notStarted', '2027-01-01T00:00:00.0000000'),
    task('x', '已完成', 'completed', '2027-01-01T00:00:00'),
  ]));
  const response = await cli(['today', '--list-id', 'A', '--limit', '1', '--tz', 'Asia/Shanghai'], { ...context, now });
  assert.deepEqual(response.result, { day: '2027-01-01', overdueCount: 1,
    items: [{ title: '今天', status: 'notStarted', due: '2027-01-01' }], more: true });
  assert.equal(context.calls[0].path, taskPath);
});

test('title lookup checks every page and list, will not act on partial or ambiguous matches', async () => {
  const context = setup(({ path }) => {
    if (path === lists) return page([l('A', '工作'), l('B', '个人')]);
    if (path === taskPath + '?page=2') return page([task('2', '交周报')]);
    if (path.startsWith(taskPath)) return page([task('1', '交周报附件')], api + taskPath + '?page=2');
    return page([task('3', '交周报')]);
  });
  const duplicate = await cli(['done', '交周报'], context);
  assert.equal(duplicate.error.error, 'AMBIGUOUS_TASK');
  assert.deepEqual(duplicate.error.matches.map(x => x.list), ['工作', '个人']);
  assert.equal((await cli(['edit', '周报', '--due', '后天'], context)).error.error, 'TASK_NOT_FOUND');
  assert.equal(context.calls.every(call => call.method === 'GET'), true);
});

test('done and reopen select different eligible tasks; find includes IDs only on request', async () => {
  const context = setup(({ path, method, body }) => {
    if (path === lists) return page([l('A', '工作')]);
    if (method === 'GET') return page([task('a', '会议'), task('b', '会议', 'completed')]);
    return json({ ...task(path.split('/').at(-1), '会议'), ...body });
  });
  const first = await cli(['find', '会'], context);
  assert.deepEqual(first.result.items, [{ title: '会议', list: '工作', status: 'notStarted' }]);
  const second = await cli(['find', '会', '--ids', '--status', 'all'], context);
  assert.deepEqual(second.result.items.map(item => item.id), ['a', 'b']);
  for (const name of ['done', 'reopen']) assert.equal((await cli([name, '会议', '--list', '工作'], context)).code, 0);
  assert.deepEqual(context.calls.filter(call => call.method === 'PATCH').map(call => [call.path, call.body.status]),
    [[taskPath + '/a', 'completed'], [taskPath + '/b', 'notStarted']]);
});

test('show and edit by exact title resolve the correct parent and preserve unrelated fields', async () => {
  const context = setup(({ path, method, body }) => {
    if (path === lists) return page([l('A', '工作')]);
    if (path === taskPath + '/a') return json({ ...task('a', '会议'), body: { content: '资料' }, ...body });
    return page([task('a', '会议')]);
  });
  assert.equal((await cli(['show', '会议'], context)).result.notes, '资料');
  const edit = await cli(['edit', '会议', '--due', '下周一', '--tz', 'Asia/Shanghai'], { ...context, now });
  assert.equal(edit.result.due, '2027-01-04');
  assert.deepEqual(context.calls.at(-1).body, { dueDateTime: { dateTime: '2027-01-04T00:00:00.000', timeZone: 'UTC' } });
});

test('multi-add and multi-done use one batch each with a single title scan per scope', async () => {
  const context = setup(({ path, body }) => {
    if (path === lists) return page([l('A', '任务', 'defaultList')]);
    if (path.startsWith(taskPath)) return page([task('a', '甲'), task('b', '乙')]);
    return json({ responses: body.requests.map(({ id }) => ({ id, status: 200 })) });
  });
  const add = await cli(['add', '甲', '--also', '乙', '--due', '+3d', '--tz', 'UTC'], { ...context, now });
  assert.equal(add.result.succeeded, 2);
  assert.deepEqual(context.calls[1].body.requests.map(r => [r.body.title, r.body.dueDateTime.dateTime]),
    [['甲', '2027-01-03T00:00:00.000'], ['乙', '2027-01-03T00:00:00.000']]);
  const done = await cli(['done', '甲', '--also', '乙'], context);
  assert.equal(done.result.succeeded, 2);
  assert.equal(context.calls.length, 5);
  assert.deepEqual(context.calls.at(-1).body.requests.map(r => r.url), [taskPath + '/a', taskPath + '/b']);
});

test('mixed friendly batches validate all operations before writing and allow relative dates', async t => {
  const filename = join(await folder(t), 'friendly.json');
  const context = setup(({ path, body }) => {
    if (path === lists) return page([l('A', '任务', 'defaultList')]);
    if (path.startsWith(taskPath)) return page([task('a', '甲')]);
    return json({ responses: body.requests.map(({ id }) => ({ id, status: 200 })) });
  });
  const execute = async ops => {
    await writeFile(filename, JSON.stringify(ops));
    return cli(['batch', '--file', filename], { ...context, now });
  };
  const add = { action: 'add', title: '乙', due: '后天', tz: 'UTC' };
  for (const invalid of [{ action: 'complete', match: '丙' }, { action: 'add', title: '丙', du: '明天' },
    { action: 'update', match: '甲', fields: 'local-file' }, { action: 'delete', match: '甲' }]) {
    assert.notEqual((await execute([add, invalid])).code, 0);
  }
  assert.equal(context.calls.every(call => call.method === 'GET'), true);
  const complete = await execute([add, { action: 'complete', match: '甲' }]);
  assert.equal(complete.result.succeeded, 2);
  assert.equal(context.calls.at(-1).body.requests[0].body.dueDateTime.dateTime, '2027-01-02T00:00:00.000');
});

test('“只看逾期”和“只看明天” exclude completed, undated and out-of-scope tasks', async () => {
  const context = setup(() => page([
    task('x', '已完成', 'completed', '2026-12-30T00:00:00'),
    task('y', '逾期', 'notStarted', '2026-12-30T00:00:00'),
    task('z', '未安排'),
    task('t', '今天', 'notStarted', '2026-12-31T00:00:00'),
    task('a', '明天', 'notStarted', '2027-01-01T00:00:00'),
  ]));
  const execute = (...args) => cli(['today', '--list-id', 'A', '--tz', 'UTC', ...args], { ...context, now });
  const overdue = await execute('--overdue-only');
  assert.deepEqual(overdue.result.items.map(task => task.title), ['逾期']);
  assert.equal(overdue.result.overdueCount, 1);
  const tomorrow = await execute('--on', '明天', '--no-overdue');
  assert.deepEqual(tomorrow.result.items.map(task => task.title), ['明天']);
  assert.equal(tomorrow.result.overdueCount, 0);
  assert.equal((await execute('--no-overdue', '--overdue-only')).code, 2);
  assert.equal(context.calls.length, 2);
});

const aiName = 'AI 专用待办';
const aiList = { ...l('A', aiName), isOwner: true, isShared: false };
const personal = l('P', '私人', 'defaultList');
const privatePath = lists + '/P/tasks';

function scoped(respond) {
  return setup(respond, null, {
    scopeEnabled: async () => true, snapshot: async () => ({ connected: true, listId: aiList.id }),
    token: async () => 'mock',
  });
}

function mockLogin(directory) {
  const scopes = [];
  const auth = new Auth(directory, { env: {}, pause: async () => {}, fetcher: async (url, options) => {
    if (url.endsWith('/devicecode')) {
      scopes.push(options.body.get('scope'));
      return json({ device_code: 'hidden', verification_uri: 'https://login.microsoft.com/device',
        user_code: 'USER-CODE', expires_in: 100, interval: 1 });
    }
    return json({ access_token: 'mock-user-' + scopes.length, refresh_token: 'mock-refresh',
      expires_in: 3600, scope: 'Tasks.ReadWrite' });
  } });
  return { auth, scopes };
}

test('default sign-in provisions one AI list, persists the binding and reuses it after sign-in', async t => {
  const dir = await folder(t);
  const { auth, scopes } = mockLogin(dir);
  let present = false;
  const respond = ({ path, method }) => {
    if (path === lists && method === 'POST') { present = true; return json(aiList, 201); }
    if (path === lists) return page(present ? [personal, aiList] : [personal]);
    if (path === lists + '/A') return json(aiList);
    throw new Error('unexpected path');
  };
  const ctx = setup(respond, null, auth);
  assert.deepEqual((await cli(['scope', 'status'], ctx)).result, { enabled: true, connected: false, name: aiName, bound: false });
  assert.equal((await cli(['scope', 'on'], ctx)).result.bound, false);
  const first = await cli(['auth', 'login'], ctx);
  assert.equal(first.code, 0, first.error?.message);
  assert.equal(first.result.defaultList.created, true);
  assert.match(first.messages[0], /https:\/\/login.microsoft.com\/device/);
  assert.equal(scopes[0], 'https://graph.microsoft.com/Tasks.ReadWrite offline_access');
  assert.deepEqual(ctx.calls[1].body, { displayName: aiName });
  const reopened = setup(respond, null, new Auth(dir));
  assert.equal((await cli(['scope', 'status'], reopened)).result.listId, 'A');
  assert.equal(reopened.calls.length, 0);
  assert.equal((await cli(['scope', 'on'], reopened)).result.created, false);
  assert.deepEqual(reopened.calls.map(c => c.path), [lists + '/A']);
  const second = await cli(['auth', 'login', '--write'], ctx);
  assert.equal(second.result.defaultList.created, false);
  assert.equal(ctx.calls.filter(c => c.method === 'POST').length, 1);
  assert.equal(ctx.calls.at(-1).headers.Authorization, 'Bearer mock-user-2');
  await cli(['auth', 'logout'], ctx);
  assert.equal((await cli(['scope', 'status'], ctx)).result.bound, false);
});

test('an existing unbound login requires explicit provisioning and opt-out is reversible without deletes', async t => {
  const dir = await folder(t);
  const { auth, scopes } = mockLogin(dir);
  await auth.login({ write: true }, () => {});
  const respond = ({ path }) => {
    if (path === lists) return page([personal, aiList]);
    if (path === lists + '/A') return json(aiList);
    return page([task('1', path === taskPath ? 'AI' : '个人')]);
  };
  const ctx = setup(respond, null, auth);
  assert.equal((await cli(['today'], ctx)).error.error, 'SCOPE_REQUIRED');
  assert.equal(ctx.calls.length, 0);
  assert.equal((await cli(['default', 'on'], ctx)).result.listId, 'A');
  assert.equal((await cli(['default', 'status'], ctx)).result.listId, 'A');
  assert.equal(scopes.length, 1);
  assert.deepEqual((await cli(['scope', 'off'], ctx)).result, { enabled: false });
  const next = setup(respond, null, new Auth(dir));
  assert.deepEqual((await cli(['task', 'ls'], next)).result.items.map(i => i.title), ['个人', 'AI']);
  await cli(['default', 'on'], next);
  assert.deepEqual((await cli(['task', 'ls'], next)).result.items.map(i => i.title), ['AI']);
  assert.equal(next.calls.every(c => c.method === 'GET'), true);
});

test('scope refuses ambiguous, shared or non-owned lists and never silently falls back on a renamed/deleted pin', async () => {
  for (const candidates of [[aiList, { ...aiList, id: 'B' }], [{ ...aiList, isShared: true }], [{ ...aiList, isOwner: false }]]) {
    const ctx = setup(() => page(candidates), null, { token: async () => 'test', configureScope: (_, fn) => fn(),
      snapshot: async () => ({ connected: true }) });
    assert.equal((await cli(['scope', 'on'], ctx)).error.error, 'SCOPE_CONFLICT');
    assert.deepEqual(ctx.calls.map(c => c.method), ['GET']);
  }
  for (const list of [null, { ...aiList, displayName: '改名' }, { ...aiList, id: 'P' }, { ...aiList, isShared: true }]) {
    const ctx = scoped(() => list ? json(list) : json({}, 404));
    assert.equal((await cli(['add', '不应发送'], ctx)).error.error, list ? 'SCOPE_CONFLICT' : 'SCOPE_MISSING');
    assert.deepEqual(ctx.calls.map(c => [c.method, c.path]), [['GET', lists + '/A']]);
  }
});

test('unqualified reads, ID and title edits, children and bulk writes target the default without expanding', async () => {
  const ctx = scoped(({ path, method, body }) => {
    if (path === lists + '/A') return json(aiList);
    if (path === taskPath && method === 'GET') return page([task('T', '交周报')]);
    if (path === '/$batch') return json({ responses: body.requests.map(({ id }) => ({ id, status: 200 })) });
    if (path.endsWith('/checklistItems')) return page([]);
    return json({ id: 'T', ...body });
  });
  const listed = await cli(['list', 'ls', '--all'], ctx);
  assert.deepEqual(listed.result.items, [{ id: 'A', name: aiName }]);
  for (const args of [['today'], ['find', '周报'], ['done', '交周报'], ['add', '会议'], ['task', 'update', '--id', 'T', '--title', '新名字'],
    ['step', 'ls', '--task', 'T'], ['add', '甲', '--also', '乙'], ['done', '交周报']]) {
    const response = await cli(args, ctx);
    assert.equal(response.code, 0, JSON.stringify(response.error));
  }
  for (const call of ctx.calls) {
    if (call.path === '/$batch') assert.deepEqual(call.body.requests.map(r => r.url), [taskPath, taskPath]);
    else assert.ok(call.path === lists + '/A' || call.path.startsWith(taskPath), call.path);
  }
});

test('explicit list names and IDs override only the requested operations, including children and mixed batches', async t => {
  const ctx = scoped(({ path, method, body }) => {
    if (path === lists && method === 'GET') return page([aiList, personal]);
    if (path === lists + '/A') return json(aiList);
    if (path === '/$batch') return json({ responses: body.requests.map(({ id }) => ({ id, status: 200 })) });
    if (path === privatePath && method === 'GET') return page([task('T', '周报')]);
    if (path.endsWith('/delta')) return json({ value: [], '@odata.deltaLink': api + path + '?$deltatoken=same' });
    if (method === 'GET' && path === lists + '/P') return json(personal);
    if (path.endsWith('/T') || method !== 'GET') return json({ id: 'T', ...body });
    return page([]);
  });
  const file = join(await folder(t), 'mixed.json');
  const rows = [{ action: 'add', title: '甲' }, { action: 'add', title: '乙', listId: 'P' }, { action: 'complete', match: '周报', list: '私人' }];
  await writeFile(file, JSON.stringify(rows));
  for (const args of [['find', '周报', '--list', '私人'], ['add', '甲', '--list', '@default'], ['today', '--list-id', 'P'],
    ['done', '周报', '--list', '私人'], ['edit', '周报', '--list-id', 'P', '--due', '明天'],
    ['task', 'get', '--list-id', 'P', '--id', 'T'], ['task', 'delete', '--list', '私人', '--id', 'T', '--yes'],
    ['list', 'delta', '--all-lists'], ['task', 'delta', '--list', '私人'], ['list', 'add', '--name', '额外'],
    ['list', 'get', '--id', 'P'], ['list', 'rename', '--id', 'P', '--name', '新名'],
    ['step', 'ls', '--list-id', 'P', '--task', 'T'], ['link', 'ls', '--list-id', 'P', '--task', 'T'],
    ['attachment', 'ls', '--list', '私人', '--task', 'T'], ['extension', 'ls', '--list-id', 'P']]) {
    const response = await cli(args, ctx);
    assert.equal(response.code, 0, args.join(' ') + JSON.stringify(response.error));
  }
  assert.ok(!ctx.calls.some(c => c.path.startsWith(lists + '/A')));
  assert.ok(ctx.calls.some(c => c.path === privatePath + '/T' && c.body?.status === 'completed'));
  assert.equal((await cli(['batch', '--file', file], ctx)).result.succeeded, 3);
  assert.deepEqual(ctx.calls.at(-1).body.requests.map(r => r.url), [taskPath, privatePath, privatePath + '/T']);
  assert.equal(ctx.calls.filter(c => c.path === lists + '/A').length, 1);
  assert.equal((await cli(['task', 'delta', '--cursor', api + privatePath + '/delta?$deltatoken=other'], ctx)).code, 2);
  assert.equal(ctx.calls.at(-1).path, lists + '/A');
});

test('all-lists is opt-in for read-only commands, independent of pagination and exact title disambiguation', async () => {
  const ctx = scoped(({ path }) => {
    if (path === lists) return page([aiList, personal]);
    if (path === lists + '/A') return json(aiList);
    if (path === privatePath + '/B') return json(task('B', '仅私人'));
    return page([task('T', '周报', 'notStarted', '2027-01-01T00:00:00'), ...(path === privatePath ? [task('B', '仅私人')] : [])]);
  });
  assert.deepEqual((await cli(['find', '周报', '--all'], ctx)).result.items.map(i => i.list), [aiName]);
  for (const args of [['today', '--on', '2027-01-01'], ['find', '周报'], ['task', 'ls'], ['task', 'search', '--query', '周报']]) {
    const response = await cli([...args, '--all-lists'], ctx);
    assert.deepEqual([...new Set(response.result.items.map(i => i.list))], [aiName, '私人']);
  }
  assert.deepEqual((await cli(['list', 'ls', '--all-lists'], ctx)).result.items.map(i => i.name), [aiName, '私人']);
  assert.equal((await cli(['show', '周报', '--all-lists'], ctx)).error.error, 'AMBIGUOUS_TASK');
  assert.equal((await cli(['show', '仅私人', '--all-lists'], ctx)).result.list, '私人');
  const before = ctx.calls.length;
  for (const args of [['done', '周报', '--all-lists'], ['add', '新建', '--all-lists'], ['list', 'delta'],
    ['today', '--list', '私人', '--all-lists'], ['find', '周报', '--list-id', 'P', '--all-lists']]) {
    assert.equal((await cli(args, ctx)).code, 2);
  }
  assert.equal(ctx.calls.length, before);
  assert.equal((await cli(['done', '仅私人'], ctx)).error.error, 'TASK_NOT_FOUND');
  assert.deepEqual(ctx.calls.slice(before).map(c => c.path), [lists + '/A', taskPath]);
  assert.ok(ctx.calls.every(c => c.method === 'GET'));
});

test('missing default binding never widens a query but permits explicit list selection', async () => {
  const ctx = scoped(({ path }) => path === lists ? page([personal]) : page([task('1', '测试')]));
  ctx.auth.snapshot = async () => ({ connected: true });
  assert.equal((await cli(['today'], ctx)).error.error, 'SCOPE_REQUIRED');
  assert.equal(ctx.calls.length, 0);
  assert.equal((await cli(['find', '测试', '--list', '私人'], ctx)).result.items[0].list, '私人');
  assert.equal((await cli(['find', '测试', '--all-lists'], ctx)).result.items[0].list, '私人');
  assert.equal((await cli(['add', '新任务'], ctx)).error.error, 'SCOPE_REQUIRED');
  assert.equal(ctx.calls.some(c => c.method !== 'GET'), false);
});
