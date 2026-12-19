import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import type { Goal } from './types.ts';

const FILE = process.env.GOALS_FILE ?? path.join('data', 'goals.json');
const PORT = Number(process.env.PORT ?? 3027);
const MAX_BODY = 16 * 1024;
const PAGE = path.join(import.meta.dirname, '..', 'public', 'index.html');

const load = (): Goal[] => {
  if (!fs.existsSync(FILE)) return [];
  return JSON.parse(fs.readFileSync(FILE, 'utf8')) as Goal[];
};
const save = (g: Goal[]) => {
  fs.mkdirSync(path.dirname(path.resolve(FILE)), { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(g, null, 2) + '\n');
};
const validDate = (s: unknown): s is string =>
  typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s;

function send(res: http.ServerResponse, code: number, body: unknown, type = 'application/json') {
  res.writeHead(code, { 'Content-Type': type + '; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}

const server = http.createServer((req, res) => {
  try {
    const url = new URL(req.url ?? '/', 'http://localhost').pathname;
    if (req.method === 'GET' && url === '/') return send(res, 200, fs.readFileSync(PAGE, 'utf8'), 'text/html');
    if (req.method === 'GET' && url === '/api/goals') {
      const today = new Date().toISOString().slice(0, 10);
      const heat: Record<string, number> = {};
      const goals = load().map((g) => {
        const current = g.logs.reduce((s, l) => s + l.value, 0);
        for (const l of g.logs) heat[l.date] = (heat[l.date] ?? 0) + 1;
        return {
          ...g,
          current,
          percent: g.target > 0 ? Math.round((current / g.target) * 100) : 0,
          overdue: g.status === 'active' && g.deadline < today && current < g.target,
        };
      });
      return send(res, 200, { today, goals, heatmap: heat });
    }
    if (req.method === 'POST' && url === '/api/log') {
      let size = 0;
      const chunks: Buffer[] = [];
      let aborted = false;
      req.on('data', (c: Buffer) => {
        size += c.length;
        if (size > MAX_BODY) {
          aborted = true;
          send(res, 413, { error: 'body too large' });
          req.destroy();
          return;
        }
        chunks.push(c);
      });
      req.on('end', () => {
        if (aborted) return;
        let b: any;
        try { b = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return send(res, 400, { error: 'invalid JSON' }); }
        if (!b || typeof b !== 'object' || Array.isArray(b)) return send(res, 400, { error: 'body must be an object' });
        if (typeof b.goalId !== 'string' || !b.goalId) return send(res, 400, { error: 'goalId required' });
        if (typeof b.value !== 'number' || !isFinite(b.value)) return send(res, 400, { error: 'value must be a number' });
        if (b.note !== undefined && (typeof b.note !== 'string' || b.note.length > 500)) return send(res, 400, { error: 'note must be a string up to 500 chars' });
        if (b.date !== undefined && !validDate(b.date)) return send(res, 400, { error: 'date must be YYYY-MM-DD' });
        const goals = load();
        const g = goals.find((x) => x.id === b.goalId);
        if (!g) return send(res, 404, { error: 'unknown goal' });
        const log = { date: b.date ?? new Date().toISOString().slice(0, 10), value: b.value, note: b.note ?? '' };
        g.logs.push(log);
        save(goals);
        send(res, 200, { ok: true, goalId: g.id, log });
      });
      return;
    }
    send(res, 404, { error: 'not found' });
  } catch (e) {
    send(res, 500, { error: 'internal error' });
  }
});

server.listen(PORT, '127.0.0.1', () => console.log(`Dashboard at http://127.0.0.1:${PORT}/ (goals: ${FILE})`));
