import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  computeAnalytics,
  computeGoalForecast,
  computeGoalStreak,
  computeLongestStreakAcrossGoals,
} from '../src/analytics.ts';
import {
  formatAreaNamesSorted,
  formatForecastReport,
  normalizeSlug,
  parseNumericInput,
  parsePositiveInt,
  renderAsciiProgressBar,
} from '../src/formatters.ts';
import type { Goal } from '../src/types.ts';

const SAMPLE_GOALS: Goal[] = [
  {
    id: 'g1',
    title: 'Run 1000 km',
    area: 'health',
    kind: 'numeric',
    target: 1000,
    unit: 'km',
    deadline: '2027-12-31',
    status: 'active',
    repeat: 'weekly',
    milestones: [{ id: 'm1', title: '250 km', quarter: '2027-Q1', done: false }],
    tasks: [{ id: 't1', title: '3 runs', week: '2027-W07', done: false }],
    logs: [
      { date: '2027-02-13', value: 10, note: 'easy' },
      { date: '2027-02-14', value: 12, note: 'tempo' },
      { date: '2027-02-15', value: 15, note: 'long run' },
    ],
  },
  {
    id: 'g2',
    title: 'Ship CLI v1',
    area: 'projects',
    kind: 'numeric',
    target: 10,
    unit: 'PRs',
    deadline: '2027-02-01',
    status: 'active',
    milestones: [],
    tasks: [],
    logs: [{ date: '2027-01-10', value: 3, note: 'init' }],
  },
  {
    id: 'g3',
    title: 'Read 12 books',
    area: 'learning',
    kind: 'numeric',
    target: 12,
    unit: 'books',
    deadline: '2027-12-31',
    status: 'done',
    milestones: [],
    tasks: [],
    logs: [{ date: '2027-02-10', value: 12, note: 'all done' }],
  },
];

describe('analytics engine', () => {
  it('computes streaks accurately', () => {
    assert.equal(computeGoalStreak(SAMPLE_GOALS[0], '2027-02-15'), 3);
    assert.equal(computeLongestStreakAcrossGoals(SAMPLE_GOALS), 3);
  });

  it('classifies pace statuses for overdue, completed, and active goals', () => {
    const overdue = computeGoalForecast(SAMPLE_GOALS[1], '2027-02-15');
    assert.equal(overdue.paceStatus, 'overdue');

    const done = computeGoalForecast(SAMPLE_GOALS[2], '2027-02-15');
    assert.equal(done.paceStatus, 'completed');
    assert.equal(done.percent, 100);

    const running = computeGoalForecast(SAMPLE_GOALS[0], '2027-02-15');
    assert.equal(running.paceStatus, 'ahead');
    assert.ok(running.projectedDate !== null);
  });

  it('produces momentum score, area breakdown, velocity, and focus goal', () => {
    const snap = computeAnalytics(SAMPLE_GOALS, '2027-02-15');
    assert.ok(snap.momentumScore >= 0 && snap.momentumScore <= 100);
    assert.equal(snap.activeCount, 2);
    assert.equal(snap.completedCount, 1);
    assert.equal(snap.overdueCount, 1);
    assert.equal(snap.velocity14d.length, 14);
    assert.equal(snap.focusGoal?.id, 'g2');
    assert.equal(snap.recurringCompliancePercent, 100);

    const report = formatForecastReport(snap);
    assert.match(report, /Momentum Score:/);
    assert.match(report, /Ship CLI v1/);
  });

  it('formats helper utilities cleanly', () => {
    assert.equal(normalizeSlug('  Ship 2027 Goals! '), 'ship-2027-goals');
    assert.equal(parseNumericInput('42.5'), 42.5);
    assert.equal(parseNumericInput('not-a-num', 7), 7);
    assert.equal(parsePositiveInt('15'), 15);
    assert.equal(parsePositiveInt('-2', 3), 3);
    assert.equal(formatAreaNamesSorted(['health', 'career', 'health']), 'career, health');
    assert.match(renderAsciiProgressBar(50, 10), /\[#####\.\.\.\.\.\] 50%/);
  });
});
