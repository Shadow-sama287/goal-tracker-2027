import assert from 'node:assert/strict';
import fs from 'node:fs';
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createDashboardServer } from '../src/dashboard.ts';

describe('dashboard HTTP API & UI', () => {
  let server: http.Server;
  let baseUrl = '';
  let tempDir = '';
  let goalsFile = '';

  before(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gt2027-ui-test-'));
    goalsFile = path.join(tempDir, 'goals.json');
    fs.copyFileSync(path.resolve('data', 'goals.example.json'), goalsFile);

    server = createDashboardServer({ goalsFile, today: '2027-02-15' });
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('serves the upgraded animated dashboard HTML on GET /', async () => {
    const res = await fetch(`${baseUrl}/`);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /Goals 2027/);
    assert.match(html, /id="momentumArc"/);
    assert.match(html, /id="themeToggle"/);
    assert.match(html, /id="goalModal"/);
    assert.match(html, /id="areaPills"/);
    assert.match(html, /id="velocityBars"/);
    assert.match(html, /id="toastStack"/);
    assert.match(html, /prefers-reduced-motion/);
  });

  it('returns enriched goals + analytics payload on GET /api/goals and GET /api/analytics', async () => {
    const res = await fetch(`${baseUrl}/api/goals?all=1`);
    assert.equal(res.status, 200);
    const data = (await res.json()) as {
      today: string;
      goals: Array<{ id: string; title: string }>;
      analytics: { momentumScore: number; velocity14d: unknown[] };
    };
    assert.equal(data.today, '2027-02-15');
    assert.ok(data.goals.length > 0);
    assert.equal(typeof data.analytics.momentumScore, 'number');
    assert.equal(data.analytics.velocity14d.length, 14);

    const aRes = await fetch(`${baseUrl}/api/analytics`);
    assert.equal(aRes.status, 200);
    const analytics = (await aRes.json()) as { momentumScore: number };
    assert.equal(analytics.momentumScore, data.analytics.momentumScore);
  });

  it('supports full UI CRUD lifecycle: create goal, log, add/complete task, archive, journal, delete', async () => {
    // 1. Create numeric goal
    const createRes = await fetch(`${baseUrl}/api/goals`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Write 50 blog posts',
        area: 'projects',
        kind: 'numeric',
        target: 50,
        unit: 'posts',
        deadline: '2027-12-31',
        tags: 'writing, public',
        notes: 'Publish weekly essays',
        repeat: 'weekly',
      }),
    });
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()) as { ok: boolean; goal: { id: string; tags: string[] } };
    assert.equal(created.ok, true);
    assert.deepEqual(created.goal.tags, ['writing', 'public']);
    const goalId = created.goal.id;

    // 2. Log progress
    const logRes = await fetch(`${baseUrl}/api/log`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ goalId, value: 2, note: 'first two essays' }),
    });
    assert.equal(logRes.status, 200);

    // 3. Add a weekly task & mark it done
    const addTaskRes = await fetch(`${baseUrl}/api/task-add`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ goalId, title: 'Draft outline' }),
    });
    assert.equal(addTaskRes.status, 201);
    const taskPayload = (await addTaskRes.json()) as { task: { id: string } };

    const doneTaskRes = await fetch(`${baseUrl}/api/task-done`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ goalId, taskId: taskPayload.task.id }),
    });
    assert.equal(doneTaskRes.status, 200);

    // 4. Archive & unarchive
    const archRes = await fetch(`${baseUrl}/api/goal-status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ goalId, archived: true }),
    });
    assert.equal(archRes.status, 200);
    const archData = (await archRes.json()) as { goal: { archived: boolean } };
    assert.equal(archData.goal.archived, true);

    // 5. Add journal entry
    const journalRes = await fetch(`${baseUrl}/api/journal`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Great momentum today!' }),
    });
    assert.equal(journalRes.status, 200);

    // 6. Delete created goal
    const delRes = await fetch(`${baseUrl}/api/goal-delete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ goalId }),
    });
    assert.equal(delRes.status, 200);
  });

  it('rejects invalid payloads cleanly with 400/404', async () => {
    const badGoal = await fetch(`${baseUrl}/api/goals`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '', area: 'invalid', deadline: 'nope' }),
    });
    assert.equal(badGoal.status, 400);

    const missingGoal = await fetch(`${baseUrl}/api/goal-delete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ goalId: 'nonexistent' }),
    });
    assert.equal(missingGoal.status, 404);
  });
});
