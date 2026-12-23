import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { hasLogInPeriod, periodLabel } from './journal.ts';
import type { Goal, JournalEntry } from './types.ts';

const DAY = 86400000;
const ms = (s: string) => Date.parse(s + 'T00:00:00Z');
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
const cur = (g: Goal) => g.logs.reduce((s, l) => s + l.value, 0);
const pct = (g: Goal) => (g.target > 0 ? Math.round((cur(g) / g.target) * 100) : 0);
const bar = (p: number) => '[' + '#'.repeat(Math.round(Math.min(100, Math.max(0, p)) / 5)).padEnd(20, '.') + '] ' + p + '%';
function isoWeek(s: string) {
  const d = new Date(ms(s));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const y = d.getUTCFullYear();
  const w = Math.ceil(((d.getTime() - Date.UTC(y, 0, 1)) / DAY + 1) / 7);
  return `${y}-W${String(w).padStart(2, '0')}`;
}
const quarter = (s: string) => `${s.slice(0, 4)}-Q${Math.floor((Number(s.slice(5, 7)) - 1) / 3) + 1}`;
function streak(g: Goal, today: string) {
  const days = new Set(g.logs.map((l) => l.date));
  let t = ms(today);
  if (!days.has(iso(t))) t -= DAY;
  let n = 0;
  while (days.has(iso(t))) { n++; t -= DAY; }
  return n;
}
const daysLeft = (g: Goal, today: string) => Math.round((ms(g.deadline) - ms(today)) / DAY);
function behind(g: Goal, today: string) {
  // behind pace: actual pct < expected pct on a straight line from first log (or Jan 1 of deadline year) to deadline
  const start = g.logs.length ? g.logs.map((l) => l.date).sort((a, b) => a.localeCompare(b))[0] : g.deadline.slice(0, 4) + '-01-01';
  const total = ms(g.deadline) - ms(start);
  if (total <= 0) return pct(g) < 100;
  const exp = Math.min(1, Math.max(0, (ms(today) - ms(start)) / total)) * 100;
  return pct(g) < exp - 0.5;
}
function reqPace(g: Goal, today: string) {
  const left = Math.max(cur(g) >= g.target ? 0 : g.target - cur(g), 0);
  const d = daysLeft(g, today);
  return d > 0 ? left / d : left;
}

const WEEKLY_PROMPTS = [
  'What moved the needle most this week?',
  'What slipped or stalled, and why?',
  'Which single overdue or blocked item will you unblock next week?',
  'What is your #1 focus for next week?',
  'Anything to drop, pause, or rescale?',
];

const MONTHLY_PROMPTS = [
  'Which goals gained real momentum this month?',
  'Which goals are falling behind pace, and is the target still realistic?',
  'What pattern helped or hurt your consistency across the last 30 days?',
  'Which milestones need attention before the quarter ends?',
  'What one adjustment will make next month meaningfully better?',
];

export async function runInsights(
  cmd: string,
  goals: Goal[],
  today: string,
  sub?: string,
  opts?: { write?: boolean; all?: boolean; journal?: JournalEntry[] },
): Promise<boolean> {
  const visible = opts?.all ? goals : goals.filter((g) => !g.archived);
  if (cmd === 'today') {
    const active = visible.filter((g) => g.status === 'active');
    const wk = isoWeek(today), q = quarter(today);
    console.log(`Today: ${today}  (${wk}, ${q})`);
    if (!active.length) { console.log('No active goals.'); return true; }
    const ranked = active.map((g) => {
      const d = daysLeft(g, today);
      const left = Math.max(g.target - cur(g), 0);
      const score = d < 0 ? 1e9 + -d : left / Math.max(d, 1) / (g.target || 1) * 1000;
      return { g, d, score };
    }).sort((a, b) => b.score - a.score);

    const top = ranked[0].g;
    const openTasks = top.tasks.filter((t) => !t.done).sort((a, b) => a.week.localeCompare(b.week));
    const nextTask = openTasks.find((t) => t.week < wk) ?? openTasks.find((t) => t.week === wk) ?? openTasks[0];
    const openMilestones = top.milestones.filter((m) => !m.done).sort((a, b) => a.quarter.localeCompare(b.quarter));
    const nextMilestone = openMilestones.find((m) => m.quarter < q) ?? openMilestones.find((m) => m.quarter === q) ?? openMilestones[0];
    const nextItem = top.kind === 'checklist' ? (top.items ?? []).find((it) => !it.done) : undefined;
    let action = 'log progress';
    if (nextTask) action = `task "${nextTask.title}" (${nextTask.week})`;
    else if (nextMilestone) action = `milestone "${nextMilestone.title}" (${nextMilestone.quarter})`;
    else if (nextItem) action = `check (${nextItem.id}) "${nextItem.title}"`;
    console.log(`Do now: ${top.title} — ${action}`);

    console.log('\nGoals by urgency:');
    ranked.forEach(({ g, d }, i) => {
      const left = Math.max(g.target - cur(g), 0);
      const flag = d < 0 ? `OVERDUE by ${-d}d` : `${d}d left`;
      const rp = reqPace(g, today);
      console.log(`${i + 1}. ${g.title} [${g.id}] ${flag}${behind(g, today) && d >= 0 ? ', BEHIND PACE' : ''}`);
      console.log(`   ${bar(pct(g))} ${cur(g)}/${g.target} ${g.unit}; need ${left} more (${rp.toFixed(2)} ${g.unit}/day); streak ${streak(g, today)}d`);
      if (g.kind === 'checklist') {
        const unchecked = (g.items ?? []).filter((it) => !it.done).slice(0, 3);
        if (unchecked.length) {
          console.log('   Unchecked items:');
          for (const it of unchecked) console.log(`     - (${it.id}) ${it.title}`);
        } else {
          console.log('   Unchecked items: none');
        }
      }
    });

    console.log(`\nOverdue tasks (before ${wk}):`);
    let n = 0;
    for (const g of active) {
      for (const t of g.tasks) {
        if (!t.done && t.week < wk) { console.log(`- ${t.title} (${t.week}, ${g.title})`); n++; }
      }
    }
    if (!n) console.log('- none');

    console.log(`\nOverdue milestones (before ${q}):`);
    n = 0;
    for (const g of active) {
      for (const m of g.milestones) {
        if (!m.done && m.quarter < q) { console.log(`- ${m.title} (${m.quarter}, ${g.title})`); n++; }
      }
    }
    if (!n) console.log('- none');

    console.log(`\nOpen tasks this week (${wk}):`);
    n = 0;
    for (const g of active) for (const t of g.tasks) if (!t.done && t.week === wk) { console.log(`- ${t.title} (${g.title})`); n++; }
    if (!n) console.log('- none');
    console.log(`\nOpen milestones this quarter (${q}):`);
    n = 0;
    for (const g of active) for (const m of g.milestones) if (!m.done && m.quarter === q) { console.log(`- ${m.title} (${g.title})`); n++; }
    if (!n) console.log('- none');

    console.log('\nRecurring goals due:');
    n = 0;
    for (const g of active) {
      if (g.repeat && !hasLogInPeriod(g, g.repeat, today)) {
        console.log(`- ${g.title} [${g.repeat}, ${periodLabel(g.repeat, today)}] (${g.id})`);
        n++;
      }
    }
    if (!n) console.log('- none');
    return true;
  }
  if (cmd === 'review') {
    if (sub !== 'weekly' && sub !== 'monthly') { console.error('Error: review requires "weekly" or "monthly"'); process.exit(1); }
    if (opts?.write && !process.stdin.isTTY) {
      console.error('Error: --write requires an interactive TTY');
      process.exit(1);
    }
    const span = sub === 'weekly' ? 7 : 30;
    const from = iso(ms(today) - (span - 1) * DAY);
    const label = sub === 'weekly' ? 'Weekly' : 'Monthly';
    const wk = isoWeek(today), q = quarter(today);
    console.log(`${label} review: ${from} to ${today}`);
    const active = goals.filter((g) => g.status === 'active');
    if (!active.length) { console.log('No active goals.'); return true; }
    const inWin = (g: Goal) => g.logs.filter((l) => l.date >= from && l.date <= today);
    console.log('\nMoved:');
    let n = 0;
    for (const g of goals) {
      const ls = inWin(g);
      if (!ls.length) continue;
      const sum = ls.reduce((s, l) => s + l.value, 0);
      console.log(`- ${g.title}: +${sum} ${g.unit} in ${ls.length} log(s) (now ${pct(g)}%)`);
      n++;
    }
    if (!n) console.log('- nothing logged');
    console.log('\nSlipped:');
    n = 0;
    for (const g of active) {
      const why: string[] = [];
      if (daysLeft(g, today) < 0) why.push('overdue');
      else if (behind(g, today)) why.push('behind pace');
      if (!inWin(g).length) why.push(`no logs in ${span} days`);
      if (why.length) { console.log(`- ${g.title}: ${why.join(', ')}`); n++; }
    }
    if (!n) console.log('- nothing slipped');

    console.log(`\nSlipped milestones (before ${q}):`);
    n = 0;
    for (const g of active) {
      for (const m of g.milestones) {
        if (!m.done && m.quarter < q) { console.log(`- ${m.title} (${m.quarter}, ${g.title})`); n++; }
      }
    }
    if (!n) console.log('- none');

    console.log(`\nSlipped tasks (before ${wk}):`);
    n = 0;
    for (const g of active) {
      for (const t of g.tasks) {
        if (!t.done && t.week < wk) { console.log(`- ${t.title} (${t.week}, ${g.title})`); n++; }
      }
    }
    if (!n) console.log('- none');

    console.log('\nStreaks:');
    for (const g of active) console.log(`- ${g.title}: ${streak(g, today)}d`);

    if (sub === 'weekly') {
      const entries = (opts?.journal ?? [])
        .filter((e) => e.date >= from && e.date <= today)
        .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
      console.log(`\nJournal entries (${from} to ${today}):`);
      if (!entries.length) console.log('- none');
      for (const e of entries) console.log(`- [${e.id}] ${e.date}: ${e.text}`);
    }

    const prompts = sub === 'weekly' ? WEEKLY_PROMPTS : MONTHLY_PROMPTS;
    console.log('\nPrompts:');
    prompts.forEach((p, i) => console.log(`${i + 1}. ${p}`));

    if (opts?.write) {
      const reviewsFile = process.env.REVIEWS_FILE ?? path.join('data', 'reviews.md');
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
      const answers: string[] = [];
      try {
        console.log('');
        for (const p of prompts) {
          const ans = await rl.question(`${p}\n> `);
          answers.push(ans.trim());
        }
      } finally {
        rl.close();
      }
      const lines = [`## ${label} review — ${today} (${from} to ${today})`, ''];
      prompts.forEach((p, i) => {
        lines.push(`### ${p}`, answers[i] || '_No response_', '');
      });
      fs.mkdirSync(path.dirname(path.resolve(reviewsFile)), { recursive: true });
      const existing = fs.existsSync(reviewsFile) ? fs.readFileSync(reviewsFile, 'utf8') : '';
      const prefix = existing && !existing.endsWith('\n') ? '\n\n' : existing ? '\n' : '';
      fs.appendFileSync(reviewsFile, prefix + lines.join('\n') + '\n');
      console.log(`Saved review to ${reviewsFile}`);
    }
    return true;
  }
  if (cmd === 'stats') {
    if (!visible.length) { console.log('No goals.'); return true; }
    const areas = [...new Set(visible.map((g) => g.area))].sort((a, b) => a.localeCompare(b));
    for (const a of areas) {
      const gs = visible.filter((g) => g.area === a);
      const done = gs.filter((g) => g.status === 'done').length;
      const agg = Math.round(gs.reduce((s, g) => s + Math.min(100, pct(g)), 0) / gs.length);
      console.log(`${a}: ${gs.length} goal(s), ${done} done, aggregate ${agg}%`);
      for (const g of gs) console.log(`  ${g.title.padEnd(34)} ${bar(pct(g))} (${g.status}${g.archived ? ', archived' : ''})`);
    }
    return true;
  }
  return false;
}
