import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { computeAnalytics } from './analytics.ts';
import { formatForecastReport } from './formatters.ts';
import { runInsights } from './insights.ts';
import { isValidRepeat, loadStore, nextJournalId, saveStore, sortJournalNewest } from './journal.ts';
import { hasTag, normalizeTag, runTagCommand, searchGoals } from './org.ts';
import { runBackup, runDoctor, runImport } from './safety.ts';
import { AREAS, REPEATS, STATUSES, type Area, type ChecklistItem, type Goal, type Status, type StoreData } from './types.ts';

const FILE = process.env.GOALS_FILE ?? path.join('data', 'goals.json');

function fail(msg: string): never {
  console.error(`Error: ${msg}`);
  process.exit(1);
}

let cachedStore: StoreData | null = null;
function loadData(): StoreData {
  try {
    cachedStore = loadStore(FILE);
    return cachedStore;
  } catch (e) {
    fail((e as Error).message);
  }
}
function load(): Goal[] {
  return loadData().goals;
}
function save(goals: Goal[]) {
  const journal = cachedStore ? cachedStore.journal : [];
  saveStore(FILE, { goals, journal });
}
const current = (g: Goal) => g.logs.reduce((s, l) => s + l.value, 0);
const pct = (g: Goal) => (g.target > 0 ? Math.round((current(g) / g.target) * 100) : 0);
const kindOf = (g: Goal) => g.kind ?? 'numeric';
const fmtVal = (v: number) => (v >= 0 ? `+${v}` : String(v));
const validDate = (s: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s;
const validQuarter = (s: string) => /^\d{4}-Q[1-4]$/.test(s);
const validWeek = (s: string) => /^\d{4}-W(0[1-9]|[1-4]\d|5[0-3])$/.test(s);
function isoWeek(s: string): string {
  const d = new Date(Date.parse(s + 'T00:00:00Z'));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const y = d.getUTCFullYear();
  const w = Math.ceil(((d.getTime() - Date.UTC(y, 0, 1)) / 86400000 + 1) / 7);
  return `${y}-W${String(w).padStart(2, '0')}`;
}
function nextId(prefix: string, list: { id: string }[]): string {
  const used = new Set(list.map((x) => x.id));
  let n = 1;
  while (used.has(`${prefix}${n}`)) n++;
  return `${prefix}${n}`;
}
function find(goals: Goal[], id: string | undefined): Goal {
  if (!id) fail('goal id required');
  const m = goals.filter((g) => g.id === id || g.id.startsWith(id));
  const exact = goals.find((g) => g.id === id);
  if (exact) return exact;
  if (m.length === 0) fail(`no goal with id "${id}"`);
  if (m.length > 1) fail(`id "${id}" is ambiguous`);
  return m[0];
}
function findSub<T extends { id: string }>(list: T[], id: string | undefined, label: string): T {
  if (!id) fail(`${label} id required`);
  const exact = list.find((x) => x.id === id);
  if (exact) return exact;
  const m = list.filter((x) => x.id.startsWith(id));
  if (m.length === 0) fail(`no ${label} with id "${id}"`);
  if (m.length > 1) fail(`${label} id "${id}" is ambiguous`);
  return m[0];
}
function num(s: string | undefined, name: string): number {
  if (s === undefined || s.trim() === '' || Number.isNaN(Number(s)) || !Number.isFinite(Number(s))) fail(`--${name} must be a number`);
  return Number(s);
}

const USAGE = `Usage:
  cli add --title T --area ${AREAS.join('|')} --target N --unit U --deadline YYYY-MM-DD [--kind numeric] [--repeat ${REPEATS.join('|')}] [--notes N]
  cli add --title T --area ${AREAS.join('|')} --kind checklist [--items "a;b;c"] --deadline YYYY-MM-DD [--repeat ${REPEATS.join('|')}] [--notes N]
  cli list [--area A] [--status S] [--tag TAG] [--all]
  cli show <goalId>
  cli repeat <goalId> <${REPEATS.join('|')}|none>
  cli search <text> [--all]
  cli tag add <goalId> <tag>
  cli tag remove <goalId> <tag>
  cli tag list [goalId]
  cli archive <goalId>
  cli unarchive <goalId>
  cli journal add "<text>" [--date YYYY-MM-DD] [--today YYYY-MM-DD]
  cli journal list [--week YYYY-Www | --this-week] [--today YYYY-MM-DD]
  cli log <goalId> <value> [--note N] [--date YYYY-MM-DD]
  cli item add <goalId> --title T
  cli check <goalId> <itemId> [--date YYYY-MM-DD] [--today YYYY-MM-DD]
  cli uncheck <goalId> <itemId> [--date YYYY-MM-DD] [--today YYYY-MM-DD]
  cli milestone add <goalId> --title T --quarter YYYY-Qn
  cli milestone done <goalId> <milestoneId>
  cli task add <goalId> --title T [--week YYYY-Www] [--today YYYY-MM-DD]
  cli task done <goalId> <taskId>
  cli done <goalId>
  cli export --format md|csv [--out FILE]
  cli backup
  cli import <file.json|file.csv>
  cli doctor
  cli forecast [--all] [--today YYYY-MM-DD]
  cli today [--all] | review weekly|monthly [--write] | stats [--all]   [--today YYYY-MM-DD]
Env: GOALS_FILE (default data/goals.json), REVIEWS_FILE (default data/reviews.md), BACKUPS_DIR (default backups), TODAY`;

const [cmd, ...rest] = process.argv.slice(2);
if (!cmd || cmd === 'help' || cmd === '--help') {
  console.log(USAGE);
  process.exit(cmd ? 0 : 1);
}

let parsed;
try {
  parsed = parseArgs({
    args: rest,
    allowPositionals: true,
    allowNegative: false,
    options: {
      title: { type: 'string' }, area: { type: 'string' }, target: { type: 'string' },
      unit: { type: 'string' }, deadline: { type: 'string' }, status: { type: 'string' },
      kind: { type: 'string' }, items: { type: 'string' },
      note: { type: 'string' }, notes: { type: 'string' }, date: { type: 'string' }, format: { type: 'string' },
      out: { type: 'string' }, today: { type: 'string' }, quarter: { type: 'string' }, week: { type: 'string' },
      tag: { type: 'string' }, repeat: { type: 'string' },
      'this-week': { type: 'boolean' }, all: { type: 'boolean' },
      write: { type: 'boolean' },
    },
  });
} catch (e) {
  fail((e as Error).message + '\n' + USAGE);
}
const { values: v, positionals: pos } = parsed;

const TODAY = v.today ?? process.env.TODAY ?? new Date().toISOString().slice(0, 10);
if (!validDate(TODAY)) fail('--today must be a valid date in YYYY-MM-DD format');
if (cmd === 'today' || cmd === 'review' || cmd === 'stats') {
  const store = loadData();
  await runInsights(cmd, store.goals, TODAY, pos[0], { write: Boolean(v.write), all: Boolean(v.all), journal: store.journal });
} else if (cmd === 'add') {
  if (!v.title?.trim()) fail('--title is required');
  if (!v.area || !AREAS.includes(v.area as Area)) fail(`--area must be one of: ${AREAS.join(', ')}`);
  const kind = v.kind ?? 'numeric';
  if (kind !== 'numeric' && kind !== 'checklist') fail('--kind must be numeric or checklist');
  if (!v.deadline || !validDate(v.deadline)) fail('--deadline must be a valid date in YYYY-MM-DD format');
  const goals = load();
  let goal: Goal;
  if (kind === 'checklist') {
    const rawItems = v.items ? v.items.split(';').map((s) => s.trim()).filter(Boolean) : [];
    const items: ChecklistItem[] = rawItems.map((title, idx) => ({ id: `i${idx + 1}`, title, done: false }));
    goal = {
      id: randomUUID().slice(0, 8), title: v.title.trim(), area: v.area as Area, kind: 'checklist',
      target: items.length, unit: 'items', deadline: v.deadline, status: 'active',
      milestones: [], tasks: [], items, logs: [],
    };
  } else {
    const target = num(v.target, 'target');
    if (target <= 0) fail('--target must be greater than 0');
    if (!v.unit?.trim()) fail('--unit is required');
    goal = {
      id: randomUUID().slice(0, 8), title: v.title.trim(), area: v.area as Area, target, unit: v.unit.trim(),
      deadline: v.deadline, status: 'active', milestones: [], tasks: [], logs: [],
    };
  }
  if (v.repeat !== undefined) {
    if (!isValidRepeat(v.repeat)) fail(`--repeat must be one of: ${REPEATS.join(', ')}`);
    goal.repeat = v.repeat;
  }
  if (v.notes !== undefined && v.notes.trim()) goal.notes = v.notes.trim();
  goals.push(goal);
  save(goals);
  console.log(`Added goal ${goal.id}: ${goal.title}`);
} else if (cmd === 'list') {
  if (v.area && !AREAS.includes(v.area as Area)) fail(`--area must be one of: ${AREAS.join(', ')}`);
  if (v.status && !STATUSES.includes(v.status as Status)) fail(`--status must be one of: ${STATUSES.join(', ')}`);
  const tagFilter = v.tag !== undefined ? normalizeTag(v.tag) : undefined;
  const goals = load().filter((g) =>
    (v.all || !g.archived) &&
    (!v.area || g.area === v.area) &&
    (!v.status || g.status === v.status) &&
    (!tagFilter || hasTag(g, tagFilter)));
  if (!goals.length) console.log('No goals found.');
  for (const g of goals) {
    const tags = (g.tags ?? []).length ? `  #${(g.tags ?? []).join(' #')}` : '';
    const rep = g.repeat ? `  [repeat: ${g.repeat}]` : '';
    const arch = g.archived ? '  [archived]' : '';
    console.log(`${g.id}  ${g.title}  [${g.area}]  ${current(g)}/${g.target} ${g.unit} (${pct(g)}%)  due ${g.deadline}  ${g.status}${rep}${tags}${arch}`);
  }
} else if (cmd === 'show') {
  const g = find(load(), pos[0]);
  console.log(`${g.title} (${g.id})`);
  console.log(`Area:     ${g.area}`);
  console.log(`Kind:     ${kindOf(g)}`);
  console.log(`Status:   ${g.status}`);
  if (g.repeat) console.log(`Repeat:   ${g.repeat}`);
  if (g.archived) console.log(`Archived: yes`);
  if (g.tags?.length) console.log(`Tags:     ${g.tags.join(', ')}`);
  if (g.notes) console.log(`Notes:    ${g.notes}`);
  console.log(`Deadline: ${g.deadline}`);
  console.log(`Progress: ${current(g)}/${g.target} ${g.unit} (${pct(g)}%)`);
  if (kindOf(g) === 'checklist' || g.items?.length) {
    console.log('\nChecklist items:');
    if (!g.items?.length) console.log('- none');
    for (const it of g.items ?? []) {
      console.log(`- [${it.done ? 'x' : ' '}] (${it.id}) ${it.title}${it.done && it.doneDate ? ` (done ${it.doneDate})` : ''}`);
    }
  }
  console.log('\nMilestones:');
  if (!g.milestones.length) console.log('- none');
  for (const m of g.milestones) console.log(`- [${m.done ? 'x' : ' '}] (${m.id}) ${m.quarter} ${m.title}`);
  console.log('\nTasks:');
  if (!g.tasks.length) console.log('- none');
  for (const t of g.tasks) console.log(`- [${t.done ? 'x' : ' '}] (${t.id}) ${t.week} ${t.title}`);
  console.log('\nLogs:');
  if (!g.logs.length) console.log('- none');
  for (const l of g.logs) console.log(`- ${l.date}: ${fmtVal(l.value)}${l.note ? ' — ' + l.note : ''}`);
} else if (cmd === 'log') {
  const goals = load();
  const g = find(goals, pos[0]);
  if (kindOf(g) === 'checklist') fail(`goal ${g.id} is a checklist goal; use check/uncheck instead of log`);
  if (pos[1] === undefined) fail('value required: log <goalId> <value>');
  const value = num(pos[1], 'value');
  const date = v.date ?? TODAY;
  if (!validDate(date)) fail('--date must be a valid date in YYYY-MM-DD format');
  if (g.status !== 'active') fail(`goal ${g.id} is ${g.status}; cannot log progress`);
  g.logs.push({ date, value, note: v.note ?? '' });
  save(goals);
  console.log(`Logged ${value} ${g.unit} on "${g.title}": ${current(g)}/${g.target} (${pct(g)}%)`);
} else if (cmd === 'item') {
  const sub = pos[0];
  if (sub !== 'add') fail('item subcommand must be "add": item add <goalId> --title T');
  const goals = load();
  const g = find(goals, pos[1]);
  if (kindOf(g) !== 'checklist') fail(`goal ${g.id} is not a checklist goal`);
  if (!v.title?.trim()) fail('--title is required');
  g.items = g.items ?? [];
  const item: ChecklistItem = { id: nextId('i', g.items), title: v.title.trim(), done: false };
  g.items.push(item);
  g.unit = 'items';
  g.target = g.items.length;
  save(goals);
  console.log(`Added item ${item.id} to "${g.title}": ${item.title} (target now ${g.target} items)`);
} else if (cmd === 'check' || cmd === 'uncheck') {
  const goals = load();
  const g = find(goals, pos[0]);
  if (kindOf(g) !== 'checklist') fail(`goal ${g.id} is not a checklist goal`);
  if (g.status !== 'active') fail(`goal ${g.id} is ${g.status}; cannot ${cmd} items`);
  g.items = g.items ?? [];
  const item = findSub(g.items, pos[1], 'item');
  const date = v.date ?? TODAY;
  if (!validDate(date)) fail('--date must be a valid date in YYYY-MM-DD format');
  if (cmd === 'check') {
    if (item.done) {
      console.log(`Item ${item.id} is already checked: ${item.title}`);
      process.exit(0);
    }
    item.done = true;
    item.doneDate = date;
    g.logs.push({ date, value: 1, note: `checked: ${item.title}` });
    save(goals);
    console.log(`Checked ${item.id} on "${g.title}": ${current(g)}/${g.target} (${pct(g)}%)`);
  } else {
    if (!item.done) {
      console.log(`Item ${item.id} is already unchecked: ${item.title}`);
      process.exit(0);
    }
    item.done = false;
    delete item.doneDate;
    g.logs.push({ date, value: -1, note: `unchecked: ${item.title}` });
    save(goals);
    console.log(`Unchecked ${item.id} on "${g.title}": ${current(g)}/${g.target} (${pct(g)}%)`);
  }
} else if (cmd === 'milestone') {
  const sub = pos[0];
  if (sub !== 'add' && sub !== 'done') fail('milestone subcommand must be "add" or "done"');
  const goals = load();
  const g = find(goals, pos[1]);
  if (sub === 'add') {
    if (!v.title?.trim()) fail('--title is required');
    if (!v.quarter || !validQuarter(v.quarter)) fail('--quarter must be in YYYY-Qn format (n = 1..4)');
    const m = { id: nextId('m', g.milestones), title: v.title.trim(), quarter: v.quarter, done: false };
    g.milestones.push(m);
    save(goals);
    console.log(`Added milestone ${m.id} to "${g.title}": ${m.quarter} ${m.title}`);
  } else {
    const m = findSub(g.milestones, pos[2], 'milestone');
    if (m.done) {
      console.log(`Milestone ${m.id} is already done: ${m.title}`);
      process.exit(0);
    }
    m.done = true;
    save(goals);
    console.log(`Marked milestone ${m.id} done on "${g.title}": ${m.title}`);
  }
} else if (cmd === 'task') {
  const sub = pos[0];
  if (sub !== 'add' && sub !== 'done') fail('task subcommand must be "add" or "done"');
  const goals = load();
  const g = find(goals, pos[1]);
  if (sub === 'add') {
    if (!v.title?.trim()) fail('--title is required');
    const week = v.week ?? isoWeek(TODAY);
    if (!validWeek(week)) fail('--week must be in YYYY-Www format (ww = 01..53)');
    const t = { id: nextId('t', g.tasks), title: v.title.trim(), week, done: false };
    g.tasks.push(t);
    save(goals);
    console.log(`Added task ${t.id} to "${g.title}": ${t.week} ${t.title}`);
  } else {
    const t = findSub(g.tasks, pos[2], 'task');
    if (t.done) {
      console.log(`Task ${t.id} is already done: ${t.title}`);
      process.exit(0);
    }
    t.done = true;
    save(goals);
    console.log(`Marked task ${t.id} done on "${g.title}": ${t.title}`);
  }
} else if (cmd === 'repeat') {
  const value = pos[1];
  if (!value) fail(`repeat value required: repeat <goalId> <${REPEATS.join('|')}|none>`);
  const goals = load();
  const g = find(goals, pos[0]);
  if (value === 'none') {
    delete g.repeat;
    save(goals);
    console.log(`Cleared repeat on "${g.title}" (${g.id})`);
  } else if (isValidRepeat(value)) {
    g.repeat = value;
    save(goals);
    console.log(`Set repeat on "${g.title}" (${g.id}) to ${value}`);
  } else {
    fail(`repeat must be one of: ${REPEATS.join(', ')}, none`);
  }
} else if (cmd === 'journal') {
  const sub = pos[0];
  if (sub === 'add') {
    const text = pos.slice(1).join(' ').trim();
    if (!text) fail('journal text required: journal add "<text>" [--date YYYY-MM-DD]');
    const date = v.date ?? TODAY;
    if (!validDate(date)) fail('--date must be a valid date in YYYY-MM-DD format');
    const store = loadData();
    const entry = { id: nextJournalId(store.journal), date, text };
    store.journal.push(entry);
    saveStore(FILE, store);
    console.log(`Added journal entry ${entry.id} (${entry.date}): ${entry.text}`);
  } else if (sub === 'list') {
    let weekFilter: string | undefined;
    if (v.week !== undefined) {
      if (!validWeek(v.week)) fail('--week must be in YYYY-Www format (ww = 01..53)');
      weekFilter = v.week;
    } else if (v['this-week']) {
      weekFilter = isoWeek(TODAY);
    }
    const store = loadData();
    const entries = sortJournalNewest(
      weekFilter ? store.journal.filter((e) => isoWeek(e.date) === weekFilter) : store.journal,
    );
    if (!entries.length) {
      console.log(weekFilter ? `No journal entries for ${weekFilter}.` : 'No journal entries found.');
    } else {
      for (const e of entries) console.log(`[${e.id}] ${e.date}: ${e.text}`);
    }
  } else {
    fail('journal subcommand must be "add" or "list"');
  }
} else if (cmd === 'tag') {
  runTagCommand(pos[0], load(), find, save, fail, pos[1], pos[2]);
} else if (cmd === 'search') {
  const query = pos.join(' ').trim();
  if (!query) fail('search text required: search <text> [--all]');
  const hits = searchGoals(load(), query, Boolean(v.all));
  if (!hits.length) console.log(`No goals matching "${query}".`);
  for (const { goal: g, matches } of hits) {
    const tags = (g.tags ?? []).length ? `  #${(g.tags ?? []).join(' #')}` : '';
    const arch = g.archived ? '  [archived]' : '';
    console.log(`${g.id}  ${g.title}  [${g.area}]  ${current(g)}/${g.target} ${g.unit} (${pct(g)}%)  matched: ${matches.join(', ')}${tags}${arch}`);
  }
} else if (cmd === 'archive') {
  const goals = load();
  const g = find(goals, pos[0]);
  if (g.archived) {
    console.log(`Goal ${g.id} is already archived: ${g.title}`);
  } else {
    g.archived = true;
    save(goals);
    console.log(`Archived goal ${g.id}: ${g.title}`);
  }
} else if (cmd === 'unarchive') {
  const goals = load();
  const g = find(goals, pos[0]);
  if (!g.archived) {
    console.log(`Goal ${g.id} is not archived: ${g.title}`);
  } else {
    delete g.archived;
    save(goals);
    console.log(`Unarchived goal ${g.id}: ${g.title}`);
  }
} else if (cmd === 'done') {
  const goals = load();
  const g = find(goals, pos[0]);
  g.status = 'done';
  save(goals);
  console.log(`Marked goal ${g.id} done: ${g.title}`);
} else if (cmd === 'export') {
  if (v.format !== 'md' && v.format !== 'csv') fail('--format must be md or csv');
  const goals = load();
  let out: string;
  if (v.format === 'csv') {
    const q = (s: string | number) => `"${String(s).replace(/"/g, '""')}"`;
    const rows = [['id', 'title', 'area', 'kind', 'current', 'target', 'unit', 'percent', 'deadline', 'status'].join(',')];
    for (const g of goals) rows.push([g.id, g.title, g.area, kindOf(g), current(g), g.target, g.unit, pct(g), g.deadline, g.status].map(q).join(','));
    out = rows.join('\n') + '\n';
  } else {
    const lines = ['# 2027 Goals', ''];
    for (const g of goals) {
      lines.push(`## ${g.title} (${g.id})`, '',
        `- Area: ${g.area}`, `- Kind: ${kindOf(g)}`, `- Status: ${g.status}`, `- Deadline: ${g.deadline}`,
        `- Progress: ${current(g)}/${g.target} ${g.unit} (${pct(g)}%)`, '');
      if (g.items?.length) {
        lines.push('Checklist items:');
        for (const it of g.items) lines.push(`- [${it.done ? 'x' : ' '}] ${it.title}${it.done && it.doneDate ? ` (done ${it.doneDate})` : ''}`);
        lines.push('');
      }
      if (g.milestones.length) {
        lines.push('Milestones:');
        for (const m of g.milestones) lines.push(`- [${m.done ? 'x' : ' '}] ${m.quarter} ${m.title}`);
        lines.push('');
      }
      if (g.tasks.length) {
        lines.push('Tasks:');
        for (const t of g.tasks) lines.push(`- [${t.done ? 'x' : ' '}] ${t.week} ${t.title}`);
        lines.push('');
      }
      if (g.logs.length) {
        lines.push('Logs:');
        for (const l of g.logs) lines.push(`- ${l.date}: ${fmtVal(l.value)}${l.note ? ' — ' + l.note : ''}`);
        lines.push('');
      }
    }
    out = lines.join('\n');
  }
  if (v.out) {
    const baseDir = fs.realpathSync(process.cwd());
    const rawOut = String(v.out);
    const resolvedPath = path.resolve(baseDir, rawOut);
    const parentDir = path.dirname(resolvedPath);
    const resolvedParent = fs.existsSync(parentDir) ? fs.realpathSync(parentDir) : fs.realpathSync(path.dirname(parentDir));
    if (resolvedParent !== baseDir && !resolvedParent.startsWith(baseDir + path.sep)) {
      fail('Invalid output path traversal');
    }
    const safePath = path.join(resolvedParent, path.basename(rawOut));
    const finalResolvedPath = fs.existsSync(safePath) ? fs.realpathSync(safePath) : safePath;
    if (finalResolvedPath !== baseDir && !finalResolvedPath.startsWith(baseDir + path.sep)) {
      fail('Invalid output path traversal');
    }
    fs.mkdirSync(path.dirname(safePath), { recursive: true });
    fs.writeFileSync(safePath, out);
    console.error(`Wrote ${v.out}`);
  } else process.stdout.write(out);
} else if (cmd === 'backup') {
  runBackup(FILE);
} else if (cmd === 'import') {
  runImport(FILE, pos[0], TODAY);
} else if (cmd === 'doctor') {
  runDoctor(FILE);
} else if (cmd === 'forecast') {
  const store = loadData();
  const snapshot = computeAnalytics(store.goals, TODAY, Boolean(v.all));
  console.log(formatForecastReport(snapshot));
} else {
  fail(`unknown command "${cmd}"\n${USAGE}`);
}

