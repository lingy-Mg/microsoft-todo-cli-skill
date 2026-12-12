import { integer, invalid, jsonFile, multiple, object, oneOf, own, required, string, flag } from './core.mjs';

export const statuses = ['notStarted', 'inProgress', 'completed', 'waitingOnOthers', 'deferred'];
export const importance = ['low', 'normal', 'high'];
const names = ['title', 'body', 'categories', 'completedDateTime', 'dueDateTime', 'importance', 'isReminderOn',
  'recurrence', 'reminderDateTime', 'startDateTime', 'status'];
const zoned = /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,7}))?)?(Z|[+-]\d{2}:\d{2})?)?$/;
const weekdays = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const windowsZones = { 'China Standard Time': 'Asia/Shanghai', 'Pacific Standard Time': 'America/Los_Angeles',
  'Eastern Standard Time': 'America/New_York', 'GMT Standard Time': 'Europe/London', 'Tokyo Standard Time': 'Asia/Tokyo' };
const formatters = new Map();

export const taskOptions = { title: string, notes: string, html: string, due: string, start: string, reminder: string,
  importance: string, status: string, category: multiple, repeat: string, every: string, clear: multiple, fields: string,
  'reminder-off': flag, tz: string };

export function timezone(option) {
  const value = option ?? process.env.TODO_TZ ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  try { return new Intl.DateTimeFormat('en', { timeZone: value }).resolvedOptions().timeZone; }
  catch { throw invalid('Use an IANA timezone such as Asia/Shanghai or UTC for --tz.'); }
}

function projected(value, zone) {
  if (!formatters.has(zone)) {
    formatters.set(zone, new Intl.DateTimeFormat('sv-SE', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }));
  }
  return formatters.get(zone).format(value).replace(' ', 'T');
}

export function today(zone, now = new Date()) {
  return projected(now, zone).slice(0, 10);
}

function components(value, label) {
  const match = zoned.exec(value);
  if (!match) throw invalid(`${label} needs YYYY-MM-DD or YYYY-MM-DDTHH:mm[:ss] with optional UTC offset.`);
  const [, date, hour = '00', minute = '00', second = '00', decimals = '', offset] = match;
  const base = `${date}T${hour}:${minute}:${second}`;
  const naive = Date.parse(`${base}Z`);
  if (!Number.isFinite(naive) || new Date(naive).toISOString().slice(0, 19) !== base) throw invalid(`${label} has an invalid date or time.`);
  return { base, naive, decimals, offset, hasTime: value.includes('T') };
}

function zonedInstant({ base, naive }, zone, rejectAmbiguous) {
  const offsets = new Set();
  for (const hours of [-36, 0, 36]) {
    const sample = naive + hours * 3600000;
    offsets.add(Date.parse(`${projected(sample, zone)}Z`) - sample);
  }
  const matches = [...offsets].map(offset => naive - offset).filter(instant => projected(instant, zone) === base).sort((a, b) => a - b);
  if (!matches.length || (matches.length > 1 && rejectAmbiguous)) {
    throw invalid(`The local time ${base} falls in a clock change in ${zone}. Supply an explicit UTC offset.`);
  }
  return matches[0];
}

function instant(input, zone, label, timeRequired = false, rejectAmbiguous = true) {
  const parsed = components(input, label);
  if (timeRequired && !parsed.hasTime) throw invalid(`${label} needs a time as well as a date.`);
  const seconds = parsed.offset ? Date.parse(`${parsed.base}${parsed.offset}`) : zonedInstant(parsed, zone, rejectAmbiguous);
  if (!Number.isFinite(seconds)) throw invalid(`${label} has an invalid UTC offset.`);
  return new Date(seconds + Number(parsed.decimals.padEnd(3, '0').slice(0, 3)));
}

const relative = new Map([
  ['今天', 0], ['today', 0], ['明天', 1], ['tomorrow', 1],
  ['后天', 2], ['大后天', 3], ['昨天', -1], ['yesterday', -1],
]);

export function calendarDay(input, anchor, label = 'Date') {
  const value = required(input, label).trim().toLowerCase();
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    components(value, label);
    return value;
  }
  const date = new Date(anchor + 'T00:00:00Z');
  let days = relative.get(value);
  const count = /^(?:\+(\d{1,4})d|(\d{1,4})天后)$/.exec(value);
  if (count) days = Number(count[1] ?? count[2]);
  const weekday = /^(本|这|下|下下)?(?:周|星期)([一二三四五六日天])$/.exec(value);
  if (weekday) {
    const index = Math.min('一二三四五六日天'.indexOf(weekday[2]), 6);
    days = index - (date.getUTCDay() + 6) % 7;
    if (!weekday[1] && days < 0) days += 7;
    else if (weekday[1]?.startsWith('下')) days += 7 * weekday[1].length;
  }
  if (days === undefined) throw invalid(`${label} needs a calendar day (今天, 明天, 后天, 下周一, +3d, YYYY-MM-DD). Use --reminder for a clock time.`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function calendarField(day) {
  // Graph can truncate the clock part. Never shift a calendar day across midnight.
  return { dateTime: day + 'T00:00:00.000', timeZone: 'UTC' };
}

function reminderField(value, anchor, due, zone) {
  const match = /^(?:(.+?)(?:T|\s+))?(\d{1,2}):(\d{2}(?::\d{2}(?:\.\d{1,7})?)?(?:Z|[+-]\d{2}:\d{2})?)$/.exec(value.trim());
  if (!match) throw invalid('Use --reminder "明天 09:00" or specify HH:mm with --due.');
  const day = match[1] ? calendarDay(match[1], anchor, '--reminder') : due;
  if (!day) throw invalid('Supply a day with --reminder, e.g. "明天 09:00", or include --due in this command.');
  const input = `${day}T${match[2].padStart(2, '0')}:${match[3]}`;
  return { dateTime: instant(input, zone, '--reminder', true).toISOString().slice(0, -1), timeZone: 'UTC' };
}

export function dueDay(date, zone) {
  if (!date?.dateTime) return undefined;
  const original = date.dateTime.slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}(?:T00:00(?::00(?:\.0+)?)?Z?)?$/.test(date.dateTime)) return original;
  // Older versions converted local midnight to an instant before submitting it.
  try {
    const source = windowsZones[date.timeZone] ?? date.timeZone ?? 'UTC';
    return today(zone, instant(date.dateTime, source, 'Graph date', false, false));
  } catch {
    return /^\d{4}-\d{2}-\d{2}$/.test(original) ? original : undefined;
  }
}

function localReminder(date, zone) {
  if (!date?.dateTime) return undefined;
  try {
    const source = windowsZones[date.timeZone] ?? date.timeZone ?? 'UTC';
    return projected(instant(date.dateTime, source, 'Graph reminder', true, false), zone);
  } catch { return date; }
}

export function taskSummary(task, zone) {
  return { id: task.id, title: task.title, status: task.status,
    reminder: task.isReminderOn ? localReminder(task.reminderDateTime, zone) : undefined,
    due: dueDay(task.dueDateTime, zone), importance: task.importance === 'high' ? 'high' : undefined,
    removed: own(task, '@removed') ? true : undefined };
}

export function validateFields(fields, create = false) {
  if (!object(fields)) throw invalid('Task fields must be a JSON object.');
  for (const key of Object.keys(fields)) oneOf(key, names, 'Task field');
  if (create || own(fields, 'title')) required(fields.title, 'Task title');
  if (!Object.keys(fields).length) throw invalid('Provide at least one task field to change.');
  if (own(fields, 'status')) oneOf(fields.status, statuses, 'status');
  if (own(fields, 'importance')) oneOf(fields.importance, importance, 'importance');
  if (own(fields, 'categories') && (!Array.isArray(fields.categories) || fields.categories.some(value => typeof value !== 'string'))) {
    throw invalid('categories must be an array of strings.');
  }
  if (own(fields, 'isReminderOn') && typeof fields.isReminderOn !== 'boolean') throw invalid('isReminderOn must be a boolean.');
  if (own(fields, 'body') && (!object(fields.body) || typeof fields.body.content !== 'string' || fields.body.contentType !== 'html')) {
    throw invalid('body must have HTML content, for example {"contentType":"html","content":"Example"}.');
  }
  for (const key of ['completedDateTime', 'dueDateTime', 'reminderDateTime', 'startDateTime']) {
    if (fields[key] !== undefined && fields[key] !== null) {
      if (!object(fields[key])) throw invalid(`${key} must be a Graph dateTimeTimeZone object or null.`);
      required(fields[key].timeZone, `${key}.timeZone`);
      components(required(fields[key].dateTime, `${key}.dateTime`), `${key}.dateTime`);
    }
  }
  if (fields.recurrence != null && (!object(fields.recurrence?.pattern) || !object(fields.recurrence?.range))) {
    throw invalid('recurrence must contain a pattern and range.');
  }
  return fields;
}

export async function fieldsFromOptions(options, { create = false, now = new Date() } = {}) {
  const zone = timezone(options.tz);
  const anchor = today(zone, now);
  const initial = options.fields ? await jsonFile(options.fields) : {};
  if (!object(initial)) throw invalid('--fields must contain a JSON object.');
  const fields = { ...initial };
  for (const key of ['title', 'status', 'importance']) {
    if (own(options, key)) fields[key] = options[key];
  }
  if (own(options, 'notes') && own(options, 'html')) throw invalid('Choose --notes or --html.');
  if (own(options, 'notes') || own(options, 'html')) {
    const content = own(options, 'notes') ? escapeHtml(options.notes).replace(/\r\n|\r|\n/g, '<br>') : options.html;
    fields.body = { contentType: 'html', content };
  }
  for (const key of ['due', 'start']) {
    if (own(options, key)) fields[`${key}DateTime`] = calendarField(calendarDay(options[key], anchor, `--${key}`));
  }
  if (own(options, 'reminder')) {
    fields.reminderDateTime = reminderField(options.reminder, anchor, dueDay(fields.dueDateTime, zone), zone);
    fields.isReminderOn = true;
  }
  if (options['reminder-off']) {
    if (own(options, 'reminder')) throw invalid('Choose --reminder or --reminder-off.');
    fields.isReminderOn = false;
  }
  if (options.category) fields.categories = options.category.map(category => required(category, '--category'));
  if (options.every && !options.repeat) throw invalid('--every requires --repeat.');
  if (options.repeat) {
    const start = dueDay(fields.startDateTime ?? fields.dueDateTime, zone) ?? anchor;
    fields.recurrence = recurrence(options.repeat, options.every ?? '1', start);
  }
  const cleared = { due: { dueDateTime: null }, start: { startDateTime: null }, reminder: { reminderDateTime: null, isReminderOn: false },
    repeat: { recurrence: null }, notes: { body: { contentType: 'html', content: '' } }, categories: { categories: [] } };
  for (const key of options.clear ?? []) {
    oneOf(key, Object.keys(cleared), '--clear');
    if (Object.keys(cleared[key]).some(field => own(fields, field))) throw invalid(`--clear ${key} conflicts with a supplied value.`);
    Object.assign(fields, cleared[key]);
  }
  return validateFields(fields, create);
}

function recurrence(type, every, startDate) {
  oneOf(type, ['daily', 'weekly', 'monthly', 'yearly'], '--repeat');
  const interval = integer(every, '--every', 1, 99);
  const start = new Date(`${startDate}T00:00:00Z`);
  const pattern = { type, interval };
  if (type === 'weekly') Object.assign(pattern, { daysOfWeek: [weekdays[start.getUTCDay()]], firstDayOfWeek: 'monday' });
  if (type === 'monthly' || type === 'yearly') {
    pattern.type = type === 'monthly' ? 'absoluteMonthly' : 'absoluteYearly';
    pattern.dayOfMonth = start.getUTCDate();
    if (type === 'yearly') pattern.month = start.getUTCMonth() + 1;
  }
  return { pattern, range: { type: 'noEnd', startDate } };
}

function escapeHtml(text) {
  const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return text.replace(/[&<>"']/g, character => entities[character]);
}
