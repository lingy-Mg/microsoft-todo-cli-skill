import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { CliError, invalid } from './core.mjs';

const publicClient = '14d82eec-204b-4c2f-b7e8-296a70dab67e';
const graph = 'https://graph.microsoft.com';
const identity = 'https://login.microsoftonline.com';
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const signIn = 'Run auth login in an interactive terminal.';
const signInWrite = 'Run auth login --write in an interactive terminal.';
const credentialFile = process.platform === 'win32' ? 'session.dpapi' : 'session.json';

function windowsProtect(value, decrypt) {
  const operation = decrypt ? 'Unprotect' : 'Protect';
  const command = `$ErrorActionPreference = 'Stop';
    [void][Reflection.Assembly]::Load('System.Security, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b03f5f7f11d50a3a');
    $inputBytes = [Convert]::FromBase64String([Console]::In.ReadToEnd());
    $data = [Security.Cryptography.ProtectedData]::${operation}($inputBytes, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser);
    [Console]::Write([Convert]::ToBase64String($data))`;
  const encoded = Buffer.from(command, 'utf16le').toString('base64');
  const { stdout, status } = spawnSync('powershell.exe', [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded,
  ], { input: value, encoding: 'utf8', windowsHide: true, timeout: 10000 });
  if (status !== 0 || !stdout?.trim()) {
    throw new CliError('AUTH_STORAGE', `Windows could not ${decrypt ? 'open' : 'protect'} the project session. Use the same Windows user, or run auth logout and sign in again.`, 3);
  }
  return stdout.trim();
}

export class Auth {
  #active;
  constructor(directory, { fetcher = fetch, pause = sleep, env = process.env } = {}) {
    Object.assign(this, { directory, fetcher, pause, env });
    this.filename = join(directory, credentialFile);
  }

  async #load() {
    let contents;
    try {
      contents = await readFile(this.filename, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
    try {
      if (process.platform === 'win32') {
        contents = Buffer.from(windowsProtect(contents, true), 'base64').toString('utf8');
      }
      const session = JSON.parse(contents);
      if (!session?.access || !Number.isFinite(session.expires) || !uuid.test(session.clientId) ||
          !validTenant(session.tenant) || !['Tasks.Read', 'Tasks.ReadWrite'].includes(session.scope)) {
        throw new Error('Invalid session');
      }
      return session;
    } catch (error) {
      if (error instanceof CliError) throw error;
      throw new CliError('AUTH_STORAGE', 'The project session could not be read. Run auth logout, then sign in again.', 3);
    }
  }

  async #save(session) {
    // The host project may have no .gitignore of its own.
    await writeFile(join(this.directory, '.gitignore'), '*\n', { flag: 'wx', mode: 0o600 }).catch(error => {
      if (error.code !== 'EEXIST') throw error;
    });
    const temp = join(this.directory, `${randomUUID()}.tmp`);
    let contents = JSON.stringify(session);
    if (process.platform === 'win32') contents = windowsProtect(Buffer.from(contents).toString('base64'), false);
    try {
      await writeFile(temp, contents, { mode: 0o600, flag: 'wx' });
      await rename(temp, this.filename);
    } finally {
      await rm(temp, { force: true });
    }
  }

  async #locked(action, name = 'session.lock') {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const lock = join(this.directory, name);
    const deadline = Date.now() + 28000;
    for (;;) {
      try {
        await mkdir(lock, { mode: 0o700 });
        break;
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        const info = await stat(lock).catch(error => {
          if (error.code !== 'ENOENT') throw error;
        });
        if (info && Date.now() - info.mtimeMs > 120000) {
          await rmdir(lock).catch(error => {
            if (error.code !== 'ENOENT') throw error;
          });
        }
        if (Date.now() > deadline) throw new CliError('AUTH_BUSY', 'Another command is updating the project session. Try again shortly.', 3);
        await sleep(200);
      }
    }
    try {
      return await action();
    } finally {
      await rmdir(lock);
    }
  }

  async #post(tenant, action, fields) {
    let response;
    try {
      response = await this.fetcher(`${identity}/${tenant}/oauth2/v2.0/${action}`, {
        method: 'POST', body: new URLSearchParams(fields), redirect: 'error',
        signal: AbortSignal.timeout(15000),
      });
    } catch {
      throw new CliError('AUTH_NETWORK', 'Could not reach the Microsoft sign-in endpoint.', 3);
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok && !data.error) data.error = `HTTP_${response.status}`;
    return data;
  }

  async login(options, display) {
    const clientId = options['client-id'] ?? this.env.TODO_CLIENT_ID ?? publicClient;
    const tenant = options.tenant ?? this.env.TODO_TENANT ?? 'common';
    if (!uuid.test(clientId)) throw invalid('--client-id must be an Entra application ID (UUID).');
    if (!validTenant(tenant)) throw invalid('--tenant must be common, consumers, organizations, a tenant UUID, or a tenant domain.');
    const scope = options.write ? 'Tasks.ReadWrite' : 'Tasks.Read';
    const oauthScope = `${graph}/${scope} offline_access`;
    const device = await this.#post(tenant, 'devicecode', { client_id: clientId, scope: oauthScope });
    if (device.error) throw loginError(device.error);
    if (!device.device_code || !device.user_code || !device.verification_uri || !Number.isFinite(device.expires_in)) {
      throw loginError('invalid_device_response');
    }
    const verification = new URL(device.verification_uri);
    if (verification.protocol !== 'https:' || verification.username || verification.password || verification.port ||
        !['microsoft.com', 'www.microsoft.com', 'login.microsoft.com', 'login.microsoftonline.com'].includes(verification.hostname)) {
      throw loginError('invalid_verification_url');
    }
    display(`Open ${verification.href} and enter ${device.user_code}. This code is for the person signing in.`);
    let interval = Math.max(1, Number(device.interval) || 5) * 1000;
    const deadline = Date.now() + device.expires_in * 1000;
    while (Date.now() + interval < deadline) {
      await this.pause(interval);
      let result;
      try {
        result = await this.#post(tenant, 'token', {
          grant_type: 'urn:ietf:params:oauth:grant-type:device_code', client_id: clientId, device_code: device.device_code,
        });
      } catch (error) {
        if (error.code !== 'AUTH_NETWORK') throw error;
        interval = Math.min(30000, interval * 2);
        continue;
      }
      if (result.error === 'authorization_pending') continue;
      if (result.error === 'slow_down' || result.error === 'HTTP_429') {
        interval += 5000;
        continue;
      }
      if (result.error) throw loginError(result.error);
      const session = updatedSession({ clientId, tenant, scope, loginId: randomUUID() }, result);
      await this.#locked(() => this.#save(session));
      this.#active = undefined;
      return describe(session);
    }
    throw new CliError('AUTH_EXPIRED', 'The device code expired. Start auth login again if you still want to connect.', 3);
  }

  async status() {
    return describe(await this.#load());
  }

  async scopeEnabled() {
    try {
      const mode = await readFile(join(this.directory, 'scope.off'), 'utf8');
      if (mode !== 'all') throw new CliError('INVALID_SCOPE', 'Invalid default list setting. Run default on.', 5);
      return false;
    } catch (error) {
      if (error.code === 'ENOENT') return true;
      throw error;
    }
  }

  async configureScope(enabled, action) {
    return this.#locked(async () => {
      const file = join(this.directory, 'scope.off');
      if (enabled) await rm(file, { force: true });
      else await writeFile(file, 'all', { mode: 0o600 });
      return action();
    }, 'scope.lock');
  }

  // Keep one command on a single login even if another terminal changes accounts.
  async snapshot() {
    this.#active = await this.#load();
    return { ...describe(this.#active), listId: this.#active?.aiListId };
  }

  async bindList(id) {
    await this.#locked(async () => {
      const current = checkSession(await this.#load(), false);
      this.#checkLogin(current);
      const updated = { ...current, loginId: current.loginId ?? randomUUID(), aiListId: id };
      await this.#save(updated);
      this.#active = updated;
    });
  }

  #checkLogin(current) {
    if (this.#active && this.#active.loginId !== current.loginId) {
      throw new CliError('LOGIN_CHANGED', 'The active account changed. Run default status before continuing.', 3);
    }
  }

  async logout() {
    this.#active = undefined;
    if (!(await stat(this.directory).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    }))) return { connected: false };
    await this.#locked(() => rm(this.filename, { force: true }));
    return { connected: false };
  }

  async token({ write = false, rejected } = {}) {
    const current = checkSession(this.#active ?? await this.#load(), write);
    if (usable(current, rejected)) return current.access;
    return this.#locked(async () => {
      const session = checkSession(await this.#load(), write);
      this.#checkLogin(session);
      if (usable(session, rejected)) return session.access;
      if (!session.refresh) throw new CliError('AUTH_REQUIRED', signIn, 3);
      const result = await this.#post(session.tenant, 'token', {
        grant_type: 'refresh_token', client_id: session.clientId, refresh_token: session.refresh,
        scope: `${graph}/${session.scope} offline_access`,
      });
      if (result.error) throw loginError(result.error);
      const updated = updatedSession(session, result);
      await this.#save(updated);
      if (this.#active) this.#active = updated;
      return updated.access;
    });
  }
}

function validTenant(tenant) {
  return ['common', 'consumers', 'organizations'].includes(tenant) || uuid.test(tenant) || /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(tenant);
}

function loginError(code) {
  return new CliError('AUTH_FAILED', `Microsoft authorization failed (${String(code).replace(/[^\w-]/g, '').slice(0, 80)}). Check the account or tenant and use auth login if needed.`, 3);
}

function updatedSession(session, token) {
  if (typeof token.access_token !== 'string' || !Number.isFinite(Number(token.expires_in)) || +token.expires_in <= 0) {
    throw loginError('invalid_token_response');
  }
  if (token.scope && !token.scope.split(' ').some(scope => scope.split('/').at(-1).toLowerCase() === session.scope.toLowerCase())) {
    throw loginError('missing_requested_tasks_scope');
  }
  return { ...session, access: token.access_token, refresh: token.refresh_token ?? session.refresh, expires: Date.now() + +token.expires_in * 1000 };
}

function describe(session) {
  if (!session) return { connected: false };
  return { connected: true, access: session.scope === 'Tasks.ReadWrite' ? 'write' : 'read', tenant: session.tenant,
    expiresAt: new Date(session.expires).toISOString(), refreshable: Boolean(session.refresh) };
}

function checkSession(session, write) {
  if (!session) throw new CliError('AUTH_REQUIRED', write ? signInWrite : signIn, 3);
  if (write && session.scope !== 'Tasks.ReadWrite') throw new CliError('WRITE_AUTH_REQUIRED', signInWrite, 3);
  return session;
}

function usable(session, rejected) {
  return session.access !== rejected && session.expires > Date.now() + 60000;
}
