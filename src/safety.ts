import fs from 'node:fs';
import path from 'node:path';
import { loadStore, saveStore } from './journal.ts';
import { AREAS, REPEATS, STATUSES, type Area, type Goal, type JournalEntry, type Repeat, type Status } from './types.ts';

const validDate = (s: unknown): s is string =>
  typeof s === 'string' &&
  /^\d{4}-\d{2}-\d{2}$/.test(s) &&
  !Number.isNaN(Date.parse(s)) &&
  new Date(s).toISOString().slice(0, 10) === s;
const validQuarter = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-Q[1-4]$/.test(s);
const validWeek = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-W(0[1-9]|[1-4]\d|5[0-3])$/.test(s);
const nonEmpty = (s: unknown): s is string => typeof s === 'string' && s.trim().length > 0;
const finiteNum = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

function fail(msg: string): never {
  console.error(`Error: ${msg}`);
  process.exit(1);
}

function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      fields.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  fields.push(cur);
  return fields;
}

function validateGoalShape(raw: unknown): { goal?: Goal; error?: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'not an object' };
  const g = raw as Record<string, unknown>;
  if (!nonEmpty(g.id)) return { error: 'missing/invalid id' };
  if (!nonEmpty(g.title)) return { error: 'missing/invalid title' };
  if (!AREAS.includes(g.area as Area)) return { error: `invalid area "${String(g.area)}"` };
  if (!finiteNum(g.target) || g.target < 0) return { error: 'invalid target (must be finite >= 0)' };
  if (!nonEmpty(g.unit)) return { error: 'missing/invalid unit' };
  if (!validDate(g.deadline)) return { error: `invalid deadline "${String(g.deadline)}"` };
  if (!STATUSES.includes(g.status as Status)) return { error: `invalid status "${String(g.status)}"` };
  if (g.kind !== undefined && g.kind !== 'numeric' && g.kind !== 'checklist') {
    return { error: `invalid kind "${String(g.kind)}"` };
  }
  if (g.repeat !== undefined && !REPEATS.includes(g.repeat as Repeat)) {
    return { error: `invalid repeat "${String(g.repeat)}"` };
  }
  const goal: Goal = {
    id: g.id.trim(),
    title: g.title.trim(),
    area: g.area as Area,
    target: g.target,
    unit: g.unit.trim(),
    deadline: g.deadline,
    status: g.status as Status,
    milestones: Array.isArray(g.milestones) ? g.milestones : [],
    tasks: Array.isArray(g.tasks) ? g.tasks : [],
    logs: Array.isArray(g.logs) ? g.logs : [],
  };
  if (g.kind === 'checklist' || g.kind === 'numeric') goal.kind = g.kind;
  if (g.kind === 'checklist') goal.items = Array.isArray(g.items) ? g.items : [];
  if (Array.isArray(g.tags)) goal.tags = g.tags.filter((t): t is string => nonEmpty(t));
  if (typeof g.notes === 'string') goal.notes = g.notes;
  if (typeof g.archived === 'boolean') goal.archived = g.archived;
  if (g.repeat !== undefined) goal.repeat = g.repeat as Repeat;
  return { goal };
}

export function runBackup(file: string): void {
  if (!fs.existsSync(file)) fail(`data file not found: ${file}`);
  const backupsDir = process.env.BACKUPS_DIR ?? 'backups';
  fs.mkdirSync(backupsDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const dest = path.join(backupsDir, `goals-${stamp}.json`);
  fs.copyFileSync(file, dest);
  console.log(`Backed up ${file} -> ${dest}`);
}

export function runImport(file: string, src: string | undefined, today: string): void {
  if (!src) fail('import requires a file path (<file.json|file.csv>)');
  const baseDir = fs.realpathSync(process.cwd());
  const resolvedPath = path.resolve(baseDir, src);
  if (!fs.existsSync(resolvedPath)) fail(`import file not found: ${src}`);
  const parentDir = path.dirname(resolvedPath);
  const resolvedParent = fs.existsSync(parentDir) ? fs.realpathSync(parentDir) : fs.realpathSync(path.dirname(parentDir));
  if (resolvedParent !== baseDir && !resolvedParent.startsWith(baseDir + path.sep)) {
    fail(`Access denied: path traversal attempt detected (${src})`);
  }
  const safePath = path.join(resolvedParent, path.basename(src));
  const resolvedSrc = fs.existsSync(safePath) ? fs.realpathSync(safePath) : safePath;
  if (resolvedSrc !== baseDir && !resolvedSrc.startsWith(baseDir + path.sep)) {
    fail(`Access denied: path traversal attempt detected (${src})`);
  }
  if (!fs.existsSync(resolvedSrc)) fail(`import file not found: ${src}`);
  const ext = path.extname(resolvedSrc).toLowerCase();
  if (ext !== '.json' && ext !== '.csv') fail(`unsupported file extension "${ext}" (expected .json or .csv)`);

  const store = loadStore(file);
  const existingIds = new Set(store.goals.map((g) => g.id));
  const existingJournalIds = new Set(store.journal.map((j) => j.id));

  let added = 0;
  let skipped = 0;
  let invalid = 0;
  let journalAdded = 0;
  const errors: string[] = [];

  const text = fs.readFileSync(resolvedSrc, 'utf8');

  if (ext === '.json') {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      fail(`could not parse JSON in ${src}`);
    }
    let rawGoals: unknown[];
    let rawJournal: unknown[] = [];
    if (Array.isArray(parsed)) {
      rawGoals = parsed;
    } else if (parsed && typeof parsed === 'object' && Array.isArray((parsed as { goals?: unknown }).goals)) {
      rawGoals = (parsed as { goals: unknown[] }).goals;
      const pj = (parsed as { journal?: unknown }).journal;
      if (Array.isArray(pj)) rawJournal = pj;
    } else {
      fail(`invalid JSON structure in ${src} (expected Goal[] or { goals: Goal[] })`);
    }

    rawGoals.forEach((item, idx) => {
      const { goal, error } = validateGoalShape(item);
      if (!goal) {
        invalid++;
        errors.push(`goal[${idx}]: ${error}`);
        return;
      }
      if (existingIds.has(goal.id)) {
        skipped++;
        return;
      }
      store.goals.push(goal);
      existingIds.add(goal.id);
      added++;
    });

    rawJournal.forEach((item, idx) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        invalid++;
        errors.push(`journal[${idx}]: not an object`);
        return;
      }
      const j = item as Record<string, unknown>;
      if (!nonEmpty(j.id) || !validDate(j.date) || !nonEmpty(j.text)) {
        invalid++;
        errors.push(`journal[${idx}]: missing/invalid id, date, or text`);
        return;
      }
      if (existingJournalIds.has(j.id)) return;
      store.journal.push({ id: j.id.trim(), date: j.date, text: j.text.trim() } as JournalEntry);
      existingJournalIds.add(j.id);
      journalAdded++;
    });
  } else {
    const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (lines.length === 0) fail(`CSV file is empty: ${src}`);
    const headers = parseCsvLine(lines[0]).map((h) => h.trim().toLowerCase());
    const col = (name: string) => headers.indexOf(name);
    const idIdx = col('id');
    const titleIdx = col('title');
    const areaIdx = col('area');
    const kindIdx = col('kind');
    const currentIdx = col('current');
    const targetIdx = col('target');
    const unitIdx = col('unit');
    const deadlineIdx = col('deadline');
    const statusIdx = col('status');
    if (idIdx < 0 || titleIdx < 0 || areaIdx < 0 || targetIdx < 0 || unitIdx < 0 || deadlineIdx < 0 || statusIdx < 0) {
      fail('CSV header missing required columns (id, title, area, target, unit, deadline, status)');
    }

    for (let i = 1; i < lines.length; i++) {
      const row = parseCsvLine(lines[i]);
      const rawId = (row[idIdx] ?? '').trim();
      const rawTitle = (row[titleIdx] ?? '').trim();
      const rawArea = (row[areaIdx] ?? '').trim();
      const rawKind = kindIdx >= 0 ? (row[kindIdx] ?? '').trim() : 'numeric';
      const rawCurrent = currentIdx >= 0 ? (row[currentIdx] ?? '').trim() : '';
      const rawTarget = (row[targetIdx] ?? '').trim();
      const rawUnit = (row[unitIdx] ?? '').trim();
      const rawDeadline = (row[deadlineIdx] ?? '').trim();
      const rawStatus = (row[statusIdx] ?? '').trim();

      const targetNum = rawTarget === '' ? Number.NaN : Number(rawTarget);
      const { goal, error } = validateGoalShape({
        id: rawId,
        title: rawTitle,
        area: rawArea,
        kind: rawKind || 'numeric',
        target: targetNum,
        unit: rawUnit,
        deadline: rawDeadline,
        status: rawStatus,
        milestones: [],
        tasks: [],
        logs:
          rawCurrent !== '' && Number.isFinite(Number(rawCurrent)) && Number(rawCurrent) !== 0
            ? [{ date: today, value: Number(rawCurrent), note: 'imported' }]
            : [],
      });
      if (!goal) {
        invalid++;
        errors.push(`row ${i + 1}: ${error}`);
        continue;
      }
      if (existingIds.has(goal.id)) {
        skipped++;
        continue;
      }
      store.goals.push(goal);
      existingIds.add(goal.id);
      added++;
    }
  }

  saveStore(file, store);
  const jSuffix = journalAdded > 0 ? `, Journal added: ${journalAdded}` : '';
  console.log(`Added: ${added}, Skipped: ${skipped}, Invalid: ${invalid}${jSuffix}`);
  for (const e of errors) console.log(`  - ${e}`);
}

export function runDoctor(file: string): void {
  if (!fs.existsSync(file)) fail(`data file not found: ${file}`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    console.log(`ERROR: ${file} is not valid JSON`);
    process.exit(1);
  }

  let goals: unknown[];
  let journal: unknown[] = [];
  if (Array.isArray(parsed)) {
    goals = parsed;
  } else if (parsed && typeof parsed === 'object' && Array.isArray((parsed as { goals?: unknown }).goals)) {
    goals = (parsed as { goals: unknown[] }).goals;
    const pj = (parsed as { journal?: unknown }).journal;
    if (pj !== undefined) {
      if (Array.isArray(pj)) journal = pj;
      else console.log('ERROR: journal field is not an array');
    }
  } else {
    console.log(`ERROR: ${file} root must be a Goal[] array or { goals: Goal[], journal?: JournalEntry[] }`);
    process.exit(1);
  }

  const issues: string[] = [];
  const warnings: string[] = [];
  const goalIds = new Set<string>();

  goals.forEach((raw, idx) => {
    const label = `goal[${idx}]`;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      issues.push(`${label}: not an object`);
      return;
    }
    const g = raw as Record<string, unknown>;
    const gid = nonEmpty(g.id) ? g.id : label;
    if (!nonEmpty(g.id)) issues.push(`${label}: missing or empty id`);
    else if (goalIds.has(g.id)) issues.push(`${gid}: duplicate goal id`);
    else goalIds.add(g.id);

    if (!nonEmpty(g.title)) issues.push(`${gid}: missing or empty title`);
    if (!AREAS.includes(g.area as Area)) issues.push(`${gid}: invalid area "${String(g.area)}"`);
    if (!finiteNum(g.target) || g.target < 0) issues.push(`${gid}: invalid target "${String(g.target)}"`);
    if (!nonEmpty(g.unit)) issues.push(`${gid}: missing or empty unit`);
    if (!validDate(g.deadline)) issues.push(`${gid}: invalid deadline "${String(g.deadline)}"`);
    if (!STATUSES.includes(g.status as Status)) issues.push(`${gid}: invalid status "${String(g.status)}"`);
    if (g.kind !== undefined && g.kind !== 'numeric' && g.kind !== 'checklist') {
      issues.push(`${gid}: invalid kind "${String(g.kind)}"`);
    }
    if (g.repeat !== undefined && !REPEATS.includes(g.repeat as Repeat)) {
      issues.push(`${gid}: invalid repeat "${String(g.repeat)}"`);
    }

    const mIds = new Set<string>();
    if (!Array.isArray(g.milestones)) {
      issues.push(`${gid}: milestones is not an array`);
    } else {
      g.milestones.forEach((m, mi) => {
        if (!m || typeof m !== 'object') {
          issues.push(`${gid}.milestones[${mi}]: not an object`);
          return;
        }
        const mo = m as Record<string, unknown>;
        if (!nonEmpty(mo.id)) issues.push(`${gid}.milestones[${mi}]: missing id`);
        else if (mIds.has(mo.id)) issues.push(`${gid}.milestones[${mi}]: duplicate id "${mo.id}"`);
        else mIds.add(mo.id);
        if (!nonEmpty(mo.title)) issues.push(`${gid}.milestones[${mi}]: missing title`);
        if (!validQuarter(mo.quarter)) issues.push(`${gid}.milestones[${mi}]: invalid quarter "${String(mo.quarter)}"`);
        if (typeof mo.done !== 'boolean') issues.push(`${gid}.milestones[${mi}]: done must be boolean`);
      });
    }

    const tIds = new Set<string>();
    if (!Array.isArray(g.tasks)) {
      issues.push(`${gid}: tasks is not an array`);
    } else {
      g.tasks.forEach((t, ti) => {
        if (!t || typeof t !== 'object') {
          issues.push(`${gid}.tasks[${ti}]: not an object`);
          return;
        }
        const to = t as Record<string, unknown>;
        if (!nonEmpty(to.id)) issues.push(`${gid}.tasks[${ti}]: missing id`);
        else if (tIds.has(to.id)) issues.push(`${gid}.tasks[${ti}]: duplicate id "${to.id}"`);
        else tIds.add(to.id);
        if (!nonEmpty(to.title)) issues.push(`${gid}.tasks[${ti}]: missing title`);
        if (!validWeek(to.week)) issues.push(`${gid}.tasks[${ti}]: invalid week "${String(to.week)}"`);
        if (typeof to.done !== 'boolean') issues.push(`${gid}.tasks[${ti}]: done must be boolean`);
      });
    }

    let logSum = 0;
    if (!Array.isArray(g.logs)) {
      issues.push(`${gid}: logs is not an array`);
    } else {
      g.logs.forEach((l, li) => {
        if (!l || typeof l !== 'object') {
          issues.push(`${gid}.logs[${li}]: not an object`);
          return;
        }
        const lo = l as Record<string, unknown>;
        if (!validDate(lo.date)) issues.push(`${gid}.logs[${li}]: invalid date "${String(lo.date)}"`);
        if (!finiteNum(lo.value)) issues.push(`${gid}.logs[${li}]: invalid value "${String(lo.value)}"`);
        else logSum += lo.value;
        if (typeof lo.note !== 'string') issues.push(`${gid}.logs[${li}]: note must be string`);
      });
    }

    if (g.kind === 'checklist') {
      if (!Array.isArray(g.items)) {
        issues.push(`${gid}: checklist goal missing items array`);
      } else {
        const iIds = new Set<string>();
        let doneCount = 0;
        g.items.forEach((it, ii) => {
          if (!it || typeof it !== 'object') {
            issues.push(`${gid}.items[${ii}]: not an object`);
            return;
          }
          const io = it as Record<string, unknown>;
          if (!nonEmpty(io.id)) issues.push(`${gid}.items[${ii}]: missing id`);
          else if (iIds.has(io.id)) issues.push(`${gid}.items[${ii}]: duplicate id "${io.id}"`);
          else iIds.add(io.id);
          if (!nonEmpty(io.title)) issues.push(`${gid}.items[${ii}]: missing title`);
          if (typeof io.done !== 'boolean') issues.push(`${gid}.items[${ii}]: done must be boolean`);
          else if (io.done) doneCount++;
          if (io.doneDate !== undefined && !validDate(io.doneDate)) {
            issues.push(`${gid}.items[${ii}]: invalid doneDate "${String(io.doneDate)}"`);
          }
        });
        if (finiteNum(g.target) && g.target !== g.items.length) {
          warnings.push(`${gid}: checklist target (${g.target}) != items.length (${g.items.length})`);
        }
        if (Array.isArray(g.logs) && logSum !== doneCount) {
          warnings.push(`${gid}: checklist log sum (${logSum}) != done items (${doneCount})`);
        }
      }
    }
  });

  const journalIds = new Set<string>();
  journal.forEach((raw, ji) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      issues.push(`journal[${ji}]: not an object`);
      return;
    }
    const j = raw as Record<string, unknown>;
    if (!nonEmpty(j.id)) issues.push(`journal[${ji}]: missing id`);
    else if (journalIds.has(j.id)) issues.push(`journal[${ji}]: duplicate id "${j.id}"`);
    else journalIds.add(j.id);
    if (!validDate(j.date)) issues.push(`journal[${ji}]: invalid date "${String(j.date)}"`);
    if (!nonEmpty(j.text)) issues.push(`journal[${ji}]: empty text`);
  });

  if (issues.length === 0 && warnings.length === 0) {
    console.log(`OK: no issues found in ${file} (${goals.length} goals, ${journal.length} journal entries)`);
    return;
  }

  for (const i of issues) console.log(`ERROR: ${i}`);
  for (const w of warnings) console.log(`WARN: ${w}`);
  console.log(`Summary: ${issues.length} error(s), ${warnings.length} warning(s)`);
  if (issues.length > 0) process.exit(1);
}
