import { setTimeout as sleep } from 'node:timers/promises';
import { CliError, invalid, required, retryMilliseconds } from './core.mjs';

const origin = 'https://graph.microsoft.com';
const api = `${origin}/v1.0`;
export const listsPath = '/me/todo/lists';

export function part(value) {
  const id = required(value, 'ID');
  if (id === '.' || id === '..') throw invalid('Invalid resource ID.');
  return encodeURIComponent(id);
}

export const listPath = listId => `${listsPath}/${part(listId)}`;
export const tasksPath = listId => `${listPath(listId)}/tasks`;
export const taskPath = (listId, taskId) => `${tasksPath(listId)}/${part(taskId)}`;

function allowedUrl(path, upload) {
  let url;
  try { url = new URL(path.startsWith('/') ? `${api}${path}` : path); }
  catch { throw invalid('Invalid Microsoft Graph URL.'); }
  if (url.origin !== origin || url.username || url.password || url.hash) {
    throw invalid('Expected a Microsoft Graph v1.0 To Do URL.');
  }
  const normal = /^\/v1\.0\/me\/todo\/lists(?:\/|$)/.test(url.pathname) || url.pathname === '/v1.0/$batch';
  const session = /^\/v1\.0\/(?:me|users\/[^/]+)\/todo\/lists\/[^/]+\/tasks\/[^/]+\/attachmentSessions\/[^/]+\/content$/i.test(url.pathname);
  if (upload ? !session : !normal) throw invalid('Expected a Microsoft Graph v1.0 To Do URL.');
  return url;
}

export class Graph {
  #tokens = new Map();

  constructor(auth, { fetcher = fetch, pause = sleep } = {}) {
    Object.assign(this, { auth, fetcher, pause });
  }

  reset() {
    this.#tokens.clear();
    this.defaultList = undefined;
  }

  async request(path, { method = 'GET', body, headers = {}, raw = false, upload = false } = {}) {
    const url = allowedUrl(path, upload);
    const write = method !== 'GET';
    if (!this.#tokens.has(write)) this.#tokens.set(write, this.auth.token({ write }));
    let token = await this.#tokens.get(write);
    let refreshed = false;
    for (let attempt = 0; ; attempt++) {
      let response;
      try {
        response = await this.fetcher(url, {
          method, redirect: 'error', signal: AbortSignal.timeout(20000),
          body: body === undefined || upload ? body : JSON.stringify(body),
          headers: { Accept: 'application/json', ...(body !== undefined && { 'Content-Type': 'application/json' }),
            ...headers, Authorization: `Bearer ${token}` },
        });
        if (response.status === 204) return null;
        if (response.ok) {
          if (raw) return response;
          const value = await response.text();
          return value ? JSON.parse(value) : null;
        }
      } catch {
        if (!write && attempt < 2) {
          await this.pause(400 * 2 ** attempt);
          continue;
        }
        throw new CliError(write ? 'WRITE_UNCERTAIN' : 'NETWORK', write
          ? 'The write response was interrupted. Check the remote state before repeating it.'
          : 'Could not read the Microsoft Graph response.', 4);
      }
      if (response.status === 401 && !refreshed) {
        await response.body?.cancel();
        const current = await this.#tokens.get(write);
        if (current === token) this.#tokens.set(write, this.auth.token({ write, rejected: token }));
        token = await this.#tokens.get(write);
        refreshed = true;
        continue;
      }
      const transient = response.status === 429 || (!write && [500, 502, 503, 504].includes(response.status));
      const wait = retryMilliseconds(response.headers, attempt);
      if (transient && attempt < 2 && wait <= 12000) {
        await response.body?.cancel();
        await this.pause(wait);
        continue;
      }
      throw await httpError(response, write, wait);
    }
  }

  async *items(path) {
    const seen = new Set();
    const resourcePath = decodeURIComponent(allowedUrl(path).pathname);
    while (path) {
      checkCursor(path, resourcePath, seen);
      const page = await this.request(path);
      if (!Array.isArray(page?.value)) throw new CliError('GRAPH_RESPONSE', 'Expected a collection from Microsoft Graph.', 4);
      yield* page.value;
      path = page['@odata.nextLink'];
    }
  }

  async delta(path, cursor) {
    const seen = new Set();
    const resourcePath = decodeURIComponent(allowedUrl(path).pathname);
    const all = [];
    let next = cursor ?? path;
    while (next) {
      checkCursor(next, resourcePath, seen);
      const page = await this.request(next);
      if (!Array.isArray(page?.value)) throw new CliError('GRAPH_RESPONSE', 'Expected a delta collection from Microsoft Graph.', 4);
      all.push(...page.value);
      next = page['@odata.nextLink'];
      if (!next && page['@odata.deltaLink']) {
        checkCursor(page['@odata.deltaLink'], resourcePath, new Set());
        return { items: all, cursor: page['@odata.deltaLink'] };
      }
    }
    throw new CliError('GRAPH_RESPONSE', 'Microsoft Graph ended the delta response without a cursor.', 4);
  }
}

function checkCursor(path, resourcePath, seen) {
  const url = allowedUrl(path);
  const actualPath = decodeURIComponent(url.pathname).replace(/\/microsoft\.graph\.delta$/, '/delta');
  if (actualPath !== resourcePath || seen.has(url.href)) throw invalid('Invalid, mismatched, or repeated Graph cursor.');
  seen.add(url.href);
}

async function httpError(response, write, wait) {
  const data = await response.json().catch(() => null);
  const apiError = typeof data?.error?.code === 'string' ? data.error.code : undefined;
  const detail = { status: response.status, graphCode: apiError, requestId: response.headers.get('request-id') ?? undefined };
  if (response.status === 401) return new CliError('AUTH_REQUIRED', 'Microsoft Graph rejected the session. Run auth login again.', 3, detail);
  if (response.status === 403) return new CliError('FORBIDDEN', 'Microsoft Graph denied this operation. Check the account, delegated permissions, and tenant rules.', 4, detail);
  if (response.status === 404) return new CliError('NOT_FOUND', 'Microsoft Graph could not find the resource. Check its list and ID.', 4, detail);
  if (response.status === 429) return new CliError('THROTTLED', 'Microsoft Graph rate-limited the request.', 4, { ...detail, retryAfterSeconds: Math.ceil(wait / 1000) });
  if (write && (response.status >= 500 || response.status === 408)) {
    return new CliError('WRITE_UNCERTAIN', 'Microsoft Graph could not confirm the write. Check the remote state before repeating it.', 4, detail);
  }
  const message = typeof data?.error?.message === 'string' ? data.error.message.replace(/\s+/g, ' ').slice(0, 300) : undefined;
  return new CliError('GRAPH_ERROR', message ?? `Microsoft Graph returned HTTP ${response.status}.`, 4, detail);
}

export function stripMetadata(entity) {
  return Object.fromEntries(Object.entries(entity ?? {}).filter(([key]) => !key.startsWith('@odata.')));
}

export async function collect(iterable, { limit = 20, filter = () => true, project = value => value } = {}) {
  const items = [];
  for await (const entity of iterable) {
    if (!filter(entity)) continue;
    if (items.length >= limit) return { items, more: true };
    items.push(project(entity));
  }
  return { items, more: false };
}
