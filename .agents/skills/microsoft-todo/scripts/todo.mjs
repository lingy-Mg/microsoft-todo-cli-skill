import { parseArgs } from 'node:util';
import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { Auth } from './lib/auth.mjs';
import { groups } from './lib/commands.mjs';
import { CliError, flag, invalid, own } from './lib/core.mjs';
import { Graph } from './lib/graph.mjs';
import { quick, quickHelp, runQuick } from './lib/quick.mjs';
import { prepareDefault } from './lib/scope.mjs';

const version = '2.3.0';
const usage = 'node todo.mjs';
const script = realpathSync(fileURLToPath(import.meta.url));

// Anchor sessions to the real installation, never the invoking project's cwd.
// The manager can replace the entire skill package during upgrades.
function stateDirectory() {
  const custom = process.env.TODO_STATE_DIR;
  if (custom) {
    if (!isAbsolute(custom)) throw invalid('TODO_STATE_DIR must be an absolute path.');
    return resolve(custom);
  }
  const skills = dirname(dirname(dirname(script)));
  const container = dirname(skills);
  const project = dirname(container);
  if (basename(skills) === 'skills' && ['.agents', '.codex'].includes(basename(container))) {
    if (!relative(homedir(), project)) return join(container, '.todo-state', 'microsoft-todo');
    return join(project, '.todo-state');
  }
  return join(skills, '.microsoft-todo-state');
}

function shortHelp() {
  const names = Object.entries(groups).map(([group, commands]) => `  ${group.padEnd(12)}${Object.keys(commands).join(', ')}`);
  return [`Microsoft To Do CLI ${version}`, 'auth login 默认申请读写权限并初始化「AI 专用待办」。default status 查看默认设置。', '',
    ...Object.entries(quick).map(([key, [syntax]]) => `  ${usage} ${key} ${syntax}`),
    '', '用 --list 清单名 指定其他清单，--all-lists 跨清单查询，--all 取完当前范围的结果。', '用 --ids 显示标识，help add 查看单条命令，doctor 离线查看版本与缓存位置。', '', ...names, '',
    `更多用法请运行 ${usage} help <group> [command]`].join('\n');
}

function help(group, verb) {
  if (!group) return shortHelp();
  if (group === 'doctor') return `${usage} doctor\n离线查看版本、实际脚本与缓存位置，不读取凭据。`;
  if (own(quick, group)) return quickHelp(group);
  if (!own(groups, group)) throw invalid(`Unknown command group ${JSON.stringify(group)}.`);
  const commands = groups[group];
  if (!verb) {
    return Object.entries(commands).map(([name, spec]) => `${usage} ${group} ${name} ${spec.usage}`.trimEnd() + `\n  ${spec.description}`).join('\n');
  }
  if (!own(commands, verb)) throw invalid(`Unknown command ${JSON.stringify(verb)} for ${group}.`);
  const spec = commands[verb];
  const flags = Object.entries(spec.options).filter(([key]) => key !== 'tz').map(([key, value]) => `--${key}${value.type === 'string' ? ' VALUE' : ''}${value.multiple ? ' (repeatable)' : ''}`);
  return [`${usage} ${group} ${verb} ${spec.usage}`.trimEnd(), spec.description, ...(flags.length ? ['Options:', ...flags.map(value => `  ${value}`)] : [])].join('\n');
}

export async function run(argv, settings = {}) {
  const out = settings.out ?? (value => process.stdout.write(`${value}\n`));
  const err = settings.err ?? (value => process.stderr.write(`${value}\n`));
  try {
    const [group, verb, ...args] = argv;
    if (argv.length === 1 && group === '--version') return (out(version), 0);
    if (!group || group === '--help' || group === '-h') return (out(shortHelp()), 0);
    if (group === 'help') return (out(help(verb, args[0])), 0);
    if (group === 'doctor') {
      if (argv.length === 2 && ['--help', '-h'].includes(verb)) return (out(help(group)), 0);
      if (argv.length !== 1) throw invalid('doctor takes no arguments.');
      out(JSON.stringify({ version, node: process.version, script, stateDir: stateDirectory() }));
      return 0;
    }
    const auth = settings.auth ?? new Auth(stateDirectory());
    const graph = settings.graph ?? new Graph(auth);
    const context = { auth, graph, display: err, now: settings.now ?? new Date() };
    if (own(quick, group)) {
      const { values, positionals } = readArgs(argv.slice(1), quick[group][1], true);
      if (values.help) return (out(quickHelp(group)), 0);
      await prepareDefault(context, group);
      out(JSON.stringify(await runQuick(context, group, positionals, values)));
      return 0;
    }
    if (!verb || verb === '--help' || verb === '-h') return (out(help(group)), 0);
    if (!own(groups, group) || !own(groups[group], verb)) throw invalid(`Unknown command ${JSON.stringify(`${group} ${verb}`)}. Run ${usage} help.`);
    if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) return (out(help(group, verb)), 0);
    const spec = groups[group][verb];
    const { values: options } = readArgs(args, spec.options);
    if (options.help) return (out(help(group, verb)), 0);
    await prepareDefault(context, group);
    const value = await spec.run(context, options);
    out(JSON.stringify(value));
    return 0;
  } catch (error) {
    const publicError = error instanceof CliError ? error : new CliError('LOCAL_ERROR', error.message);
    err(JSON.stringify({ error: publicError.code, message: publicError.message, ...publicError.detail }));
    return publicError.exit;
  }
}

function readArgs(args, options, allowPositionals = false) {
  try {
    const parsed = parseArgs({ args, options: { ...options, help: { ...flag, short: 'h' } }, tokens: true, allowPositionals });
    const seen = new Set();
    for (const token of parsed.tokens) {
      if (token.kind !== 'option') continue;
      if (seen.has(token.name) && !options[token.name]?.multiple) throw invalid(`--${token.name} can only be supplied once.`);
      seen.add(token.name);
    }
    return parsed;
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw invalid(error.message);
  }
}

export function isEntry(url) {
  if (!process.argv[1]) return false;
  try { return !relative(realpathSync(process.argv[1]), realpathSync(fileURLToPath(url))); }
  catch { return false; }
}

if (isEntry(import.meta.url)) process.exitCode = await run(process.argv.slice(2));
