import { readFile } from 'node:fs/promises';

export class CliError extends Error {
  constructor(code, message, exit = 1, detail = {}) {
    super(message);
    Object.assign(this, { code, exit, detail });
  }
}

export const invalid = message => new CliError('USAGE', message, 2);
export const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
export const own = (value, key) => Object.hasOwn(value, key);

export function required(value, label) {
  if (typeof value !== 'string' || !value.trim()) throw invalid(`${label} is required.`);
  return value;
}

export function oneOf(value, allowed, label) {
  if (!allowed.includes(value)) throw invalid(`${label} must be one of ${allowed.join(', ')}.`);
  return value;
}

export function integer(value, label, min, max) {
  if (!/^\d+$/.test(String(value)) || +value < min || +value > max) {
    throw invalid(`${label} must be an integer from ${min} to ${max}.`);
  }
  return Number(value);
}

export const string = { type: 'string' };
export const flag = { type: 'boolean' };
export const multiple = { type: 'string', multiple: true };

export async function jsonFile(filename) {
  const source = filename === '-' ? await readStdin() : await readFile(filename, 'utf8');
  try {
    return JSON.parse(source.replace(/^\uFEFF/, ''));
  } catch {
    throw invalid('Input must be valid UTF-8 JSON.');
  }
}

async function readStdin() {
  if (process.stdin.isTTY) throw invalid('Pipe JSON to stdin or give a file path.');
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

export function retryMilliseconds(headers, attempt) {
  const value = headers.get('retry-after');
  if (value && /^\d+$/.test(value)) return Number(value) * 1000;
  const instant = Date.parse(value);
  if (Number.isFinite(instant)) return Math.max(0, instant - Date.now());
  return 400 * 2 ** attempt;
}
