import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { runInsights } from './insights.ts';
import { AREAS, STATUSES, type Area, type Goal, type Status } from './types.ts';

const FILE = process.env.GOALS_FILE ?? path.join('data', 'goals.json');

function fail(msg: string): never {
  console.error(`Error: ${msg}`);
  process.exit(1);
}

function load(): Goal[] {
  if (!fs.existsSync(FILE)) {
    fs.mkdirSync(path.dirname(path.resolve(FILE)), { recursive: true });
    fs.writeFileSync(FILE, '[]\n');
  }
  try {
    return JSON.parse(fs.readFileSync(FILE, 'utf8')) as Goal[];
  } catch {
    fail(`could not parse ${FILE}`);
  }
}
function save(goals: Goal[]) {
  fs.mkdirSync(path.dirname(path.resolve(FILE)), { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(goals, null, 2) + '\n');
}
const current = (g: Goal) => g.logs.reduce((s, l) => s + l.value, 0);
const pct = (g: Goal) => (g.target > 0 ? Math.round((current(g) / g.target) * 100) : 0);
const validDate = (s: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s;
function find(goals: Goal[], id: string | undefined): Goal {
  if (!id) fail('goal id required');
  const m = goals.filter((g) => g.id === id || g.id.startsWith(id));
  const exact = goals.find((g) => g.id === id);
  if (exact) return exact;
  if (m.length === 0) fail(`no goal with id "${id}"`);
  if (m.length > 1) fail(`id "${id}" is ambiguous`);
  return m[0];
}
function num(s: string | undefined, name: string): number {
  if (s === undefined || s.trim() === '' || isNaN(Number(s)) || !isFinite(Number(s))) fail(`--${name} must be a number`);
  return Number(s);
}

const USAGE = `Usage:
  cli add --title T --area ${AREAS.join('|')} --target N --unit U --deadline YYYY-MM-DD
  cli list [--area A] [--status S]
  cli log <goalId> <value> [--note N] [--date YYYY-MM-DD]
  cli done <goalId>
  cli export --format md|csv [--out FILE]
  cli today | review weekly|monthly | stats   [--today YYYY-MM-DD]`;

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
      note: { type: 'string' }, date: { type: 'string' }, format: { type: 'string' }, out: { type: 'string' }, today: { type: 'string' },
    },
  });
} catch (e) {
  fail((e as Error).message + '\n' + USAGE);
}
const { values: v, positionals: pos } = parsed;

const TODAY = v.today ?? process.env.TODAY ?? new Date().toISOString().slice(0, 10);
if (!validDate(TODAY)) fail('--today must be a valid date in YYYY-MM-DD format');
if (cmd === 'today' || cmd === 'review' || cmd === 'stats') {
  runInsights(cmd, load(), TODAY, pos[0]);
} else if (cmd === 'add') {
  if (!v.title?.trim()) fail('--title is required');
  if (!v.area || !AREAS.includes(v.area as Area)) fail(`--area must be one of: ${AREAS.join(', ')}`);
  const target = num(v.target, 'target');
  if (target <= 0) fail('--target must be greater than 0');
  if (!v.unit?.trim()) fail('--unit is required');
  if (!v.deadline || !validDate(v.deadline)) fail('--deadline must be a valid date in YYYY-MM-DD format');
  const goals = load();
  const goal: Goal = {
    id: randomUUID().slice(0, 8), title: v.title.trim(), area: v.area as Area, target, unit: v.unit.trim(),
    deadline: v.deadline, status: 'active', milestones: [], tasks: [], logs: [],
  };
  goals.push(goal);
  save(goals);
  console.log(`Added goal ${goal.id}: ${goal.title}`);
} else if (cmd === 'list') {
  if (v.area && !AREAS.includes(v.area as Area)) fail(`--area must be one of: ${AREAS.join(', ')}`);
  if (v.status && !STATUSES.includes(v.status as Status)) fail(`--status must be one of: ${STATUSES.join(', ')}`);
  const goals = load().filter((g) => (!v.area || g.area === v.area) && (!v.status || g.status === v.status));
  if (!goals.length) console.log('No goals found.');
  for (const g of goals) {
    console.log(`${g.id}  ${g.title}  [${g.area}]  ${current(g)}/${g.target} ${g.unit} (${pct(g)}%)  due ${g.deadline}  ${g.status}`);
  }
} else if (cmd === 'log') {
  const goals = load();
  const g = find(goals, pos[0]);
  if (pos[1] === undefined) fail('value required: log <goalId> <value>');
  const value = num(pos[1], 'value');
  const date = v.date ?? new Date().toISOString().slice(0, 10);
  if (!validDate(date)) fail('--date must be a valid date in YYYY-MM-DD format');
  if (g.status !== 'active') fail(`goal ${g.id} is ${g.status}; cannot log progress`);
  g.logs.push({ date, value, note: v.note ?? '' });
  save(goals);
  console.log(`Logged ${value} ${g.unit} on "${g.title}": ${current(g)}/${g.target} (${pct(g)}%)`);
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
    const rows = [['id', 'title', 'area', 'current', 'target', 'unit', 'percent', 'deadline', 'status'].join(',')];
    for (const g of goals) rows.push([g.id, g.title, g.area, current(g), g.target, g.unit, pct(g), g.deadline, g.status].map(q).join(','));
    out = rows.join('\n') + '\n';
  } else {
    const lines = ['# 2027 Goals', ''];
    for (const g of goals) {
      lines.push(`## ${g.title} (${g.id})`, '',
        `- Area: ${g.area}`, `- Status: ${g.status}`, `- Deadline: ${g.deadline}`,
        `- Progress: ${current(g)}/${g.target} ${g.unit} (${pct(g)}%)`, '');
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
        for (const l of g.logs) lines.push(`- ${l.date}: +${l.value}${l.note ? ' â€” ' + l.note : ''}`);
        lines.push('');
      }
    }
    out = lines.join('\n');
  }
  if (v.out) {
    fs.mkdirSync(path.dirname(path.resolve(v.out)), { recursive: true });
    fs.writeFileSync(v.out, out);
    console.error(`Wrote ${v.out}`);
  } else process.stdout.write(out);
} else {
  fail(`unknown command "${cmd}"\n${USAGE}`);
}

