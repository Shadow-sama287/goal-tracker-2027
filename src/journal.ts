import fs from 'node:fs';
import path from 'node:path';
import { REPEATS, type Goal, type JournalEntry, type Repeat, type StoreData } from './types.ts';

export function isoWeek(s: string): string {
  const d = new Date(Date.parse(s + 'T00:00:00Z'));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const y = d.getUTCFullYear();
  const w = Math.ceil(((d.getTime() - Date.UTC(y, 0, 1)) / 86400000 + 1) / 7);
  return `${y}-W${String(w).padStart(2, '0')}`;
}

export function loadStore(file: string): StoreData {
  if (!fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
    fs.writeFileSync(file, '[]\n');
    return { goals: [], journal: [] };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    throw new Error(`could not parse ${file}`);
  }
  if (Array.isArray(parsed)) {
    return { goals: parsed as Goal[], journal: [] };
  }
  if (parsed && typeof parsed === 'object' && Array.isArray((parsed as { goals?: unknown }).goals)) {
    const obj = parsed as { goals: Goal[]; journal?: unknown };
    return { goals: obj.goals, journal: Array.isArray(obj.journal) ? (obj.journal as JournalEntry[]) : [] };
  }
  throw new Error(`invalid store format in ${file}`);
}

export function saveStore(file: string, data: StoreData): void {
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const payload = data.journal.length > 0 ? { goals: data.goals, journal: data.journal } : data.goals;
  fs.writeFileSync(file, JSON.stringify(payload, null, 2) + '\n');
}

export function isValidRepeat(value: unknown): value is Repeat {
  return typeof value === 'string' && REPEATS.includes(value as Repeat);
}

export function hasLogInPeriod(goal: Goal, repeat: Repeat, today: string): boolean {
  if (repeat === 'daily') return goal.logs.some((l) => l.date === today);
  if (repeat === 'weekly') {
    const wk = isoWeek(today);
    return goal.logs.some((l) => isoWeek(l.date) === wk);
  }
  const month = today.slice(0, 7);
  return goal.logs.some((l) => l.date.slice(0, 7) === month);
}

export function periodLabel(repeat: Repeat, today: string): string {
  if (repeat === 'daily') return today;
  if (repeat === 'weekly') return isoWeek(today);
  return today.slice(0, 7);
}

export function nextJournalId(entries: JournalEntry[]): string {
  const used = new Set(entries.map((e) => e.id));
  let n = 1;
  while (used.has(`j${n}`)) n++;
  return `j${n}`;
}

export function sortJournalNewest(entries: JournalEntry[]): JournalEntry[] {
  return [...entries].sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id));
}
