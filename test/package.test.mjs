import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const pack = '.agents/skills/microsoft-todo';
const entry = 'scripts/todo.mjs';

async function sandbox(t) {
  const folder = await mkdtemp(join(tmpdir(), 'todo 程序 '));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const cwd = join(folder, 'other project');
  await mkdir(cwd);
  await writeFile(join(cwd, 'todo.mjs'), 'throw Error("wrong script")');
  const env = { ...process.env };
  delete env.TODO_STATE_DIR;
  return { folder, run: (script, ...args) => execFileSync(process.execPath, [script, ...args],
    { cwd, env, encoding: 'utf8' }).trim() };
}

test('copied skill runs standalone outside its source project without installing or creating state', async t => {
  const { folder, run } = await sandbox(t);
  const copy = join(folder, '目标项目', pack);
  await cp(join(root, pack), copy, { recursive: true });
  const script = join(copy, entry);
  const info = JSON.parse(run(script, 'doctor'));
  assert.equal(info.script, script);
  assert.equal(info.version, run(script, '--version'));
  assert.equal(info.stateDir, join(folder, '目标项目', '.todo-state'));
  assert.deepEqual(JSON.parse(run(script, 'auth', 'status')), { connected: false });
  assert.ok(run(script, 'help', 'done').includes('done'));
  assert.deepEqual(await readdir(join(folder, '目标项目')), ['.agents']);
  const state = join(folder, '目标项目', '.todo-state');
  await mkdir(state);
  await writeFile(join(state, 'keep.txt'), 'retained');
  await rm(copy, { recursive: true });
  await cp(join(root, pack), copy, { recursive: true });
  assert.equal(JSON.parse(run(script, 'doctor')).stateDir, state);
  assert.equal(await readFile(join(state, 'keep.txt'), 'utf8'), 'retained');
});

test('root and bundled entries preserve the original project session path', async t => {
  const { run } = await sandbox(t);
  const info = JSON.parse(run(join(root, 'todo.mjs'), 'doctor'));
  assert.equal(info.stateDir, join(root, '.todo-state'));
  assert.deepEqual(JSON.parse(run(join(root, pack, entry), 'doctor')), info);
});

test('a Windows junction or symlink preserves the real installation and login location', async t => {
  const { folder, run } = await sandbox(t);
  const link = join(folder, 'linked', pack);
  await mkdir(dirname(link), { recursive: true });
  try {
    await symlink(join(root, pack), link, process.platform === 'win32' ? 'junction' : 'dir');
  } catch (error) {
    if (error.code === 'EPERM' || error.code === 'EACCES') return t.skip('Environment disallows links.');
    throw error;
  }
  const info = JSON.parse(run(join(root, 'todo.mjs'), 'doctor'));
  assert.deepEqual(JSON.parse(run(join(link, entry), 'doctor')), info);
});

test('standalone copy keeps state outside the exported skill and accepts an explicit absolute override', async t => {
  const { folder, run } = await sandbox(t);
  const copy = join(folder, 'portable', 'microsoft-todo');
  await cp(join(root, pack), copy, { recursive: true });
  const script = join(copy, entry);
  assert.equal(JSON.parse(run(script, 'doctor')).stateDir, join(folder, 'portable', '.microsoft-todo-state'));
  const shared = join(folder, 'private state');
  const info = JSON.parse(execFileSync(process.execPath, [script, 'doctor'], {
    env: { ...process.env, TODO_STATE_DIR: shared }, encoding: 'utf8',
  }));
  assert.equal(info.stateDir, shared);
  assert.deepEqual(await readdir(join(folder, 'portable')), ['microsoft-todo']);
});
