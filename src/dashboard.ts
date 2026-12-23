import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { computeAnalytics } from './analytics.ts';
import { hasLogInPeriod, loadStore, nextJournalId, periodLabel, saveStore, sortJournalNewest } from './journal.ts';
import { allUniqueTags, hasTag, matchGoal, normalizeTag } from './org.ts';
import { AREAS, REPEATS, type Area, type ChecklistItem, type Goal, type Repeat, type StoreData } from './types.ts';

const MAX_BODY = 16 * 1024;
const PAGE = path.join(import.meta.dirname, '..', 'public', 'index.html');

const validDate = (s: unknown): s is string =>
  typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s;

const validWeek = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-W(0[1-9]|[1-4]\d|5[0-3])$/.test(s);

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

export interface DashboardServerOptions {
  goalsFile?: string;
  today?: string;
}

export function createDashboardServer(options: DashboardServerOptions = {}): http.Server {
  const FILE = options.goalsFile ?? process.env.GOALS_FILE ?? path.join('data', 'goals.json');
  const FIXED_TODAY = options.today ?? process.env.TODAY;

  let cachedStore: StoreData | null = null;
  const loadData = (): StoreData => {
    cachedStore = loadStore(FILE);
    return cachedStore;
  };
  const load = (): Goal[] => loadData().goals;
  const save = (g: Goal[]) => {
    saveStore(FILE, { goals: g, journal: cachedStore ? cachedStore.journal : [] });
  };
  const getToday = () => FIXED_TODAY || new Date().toISOString().slice(0, 10);

  return http.createServer((req, res) => {
    try {
      const parsedUrl = new URL(req.url ?? '/', 'http://localhost');
      const url = parsedUrl.pathname;

      if (req.method === 'GET' && url === '/') {
        return send(res, 200, fs.readFileSync(PAGE, 'utf8'), 'text/html');
      }

      if (req.method === 'GET' && url === '/api/analytics') {
        const today = getToday();
        const includeArchived = parsedUrl.searchParams.get('all') === '1';
        const store = loadData();
        return send(res, 200, computeAnalytics(store.goals, today, includeArchived));
      }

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
        const analytics = computeAnalytics(rawGoals, today, includeArchived);
        return send(res, 200, { today, week, quarter, allTags, recurring, journal, goals, heatmap: heat, thisWeek, currentMilestones, analytics });
      }

      if (req.method === 'POST' && url === '/api/goals') {
        readJsonBody(req, res, (b) => {
          if (typeof b.title !== 'string' || !b.title.trim()) return send(res, 400, { error: 'title is required' });
          if (typeof b.area !== 'string' || !AREAS.includes(b.area as Area)) return send(res, 400, { error: `area must be one of: ${AREAS.join(', ')}` });
          if (!validDate(b.deadline)) return send(res, 400, { error: 'deadline must be YYYY-MM-DD' });
          const kind = b.kind === 'checklist' ? 'checklist' : 'numeric';
          if (b.repeat !== undefined && b.repeat !== null && b.repeat !== '' && !REPEATS.includes(b.repeat as Repeat)) {
            return send(res, 400, { error: `repeat must be one of: ${REPEATS.join(', ')}` });
          }

          const today = getToday();
          const goals = load();
          let newGoal: Goal;

          if (kind === 'checklist') {
            const rawItems: string[] = Array.isArray(b.items)
              ? b.items.map((x: unknown) => String(x).trim()).filter(Boolean)
              : typeof b.items === 'string'
                ? b.items.split(';').map((x: string) => x.trim()).filter(Boolean)
                : [];
            const items: ChecklistItem[] = rawItems.map((title, idx) => ({ id: `i${idx + 1}`, title, done: false }));
            newGoal = {
              id: randomUUID().slice(0, 8),
              title: b.title.trim(),
              area: b.area as Area,
              kind: 'checklist',
              target: items.length,
              unit: 'items',
              deadline: b.deadline,
              status: 'active',
              milestones: [],
              tasks: [],
              items,
              logs: [],
            };
          } else {
            const target = Number(b.target);
            if (!Number.isFinite(target) || target <= 0) return send(res, 400, { error: 'target must be a positive number' });
            const unit = typeof b.unit === 'string' && b.unit.trim() ? b.unit.trim() : 'units';
            newGoal = {
              id: randomUUID().slice(0, 8),
              title: b.title.trim(),
              area: b.area as Area,
              kind: 'numeric',
              target,
              unit,
              deadline: b.deadline,
              status: 'active',
              milestones: [],
              tasks: [],
              logs: [],
            };
          }

          if (typeof b.notes === 'string' && b.notes.trim()) {
            newGoal.notes = b.notes.trim().slice(0, 500);
          }
          if (typeof b.repeat === 'string' && REPEATS.includes(b.repeat as Repeat)) {
            newGoal.repeat = b.repeat as Repeat;
          }
          const rawTags: string[] = Array.isArray(b.tags)
            ? b.tags.map((x: unknown) => normalizeTag(String(x))).filter(Boolean)
            : typeof b.tags === 'string'
              ? b.tags.split(',').map((x: string) => normalizeTag(x)).filter(Boolean)
              : [];
          if (rawTags.length > 0) {
            newGoal.tags = [...new Set(rawTags)];
          }

          goals.push(newGoal);
          save(goals);
          send(res, 201, { ok: true, goal: decorateGoal(newGoal, today) });
        });
        return;
      }

      if (req.method === 'POST' && url === '/api/goal-status') {
        readJsonBody(req, res, (b) => {
          if (typeof b.goalId !== 'string' || !b.goalId) return send(res, 400, { error: 'goalId required' });
          const today = getToday();
          const goals = load();
          const g = goals.find((x) => x.id === b.goalId);
          if (!g) return send(res, 404, { error: 'unknown goal' });
          if (b.status !== undefined) {
            if (b.status !== 'active' && b.status !== 'done' && b.status !== 'dropped') {
              return send(res, 400, { error: 'invalid status' });
            }
            g.status = b.status;
          }
          if (typeof b.archived === 'boolean') {
            if (b.archived) g.archived = true;
            else delete g.archived;
          }
          save(goals);
          send(res, 200, { ok: true, goal: decorateGoal(g, today) });
        });
        return;
      }

      if (req.method === 'POST' && url === '/api/goal-delete') {
        readJsonBody(req, res, (b) => {
          if (typeof b.goalId !== 'string' || !b.goalId) return send(res, 400, { error: 'goalId required' });
          const goals = load();
          const idx = goals.findIndex((x) => x.id === b.goalId);
          if (idx < 0) return send(res, 404, { error: 'unknown goal' });
          const [removed] = goals.splice(idx, 1);
          save(goals);
          send(res, 200, { ok: true, deletedId: removed.id });
        });
        return;
      }

      if (req.method === 'POST' && url === '/api/task-add') {
        readJsonBody(req, res, (b) => {
          if (typeof b.goalId !== 'string' || !b.goalId) return send(res, 400, { error: 'goalId required' });
          if (typeof b.title !== 'string' || !b.title.trim()) return send(res, 400, { error: 'title required' });
          const today = getToday();
          const week = b.week ? String(b.week) : isoWeek(today);
          if (!validWeek(week)) return send(res, 400, { error: 'week must be YYYY-Www' });
          const goals = load();
          const g = goals.find((x) => x.id === b.goalId);
          if (!g) return send(res, 404, { error: 'unknown goal' });
          g.tasks = g.tasks ?? [];
          const task = { id: `t${g.tasks.length + 1}`, title: b.title.trim(), week, done: false };
          g.tasks.push(task);
          save(goals);
          send(res, 201, { ok: true, task, goal: decorateGoal(g, today) });
        });
        return;
      }

      if (req.method === 'POST' && url === '/api/milestone-done') {
        readJsonBody(req, res, (b) => {
          if (typeof b.goalId !== 'string' || !b.goalId) return send(res, 400, { error: 'goalId required' });
          if (typeof b.milestoneId !== 'string' || !b.milestoneId) return send(res, 400, { error: 'milestoneId required' });
          const today = getToday();
          const goals = load();
          const g = goals.find((x) => x.id === b.goalId);
          if (!g) return send(res, 404, { error: 'unknown goal' });
          g.milestones = g.milestones ?? [];
          const ms = g.milestones.find((x) => x.id === b.milestoneId);
          if (!ms) return send(res, 404, { error: 'unknown milestone' });
          ms.done = typeof b.done === 'boolean' ? b.done : true;
          save(goals);
          send(res, 200, { ok: true, goal: decorateGoal(g, today) });
        });
        return;
      }

      if (req.method === 'POST' && url === '/api/log') {
        readJsonBody(req, res, (b) => {
          if (typeof b.goalId !== 'string' || !b.goalId) return send(res, 400, { error: 'goalId required' });
          if (typeof b.value !== 'number' || !Number.isFinite(b.value)) return send(res, 400, { error: 'value must be a number' });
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
}

const isDirectEntry = process.argv[1] && path.resolve(process.argv[1]).endsWith('dashboard.ts');
if (isDirectEntry) {
  const ENV_TODAY = process.env.TODAY;
  if (ENV_TODAY && !validDate(ENV_TODAY)) {
    console.error('Error: TODAY must be a valid date in YYYY-MM-DD format');
    process.exit(1);
  }
  const FILE = process.env.GOALS_FILE ?? path.join('data', 'goals.json');
  const PORT = Number(process.env.PORT ?? 3027);
  const server = createDashboardServer({ goalsFile: FILE, today: ENV_TODAY });
  server.listen(PORT, '127.0.0.1', () => console.log(`Dashboard at http://127.0.0.1:${PORT}/ (goals: ${FILE})`));
}
