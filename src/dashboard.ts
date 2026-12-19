import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import type { Goal, StoreData } from './types.ts';
import { hasLogInPeriod, loadStore, nextJournalId, periodLabel, saveStore, sortJournalNewest } from './journal.ts';
import { allUniqueTags, hasTag, matchGoal, normalizeTag } from './org.ts';

const FILE = process.env.GOALS_FILE ?? path.join('data', 'goals.json');
const PORT = Number(process.env.PORT ?? 3027);
const MAX_BODY = 16 * 1024;
const PAGE = path.join(import.meta.dirname, '..', 'public', 'index.html');

let cachedStore: StoreData | null = null;
const loadData = (): StoreData => {
  cachedStore = loadStore(FILE);
  return cachedStore;
};
const load = (): Goal[] => loadData().goals;
const save = (g: Goal[]) => {
  saveStore(FILE, { goals: g, journal: cachedStore ? cachedStore.journal : [] });
};
const validDate = (s: unknown): s is string =>
  typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s;

const ENV_TODAY = process.env.TODAY;
if (ENV_TODAY && !validDate(ENV_TODAY)) {
  console.error('Error: TODAY must be a valid date in YYYY-MM-DD format');
  process.exit(1);
}
const getToday = () => ENV_TODAY || new Date().toISOString().slice(0, 10);

function isoWeek(s: string): string {
  const d = new Date(Date.parse(s + 'T00:00:00Z'));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const y = d.getUTCFullYear();
  const w = Math.ceil(((d.getTime() - Date.UTC(y, 0, 1)) / 86400000 + 1) / 7);
  return `${y}-W${String(w).padStart(2, '0')}`;
}
const quarterOf = (s: string) => `${s.slice(0, 4)}-Q${Math.floor((Number(s.slice(5, 7)) - 1) / 3) + 1}`;
const kindOf = (g: Goal) => g.kind ?? 'numeric';

function decorateGoal(g: Goal, today: string) {
  const current = g.logs.reduce((s, l) => s + l.value, 0);
  return {
    ...g,
    kind: kindOf(g),
    items: g.items ?? [],
    milestones: g.milestones ?? [],
    tasks: g.tasks ?? [],
    tags: g.tags ?? [],
    notes: g.notes ?? '',
    archived: Boolean(g.archived),
    repeat: g.repeat ?? null,
    repeatDue: Boolean(g.repeat && g.status === 'active' && !g.archived && !hasLogInPeriod(g, g.repeat, today)),
    current,
    percent: g.target > 0 ? Math.round((current / g.target) * 100) : 0,
    overdue: !g.archived && g.status === 'active' && g.deadline < today && current < g.target,
  };
}

function send(res: http.ServerResponse, code: number, body: unknown, type = 'application/json') {
  res.writeHead(code, { 'Content-Type': type + '; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}

function readJsonBody(req: http.IncomingMessage, res: http.ServerResponse, handler: (b: any) => void) {
  let size = 0;
  const chunks: Buffer[] = [];
  let aborted = false;
  req.on('data', (c: Buffer) => {
    if (aborted) return;
    size += c.length;
    if (size > MAX_BODY) {
      aborted = true;
      res.writeHead(413, {
        'Content-Type': 'application/json; charset=utf-8',
        'X-Content-Type-Options': 'nosniff',
        'Connection': 'close',
      });
      res.end(JSON.stringify({ error: 'body too large' }));
      res.on('finish', () => req.destroy());
      return;
    }
    chunks.push(c);
  });
  req.on('end', () => {
    if (aborted) return;
    let b: any;
    try { b = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return send(res, 400, { error: 'invalid JSON' }); }
    if (!b || typeof b !== 'object' || Array.isArray(b)) return send(res, 400, { error: 'body must be an object' });
    try { handler(b); } catch { send(res, 500, { error: 'internal error' }); }
  });
}

const server = http.createServer((req, res) => {
  try {
    const parsedUrl = new URL(req.url ?? '/', 'http://localhost');
    const url = parsedUrl.pathname;
    if (req.method === 'GET' && url === '/') return send(res, 200, fs.readFileSync(PAGE, 'utf8'), 'text/html');
    if (req.method === 'GET' && url === '/api/goals') {
      const today = getToday();
      const week = isoWeek(today);
      const quarter = quarterOf(today);
      const tagParam = parsedUrl.searchParams.get('tag');
      const qParam = (parsedUrl.searchParams.get('q') ?? '').trim();
      const includeArchived = parsedUrl.searchParams.get('all') === '1';
      const heat: Record<string, number> = {};
      const thisWeek: { goalId: string; goalTitle: string; taskId: string; title: string; week: string; overdue: boolean }[] = [];
      const currentMilestones: { goalId: string; goalTitle: string; milestoneId: string; title: string; quarter: string }[] = [];
      const store = loadData();
      const rawGoals = store.goals;
      const allTags = allUniqueTags(rawGoals);
      const recurring = rawGoals
        .filter((g) => g.repeat && g.status === 'active' && !g.archived)
        .map((g) => ({
          id: g.id,
          title: g.title,
          repeat: g.repeat!,
          period: periodLabel(g.repeat!, today),
          done: hasLogInPeriod(g, g.repeat!, today),
        }));
      const journal = sortJournalNewest(store.journal);
      const tagFilter = tagParam ? normalizeTag(tagParam) : '';
      const filtered = rawGoals.filter((g) => {
        if (!includeArchived && g.archived) return false;
        if (tagFilter && !hasTag(g, tagFilter)) return false;
        if (qParam && !matchGoal(g, qParam).length) return false;
        return true;
      });
      const goals = filtered.map((g) => {
        for (const l of g.logs) heat[l.date] = (heat[l.date] ?? 0) + 1;
        if (g.status === 'active' && !g.archived) {
          for (const t of g.tasks ?? []) {
            if (!t.done && t.week <= week) {
              thisWeek.push({ goalId: g.id, goalTitle: g.title, taskId: t.id, title: t.title, week: t.week, overdue: t.week < week });
            }
          }
          for (const m of g.milestones ?? []) {
            if (!m.done && m.quarter === quarter) {
              currentMilestones.push({ goalId: g.id, goalTitle: g.title, milestoneId: m.id, title: m.title, quarter: m.quarter });
            }
          }
        }
        return decorateGoal(g, today);
      });
      thisWeek.sort((a, b) => a.week.localeCompare(b.week));
      return send(res, 200, { today, week, quarter, allTags, recurring, journal, goals, heatmap: heat, thisWeek, currentMilestones });
    }
    if (req.method === 'POST' && url === '/api/log') {
      readJsonBody(req, res, (b) => {
        if (typeof b.goalId !== 'string' || !b.goalId) return send(res, 400, { error: 'goalId required' });
        if (typeof b.value !== 'number' || !isFinite(b.value)) return send(res, 400, { error: 'value must be a number' });
        if (b.note !== undefined && (typeof b.note !== 'string' || b.note.length > 500)) return send(res, 400, { error: 'note must be a string up to 500 chars' });
        if (b.date !== undefined && !validDate(b.date)) return send(res, 400, { error: 'date must be YYYY-MM-DD' });
        const goals = load();
        const g = goals.find((x) => x.id === b.goalId);
        if (!g) return send(res, 404, { error: 'unknown goal' });
        if (kindOf(g) === 'checklist') return send(res, 400, { error: 'goal is a checklist; use check instead of log' });
        const log = { date: b.date ?? getToday(), value: b.value, note: b.note ?? '' };
        g.logs.push(log);
        save(goals);
        send(res, 200, { ok: true, goalId: g.id, log });
      });
      return;
    }
    if (req.method === 'POST' && url === '/api/check') {
      readJsonBody(req, res, (b) => {
        if (typeof b.goalId !== 'string' || !b.goalId) return send(res, 400, { error: 'goalId required' });
        if (typeof b.itemId !== 'string' || !b.itemId) return send(res, 400, { error: 'itemId required' });
        if (typeof b.done !== 'boolean') return send(res, 400, { error: 'done must be a boolean' });
        if (b.date !== undefined && !validDate(b.date)) return send(res, 400, { error: 'date must be YYYY-MM-DD' });
        const today = getToday();
        const goals = load();
        const g = goals.find((x) => x.id === b.goalId);
        if (!g) return send(res, 404, { error: 'unknown goal' });
        if (kindOf(g) !== 'checklist') return send(res, 400, { error: 'goal is not a checklist goal' });
        if (g.status !== 'active') return send(res, 400, { error: `goal is ${g.status}; cannot check items` });
        g.items = g.items ?? [];
        const item = g.items.find((x) => x.id === b.itemId);
        if (!item) return send(res, 404, { error: 'unknown item' });
        const date = b.date ?? today;
        if (item.done !== b.done) {
          if (b.done) {
            item.done = true;
            item.doneDate = date;
            g.logs.push({ date, value: 1, note: `checked: ${item.title}` });
          } else {
            item.done = false;
            delete item.doneDate;
            g.logs.push({ date, value: -1, note: `unchecked: ${item.title}` });
          }
          save(goals);
        }
        send(res, 200, { ok: true, goal: decorateGoal(g, today) });
      });
      return;
    }
    if (req.method === 'POST' && url === '/api/task-done') {
      readJsonBody(req, res, (b) => {
        if (typeof b.goalId !== 'string' || !b.goalId) return send(res, 400, { error: 'goalId required' });
        if (typeof b.taskId !== 'string' || !b.taskId) return send(res, 400, { error: 'taskId required' });
        const today = getToday();
        const goals = load();
        const g = goals.find((x) => x.id === b.goalId);
        if (!g) return send(res, 404, { error: 'unknown goal' });
        if (g.status !== 'active') return send(res, 400, { error: `goal is ${g.status}; cannot update tasks` });
        g.tasks = g.tasks ?? [];
        const task = g.tasks.find((x) => x.id === b.taskId);
        if (!task) return send(res, 404, { error: 'unknown task' });
        if (!task.done) {
          task.done = true;
          save(goals);
        }
        send(res, 200, { ok: true, goal: decorateGoal(g, today) });
      });
      return;
    }
    if (req.method === 'POST' && url === '/api/journal') {
      readJsonBody(req, res, (b) => {
        if (typeof b.text !== 'string' || !b.text.trim()) return send(res, 400, { error: 'text must be a non-empty string' });
        if (b.date !== undefined && !validDate(b.date)) return send(res, 400, { error: 'date must be YYYY-MM-DD' });
        const store = loadData();
        const entry = {
          id: nextJournalId(store.journal),
          date: b.date ?? getToday(),
          text: b.text.trim(),
        };
        store.journal.push(entry);
        saveStore(FILE, store);
        send(res, 200, { ok: true, entry });
      });
      return;
    }
    send(res, 404, { error: 'not found' });
  } catch (e) {
    send(res, 500, { error: 'internal error' });
  }
});

server.listen(PORT, '127.0.0.1', () => console.log(`Dashboard at http://127.0.0.1:${PORT}/ (goals: ${FILE})`));
