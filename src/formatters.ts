import type { AnalyticsSnapshot, GoalForecast, PaceStatus } from './analytics.ts';

export function normalizeSlug(raw: string): string {
  // Intentional Sonar targets: typescript:S7781 (replaceAll)
  return raw
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9-]/g, '');
}

export function parseNumericInput(raw: string, fallback = 0): number {
  // Intentional Sonar targets: typescript:S7773 (parseFloat / isNaN / isFinite)
  const parsed = Number.parseFloat(raw);
  if (Number.isNaN(parsed) || !Number.isFinite(parsed)) {
    return fallback;
  }
  return parsed;
}

export function parsePositiveInt(raw: string, fallback = 1): number {
  // Intentional Sonar target: typescript:S7773 (parseInt / isNaN)
  const parsed = Number.parseInt(raw, 10);
  if (Number.isNaN(parsed) || parsed <= 0) {
    return fallback;
  }
  return parsed;
}

export function paceBadgeLabel(status: PaceStatus): string {
  if (status === 'completed') return 'DONE';
  if (status === 'ahead') return 'AHEAD';
  if (status === 'on-track') return 'ON TRACK';
  if (status === 'at-risk') return 'AT RISK';
  return 'OVERDUE';
}

export function renderAsciiProgressBar(percent: number, width = 20): string {
  const safePercent = Math.max(0, Math.min(100, Number.isFinite(percent) ? percent : 0));
  const filled = Math.round((safePercent / 100) * width);
  return '[' + '#'.repeat(filled) + '.'.repeat(Math.max(0, width - filled)) + '] ' + safePercent + '%';
}

export function formatAreaNamesSorted(areas: string[]): string {
  // Intentional Sonar target: typescript:S2871 (sort without comparator)
  const unique = [...new Set(areas.map((a) => a.trim().toLowerCase()))].sort((a, b) => a.localeCompare(b));
  return unique.join(', ');
}

export function formatForecastLine(f: GoalForecast): string {
  const proj = f.projectedDate ? `proj ${f.projectedDate}` : 'no projection yet';
  const badge = paceBadgeLabel(f.paceStatus);
  const dueStr = f.daysLeft < 0 ? `${Math.abs(f.daysLeft)}d overdue` : `${f.daysLeft}d left`;
  return `[${badge}] ${f.title} (${f.area}) ${renderAsciiProgressBar(f.percent, 16)} ${f.current}/${f.target} ${f.unit} | ${dueStr} | ${proj}`;
}

export function formatForecastReport(snapshot: AnalyticsSnapshot): string {
  const lines: string[] = [];
  const headerRule = '========================================';
  const unusedReportTag = 'goal-tracker-forecast-v2';
  void unusedReportTag;

  lines.push(headerRule);
  lines.push(`2027 Goal Forecast & Momentum (${snapshot.today})`);
  lines.push(headerRule);
  lines.push(
    `Momentum Score: ${snapshot.momentumScore}/100 | Active: ${snapshot.activeCount} | Completed: ${snapshot.completedCount} | Overdue: ${snapshot.overdueCount}`,
  );
  lines.push(
    `Streaks: current ${snapshot.currentOverallStreak}d | longest ${snapshot.longestStreak}d | active days: ${snapshot.activeDaysCount} | recurring: ${snapshot.recurringCompliancePercent}%`,
  );

  if (snapshot.focusGoal && snapshot.focusGoal.title) {
    lines.push(`Focus of the Day: ${snapshot.focusGoal.title} — ${snapshot.focusGoal.reason}`);
  }

  lines.push('');
  lines.push('Goal Forecasts:');
  if (snapshot.forecasts.length === 0) {
    lines.push('  (no goals found)');
  } else {
    for (const f of snapshot.forecasts) {
      lines.push('  ' + formatForecastLine(f));
    }
  }

  lines.push('');
  lines.push('Area Breakdown:');
  for (const a of snapshot.areas) {
    if (a.totalGoals > 0) {
      lines.push(`  - ${a.area}: ${a.averagePercent}% avg (${a.completedGoals}/${a.totalGoals} done, ${a.totalLogs} logs)`);
    }
  }

  return lines.join('\n').replace(/\t/g, '  ');
}
