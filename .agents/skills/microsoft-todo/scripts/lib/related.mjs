import { randomUUID } from 'node:crypto';
import { constants, createWriteStream } from 'node:fs';
import { copyFile, open, rm } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { CliError, flag, invalid, jsonFile, object, oneOf, own, required, string } from './core.mjs';
import { collect, listPath, part, stripMetadata, taskPath } from './graph.mjs';

const mb = 1024 * 1024;

export function relatedCommands({ command, selectedList, relatedPath, limitOf, deletionRequested, deleteResource, windowOptions, listOptions }) {
  const taskOptions = { ...listOptions, task: string };
  const selector = '(--list-id ID | --list NAME) --task TASK_ID';
  const withId = { ...taskOptions, id: string };
  const stepFields = { name: string, checked: string };
  const linkFields = { name: string, url: string, app: string, 'external-id': string };
  const createCrud = (resource, title, project, fields, options, usage) => ({
    ls: command(`${selector} [--limit N | --all] [--full]`, `List ${title}.`, { ...taskOptions, ...windowOptions }, async ({ graph }, flags) => {
      const limit = limitOf(flags);
      const path = await relatedPath(graph, flags, resource);
      return collect(graph.items(path), { limit, project: flags.full ? stripMetadata : project });
    }),
    get: command(`${selector} --id ID`, `Read a ${title} item.`, withId, async ({ graph }, flags) =>
      stripMetadata(await graph.request(`${await relatedPath(graph, flags, resource)}/${part(flags.id)}`))),
    add: command(`${selector} ${usage.add}`, `Create a ${title} item.`, { ...taskOptions, ...options }, async ({ graph }, flags) => {
      const body = fields(flags, true);
      const path = await relatedPath(graph, flags, resource);
      return project(await graph.request(path, { method: 'POST', body }));
    }),
    update: command(`${selector} --id ID ${usage.update}`, `Edit a ${title} item.`, { ...withId, ...options }, async ({ graph }, flags) => {
      const body = fields(flags, false);
      const path = await relatedPath(graph, flags, resource);
      const entity = await graph.request(`${path}/${part(flags.id)}`, { method: 'PATCH', body });
      return project(entity ?? { id: flags.id, ...body });
    }),
    delete: remove(resource, title),
  });

  function remove(resource, title) {
    return command(`${selector} --id ID --yes`, `Delete a ${title} item.`, { ...withId, yes: flag }, async ({ graph }, flags) => {
      deletionRequested(flags);
      const path = await relatedPath(graph, flags, resource);
      return deleteResource(graph, `${path}/${part(flags.id)}`, flags.id);
    });
  }

  const step = createCrud('checklistItems', 'checklist', stepSummary, checklistFields, stepFields, {
    add: '--name TEXT [--checked true|false]', update: '[--name TEXT] [--checked true|false]',
  });
  const link = createCrud('linkedResources', 'linked resource', linkSummary, linkedFields, linkFields, {
    add: '--name NAME --url URL [--app NAME] [--external-id ID]', update: '[--name NAME] [--url URL] [--app NAME] [--external-id ID]',
  });
  const attachment = {
    ls: command(`${selector} [--limit N | --all]`, 'List attachment names, sizes and IDs.', { ...taskOptions, limit: string, all: flag },
      async ({ graph }, flags) => {
        const limit = limitOf(flags);
        return collect(graph.items(await relatedPath(graph, flags, 'attachments')), { limit, project: attachmentSummary });
      }),
    get: command(`${selector} --id ID`, 'Read attachment metadata.', withId, async ({ graph }, flags) => {
      const base = await relatedPath(graph, flags, 'attachments');
      return attachmentSummary(await graph.request(`${base}/${part(flags.id)}`));
    }),
    add: command(`${selector} --file PATH [--name NAME] [--content-type TYPE]`, 'Upload a local file selected by the user.',
      { ...taskOptions, file: string, name: string, 'content-type': string }, async ({ graph }, flags) => {
        const filename = required(flags.file, '--file');
        const name = required(flags.name ?? basename(filename), '--name');
        const file = await open(filename, 'r');
        try {
          const info = await file.stat();
          if (!info.isFile() || info.size > 25 * mb) throw invalid('--file needs a regular file up to 25 MiB.');
          const path = await relatedPath(graph, flags, 'attachments');
          return await uploadAttachment(graph, path, file, info.size, name, flags['content-type'] ?? 'application/octet-stream');
        } finally { await file.close(); }
      }),
    download: command(`${selector} --id ID --out PATH`, 'Save an attachment to a new local file.', { ...withId, out: string },
      async ({ graph }, flags) => {
        const output = resolve(required(flags.out, '--out'));
        const base = await relatedPath(graph, flags, 'attachments');
        const response = await graph.request(`${base}/${part(flags.id)}/$value`, { raw: true, headers: { Accept: '*/*' } });
        return downloadAttachment(response, output);
      }),
    delete: remove('attachments', 'attachment'),
  };

  const extensionSelector = '(--list-id ID | --list NAME) [--task TASK_ID]';
  async function extensionParent(graph, options) {
    const list = await selectedList(graph, options);
    if (!list) throw invalid('Supply --list-id or --list.');
    return options.task === undefined ? listPath(list.id) : taskPath(list.id, options.task);
  }

  const extension = {
    ls: command(`${extensionSelector} [--limit N | --all] [--full]`, 'List open extensions on a list or task.', { ...taskOptions, ...windowOptions },
      async ({ graph }, flags) => {
        const limit = limitOf(flags);
        const path = await extensionParent(graph, flags);
        return collect(graph.items(`${path}/extensions`), { limit, project: flags.full ? stripMetadata : extensionSummary });
      }),
    get: command(`${extensionSelector} --id ID`, 'Read open extension data.', withId, async ({ graph }, flags) => {
      const path = await extensionParent(graph, flags);
      return stripMetadata(await graph.request(`${path}/extensions/${part(flags.id)}`));
    }),
    add: command(`${extensionSelector} --name NAME --file FILE|-`, 'Create an open extension from a JSON object.',
      { ...taskOptions, name: string, file: string }, async ({ graph }, flags) => {
        const name = required(flags.name, '--name');
        const fields = await extensionFields(flags.file);
        const path = await extensionParent(graph, flags);
        const body = { ...fields, '@odata.type': 'microsoft.graph.openTypeExtension', extensionName: name };
        const entity = await graph.request(`${path}/extensions`, { method: 'POST', body });
        return extensionSummary(entity ?? { extensionName: name });
      }),
    update: command(`${extensionSelector} --id ID --file FILE|-`, 'Replace the custom properties of an open extension.',
      { ...withId, file: string }, async ({ graph }, flags) => {
        const fields = await extensionFields(flags.file);
        const path = await extensionParent(graph, flags);
        const body = { ...fields, '@odata.type': 'microsoft.graph.openTypeExtension' };
        const entity = await graph.request(`${path}/extensions/${part(flags.id)}`, { method: 'PATCH', body });
        return extensionSummary(entity ?? { id: flags.id });
      }),
    delete: command(`${extensionSelector} --id ID --yes`, 'Delete an open extension.', { ...withId, yes: flag }, async ({ graph }, flags) => {
      deletionRequested(flags);
      const path = await extensionParent(graph, flags);
      return deleteResource(graph, `${path}/extensions/${part(flags.id)}`, flags.id);
    }),
  };
  return { step, link, attachment, extension };
}

function stepSummary(item) { return { id: item.id, name: item.displayName, checked: item.isChecked }; }
function linkSummary(item) { return { id: item.id, name: item.displayName, url: item.webUrl }; }
function attachmentSummary(item) { return { id: item.id, name: item.name, size: item.size, contentType: item.contentType }; }
function extensionSummary(item) { return { id: item.id, name: item.extensionName }; }

function checklistFields(options, create) {
  const body = {};
  if (create || own(options, 'name')) body.displayName = required(options.name, '--name');
  if (own(options, 'checked')) body.isChecked = oneOf(options.checked, ['true', 'false'], '--checked') === 'true';
  if (!Object.keys(body).length) throw invalid('Supply --name or --checked.');
  return body;
}

function linkedFields(options, create) {
  const body = {};
  if (create || own(options, 'name')) body.displayName = required(options.name, '--name');
  if (create || own(options, 'url')) {
    try {
      const parsed = new URL(required(options.url, '--url'));
      if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password) throw new Error();
      body.webUrl = parsed.href;
    } catch { throw invalid('--url needs an absolute HTTP or HTTPS URL.'); }
  }
  if (own(options, 'app')) body.applicationName = options.app;
  if (own(options, 'external-id')) body.externalId = options['external-id'];
  if (!Object.keys(body).length) throw invalid('Supply at least one link field.');
  return body;
}

async function extensionFields(filename) {
  const fields = await jsonFile(required(filename, '--file'));
  if (!object(fields) || Object.keys(fields).some(key => /^@|^(id|extensionName)$/i.test(key))) {
    throw invalid('Provide a JSON object with custom properties only.');
  }
  return fields;
}

async function uploadAttachment(graph, path, file, size, name, contentType) {
  if (size < 3 * mb) {
    const bytes = await readRange(file, size, 0);
    const body = { '@odata.type': '#microsoft.graph.taskFileAttachment', name, contentType, contentBytes: bytes.toString('base64') };
    return attachmentSummary(await graph.request(path, { method: 'POST', body }));
  }
  const session = await graph.request(`${path}/createUploadSession`, { method: 'POST', body: { attachmentInfo: { attachmentType: 'file', name, size, contentType } } });
  if (!session?.uploadUrl) throw new CliError('GRAPH_RESPONSE', 'Microsoft Graph did not return an attachment upload session.', 4);
  const url = new URL(session.uploadUrl);
  if (!url.pathname.endsWith('/content')) url.pathname += '/content';
  for (let offset = 0; offset < size; ) {
    const length = Math.min(2 * mb, size - offset);
    const body = await readRange(file, length, offset);
    const headers = { 'Content-Type': 'application/octet-stream', 'Content-Length': String(length),
      'Content-Range': `bytes ${offset}-${offset + length - 1}/${size}` };
    const response = await graph.request(url.href, { method: 'PUT', body, headers, raw: true, upload: true });
    if (response.status === 201) {
      await response.body?.cancel();
      const location = response.headers.get('Location');
      const id = location ? decodeURIComponent(new URL(location, url).pathname.split('/').at(-1)) : undefined;
      return { id, name, size, contentType };
    }
    const data = await response.json().catch(() => ({}));
    const ranges = data.nextExpectedRanges ?? data.NextExpectedRanges;
    const next = Array.isArray(ranges) && ranges[0] ? Number(ranges[0].split('-')[0]) : NaN;
    if (next !== offset + length || next >= size) throw new CliError('WRITE_UNCERTAIN', 'The upload could not be confirmed. Check the remote attachment list before uploading again.', 4);
    offset = next;
  }
  throw new CliError('WRITE_UNCERTAIN', 'The upload ended without confirmation.', 4);
}

async function readRange(file, length, position) {
  const buffer = Buffer.alloc(length);
  let offset = 0;
  while (offset < length) {
    const { bytesRead } = await file.read(buffer, offset, length - offset, position + offset);
    if (!bytesRead) throw invalid('The attachment changed while it was being read.');
    offset += bytesRead;
  }
  return buffer;
}

async function downloadAttachment(response, output) {
  const temp = join(dirname(output), `.${randomUUID()}.part`);
  try {
    const input = response.body ? Readable.fromWeb(response.body) : Readable.from([]);
    await pipeline(input, createWriteStream(temp, { flags: 'wx', mode: 0o600 }));
    await copyFile(temp, output, constants.COPYFILE_EXCL);
    return { saved: output };
  } catch (error) {
    if (error.code === 'EEXIST') throw new CliError('FILE_EXISTS', 'The output file already exists. Choose a new --out path.', 2);
    throw error;
  } finally { await rm(temp, { force: true }); }
}
