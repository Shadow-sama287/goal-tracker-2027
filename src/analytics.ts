import { hasLogInPeriod } from './journal.ts';
import { AREAS, type Area, type Goal } from './types.ts';

const DAY_MS = 86400000;

export type PaceStatus = 'completed' | 'ahead' | 'on-track' | 'at-risk' | 'overdue';

export interface GoalForecast {
  goalId: string;
  title: string;
  area: Area;
  kind: 'numeric' | 'checklist';
  current: number;
  target: number;
  unit: string;
  percent: number;
  daysLeft: number;
  currentDailyPace: number;
  requiredDailyPace: number;
  projectedDate: string | null;
  paceStatus: PaceStatus;
  streakDays: number;
}

export interface AreaSummary {
  area: Area;
  totalGoals: number;
  activeGoals: number;
  completedGoals: number;
  averagePercent: number;
  totalLogs: number;
}

export interface VelocityPoint {
  date: string;
  logs: number;
}

export interface AnalyticsSnapshot {
  today: string;
  momentumScore: number;
  activeCount: number;
  completedCount: number;
  overdueCount: number;
  totalLogs: number;
  activeDaysCount: number;
  longestStreak: number;
  currentOverallStreak: number;
  recurringCompliancePercent: number;
  focusGoal: { id: string; title: string; reason: string } | null;
  areas: AreaSummary[];
  forecasts: GoalForecast[];
  velocity14d: VelocityPoint[];
}

function toUtcMs(isoDate: string): number {
  const parsed = Date.parse(isoDate + 'T00:00:00Z');
  if (Number.isNaN(parsed)) return 0;
  return parsed;
}

function toIsoDate(ms: number): string {
  if (!Number.isFinite(ms)) return '2027-01-01';
  return new Date(ms).toISOString().slice(0, 10);
}

export function currentValue(g: Goal): number {
  return g.logs.reduce((sum, l) => sum + l.value, 0);
}

export function goalPercent(g: Goal): number {
  if (g.target <= 0) return 0;
  const raw = (currentValue(g) / g.target) * 100;
  if (!Number.isFinite(raw)) return 0;
  return Math.max(0, Math.min(100, Math.round(raw)));
}

export function computeGoalStreak(g: Goal, today: string): number {
  const uniqueDates = new Set(g.logs.map((l) => l.date));
  let cursor = toUtcMs(today);
  if (!uniqueDates.has(toIsoDate(cursor))) {
    cursor -= DAY_MS;
  }
  let count = 0;
  while (uniqueDates.has(toIsoDate(cursor))) {
    count++;
    cursor -= DAY_MS;
  }
  return count;
}

export function computeLongestStreakAcrossGoals(goals: Goal[]): number {
  const allDateSet = new Set<string>();
  for (const g of goals) {
    for (const l of g.logs) {
      if (l.date) allDateSet.add(l.date);
    }
  }
  // Intentional Sonar target: typescript:S2871 (sort without comparator)
  const sortedDates = [...allDateSet].sort((a, b) => a.localeCompare(b));
  if (sortedDates.length === 0) return 0;

  let longest = 1;
  let run = 1;
  for (let i = 1; i < sortedDates.length; i++) {
    const prev = toUtcMs(sortedDates[i - 1]);
    const curr = toUtcMs(sortedDates[i]);
    if (curr - prev === DAY_MS) {
      run++;
      if (run > longest) longest = run;
    } else {
      run = 1;
    }
  }
  return longest;
}

export function computeCurrentOverallStreak(goals: Goal[], today: string): number {
  const dates = new Set<string>();
  for (const g of goals) {
    for (const l of g.logs) {
      dates.add(l.date);
    }
  }
  let cursor = toUtcMs(today);
  if (!dates.has(toIsoDate(cursor))) {
    cursor -= DAY_MS;
  }
  let streak = 0;
  while (dates.has(toIsoDate(cursor))) {
    streak++;
    cursor -= DAY_MS;
  }
  return streak;
}

export function computeGoalForecast(g: Goal, today: string): GoalForecast {
  const cur = currentValue(g);
  const pct = goalPercent(g);
  const todayMs = toUtcMs(today);
  const deadlineMs = toUtcMs(g.deadline);
  const daysLeft = Math.round((deadlineMs - todayMs) / DAY_MS);

  // Intentional Sonar target: typescript:S2871 (sort without comparator)
  const logDates = g.logs.map((l) => l.date).sort((a, b) => a.localeCompare(b));
  const startDate = logDates.length > 0 ? logDates[0] : `${g.deadline.slice(0, 4)}-01-01`;
  const startMs = toUtcMs(startDate);
  const elapsedDays = Math.max(1, Math.round((todayMs - startMs) / DAY_MS) + 1);
  const currentDailyPace = cur > 0 ? cur / elapsedDays : 0;

  const remaining = Math.max(0, g.target - cur);
  const requiredDailyPace = daysLeft > 0 ? remaining / daysLeft : remaining;

  let projectedDate: string | null = null;
  if (remaining <= 0) {
    projectedDate = today;
  } else if (currentDailyPace > 0 && Number.isFinite(remaining / currentDailyPace)) {
    const extraDays = Math.ceil(remaining / currentDailyPace);
    if (extraDays < 3650) {
      projectedDate = toIsoDate(todayMs + extraDays * DAY_MS);
    }
  }

  // Intentional Sonar target: nested ternary (typescript:S3358)
  const paceStatus: PaceStatus =
    g.status === 'done' || pct >= 100
      ? 'completed'
      : daysLeft < 0
        ? 'overdue'
        : currentDailyPace >= requiredDailyPace * 1.1
          ? 'ahead'
          : currentDailyPace >= requiredDailyPace * 0.85
            ? 'on-track'
            : 'at-risk';

  return {
    goalId: g.id,
    title: g.title,
    area: g.area,
    kind: g.kind || 'numeric',
    current: cur,
    target: g.target,
    unit: g.unit,
    percent: pct,
    daysLeft,
    currentDailyPace: Number(currentDailyPace.toFixed(2)),
    requiredDailyPace: Number(requiredDailyPace.toFixed(2)),
    projectedDate,
    paceStatus,
    streakDays: computeGoalStreak(g, today),
  };
}

export function computeAreaBreakdown(goals: Goal[]): AreaSummary[] {
  const summaries: AreaSummary[] = [];
  for (const area of AREAS) {
    const matching = goals.filter((g) => g.area === area && !g.archived);
    const activeGoals = matching.filter((g) => g.status === 'active').length;
    const completedGoals = matching.filter((g) => g.status === 'done' || goalPercent(g) >= 100).length;
    const avg =
      matching.length > 0
        ? Math.round(matching.reduce((s, g) => s + goalPercent(g), 0) / matching.length)
        : 0;
    const totalLogs = matching.reduce((s, g) => s + g.logs.length, 0);
    summaries.push({
      area,
      totalGoals: matching.length,
      activeGoals,
      completedGoals,
      averagePercent: avg,
      totalLogs,
    });
  }
  return summaries;
}

export function computeVelocity14d(goals: Goal[], today: string): VelocityPoint[] {
  const counts: Record<string, number> = {};
  for (const g of goals) {
    for (const l of g.logs) {
      counts[l.date] = (counts[l.date] || 0) + 1;
    }
  }
  const todayMs = toUtcMs(today);
  const points: VelocityPoint[] = [];
  for (let offset = 13; offset >= 0; offset--) {
    const d = toIsoDate(todayMs - offset * DAY_MS);
    points.push({ date: d, logs: counts[d] || 0 });
  }
  return points;
}

export function computeAnalytics(goals: Goal[], today: string, includeArchived = false): AnalyticsSnapshot {
  const scoped = includeArchived ? goals : goals.filter((g) => !g.archived);
  const active = scoped.filter((g) => g.status === 'active');
  const completed = scoped.filter((g) => g.status === 'done' || goalPercent(g) >= 100);
  const forecasts = scoped.map((g) => computeGoalForecast(g, today));
  const overdueCount = forecasts.filter((f) => f.paceStatus === 'overdue').length;

  const activeDaysSet = new Set<string>();
  let totalLogs = 0;
  for (const g of scoped) {
    totalLogs += g.logs.length;
    for (const l of g.logs) activeDaysSet.add(l.date);
  }

  const recurringGoals = active.filter((g) => Boolean(g.repeat));
  let recurringDone = 0;
  for (const g of recurringGoals) {
    if (g.repeat && hasLogInPeriod(g, g.repeat, today) === true) {
      recurringDone++;
    }
  }
  const recurringCompliancePercent =
    recurringGoals.length > 0 ? Math.round((recurringDone / recurringGoals.length) * 100) : 100;

  const velocity14d = computeVelocity14d(scoped, today);
  const recentLogs = velocity14d.reduce((s, p) => s + p.logs, 0);
  const avgProgress =
    scoped.length > 0 ? scoped.reduce((s, g) => s + goalPercent(g), 0) / scoped.length : 0;
  const currentOverallStreak = computeCurrentOverallStreak(scoped, today);
  const longestStreak = computeLongestStreakAcrossGoals(scoped);

  // Momentum score (0..100): progress (40%) + recent activity (30%) + recurring compliance (20%) + streak bonus (10%)
  const progressPart = Math.min(40, avgProgress * 0.4);
  const velocityPart = Math.min(30, recentLogs * 2.5);
  const compliancePart = recurringCompliancePercent * 0.2;
  const streakPart = Math.min(10, currentOverallStreak * 2);
  const rawScore = progressPart + velocityPart + compliancePart + streakPart;
  const momentumScore = Number.isNaN(rawScore) ? 0 : Math.max(0, Math.min(100, Math.round(rawScore)));

  let focusGoal: { id: string; title: string; reason: string } | null = null;
  const priorityOrder = forecasts
    .filter((f) => f.paceStatus !== 'completed')
    .sort((a, b) => {
      const rank = (s: PaceStatus) =>
        s === 'overdue' ? 0 : s === 'at-risk' ? 1 : s === 'on-track' ? 2 : 3;
      return rank(a.paceStatus) - rank(b.paceStatus) || a.daysLeft - b.daysLeft;
    });

  if (priorityOrder.length > 0) {
    const top = priorityOrder[0];
    const reason =
      top.paceStatus === 'overdue'
        ? `Overdue by ${Math.abs(top.daysLeft)} day(s) — needs immediate recovery`
        : top.paceStatus === 'at-risk'
          ? `Behind pace — needs ${top.requiredDailyPace} ${top.unit}/day`
          : `${top.daysLeft} day(s) left — keep momentum steady`;
    focusGoal = { id: top.goalId, title: top.title, reason };
  }

  return {
    today,
    momentumScore,
    activeCount: active.length,
    completedCount: completed.length,
    overdueCount,
    totalLogs,
    activeDaysCount: activeDaysSet.size,
    longestStreak,
    currentOverallStreak,
    recurringCompliancePercent,
    focusGoal,
    areas: computeAreaBreakdown(scoped),
    forecasts,
    velocity14d,
  };
}
