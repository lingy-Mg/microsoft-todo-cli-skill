import { CliError } from './core.mjs';
import { listPath, listsPath } from './graph.mjs';

const name = 'AI 专用待办';
const conflict = () => new CliError('SCOPE_CONFLICT',
  '请在微软待办中核对专用清单。它必须是本人所有的、未共享且名称唯一的「AI 专用待办」。未切换到其他清单。', 5);
const missing = () => new CliError('SCOPE_MISSING',
  '已绑定的专用清单不存在。请核实微软待办中的清单，确认后重新登录以建立新绑定。', 5);

function verify(list, id) {
  if (typeof list?.id !== 'string' || !list.id || (id && list.id !== id) ||
      list.displayName !== name || list.isOwner !== true || list.isShared !== false ||
      list.wellknownListName !== 'none') throw conflict();
  return list;
}

async function boundList(graph, id) {
  try { return verify(await graph.request(listPath(id)), id); }
  catch (error) {
    if (error.code === 'NOT_FOUND') throw missing();
    throw error;
  }
}

export async function scopeStatus(auth) {
  if (!await auth.scopeEnabled()) return { enabled: false };
  const { connected, listId } = await auth.snapshot();
  return { enabled: true, name, connected, bound: Boolean(listId), listId };
}

export function turnOn({ auth, graph }) {
  return auth.configureScope(true, async () => {
    const { connected, listId } = await auth.snapshot();
    if (!connected) return { enabled: true, name, connected, bound: false };
    if (listId) {
      await boundList(graph, listId);
      return { enabled: true, name, connected, bound: true, listId, created: false };
    }
    // First use only. Inspect list metadata, never tasks in other lists.
    let found;
    for await (const list of graph.items(listsPath)) {
      if (list.displayName?.normalize('NFKC').trim().toLowerCase() !== name.toLowerCase()) continue;
      if (found) throw conflict();
      found = verify(list);
    }
    const list = found ?? verify(await graph.request(listsPath, { method: 'POST', body: { displayName: name } }));
    await auth.bindList(list.id);
    return { enabled: true, name, connected, bound: true, listId: list.id, created: !found };
  });
}

export async function login(context, options) {
  const { auth, display } = context;
  const enabled = await auth.scopeEnabled();
  const status = await auth.login({ ...options, write: enabled || options.write }, display);
  if (!enabled) return status;
  return { ...status, defaultList: await turnOn(context) };
}

export async function prepareDefault({ auth, graph }, group) {
  graph.reset();
  if (['auth', 'default', 'scope'].includes(group) || !await auth.scopeEnabled()) return;
  const { connected, listId } = await auth.snapshot();
  if (!connected) throw new CliError('AUTH_REQUIRED', 'Run auth login in an interactive terminal.', 3);
  // Only resolve the default if needed. Explicit list selectors remain independent
  // of a missing or renamed AI list. Share one verification across batch entries.
  let pending;
  graph.defaultList = () => {
    if (!listId) throw new CliError('SCOPE_REQUIRED', '请先运行 default on 绑定默认清单。', 5);
    return pending ??= boundList(graph, listId);
  };
}
