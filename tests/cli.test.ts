import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

describe('CLI commands smoke & forecast', () => {
  let tempDir = '';
  let goalsFile = '';
  const tsxCli = path.resolve('node_modules', 'tsx', 'dist', 'cli.mjs');

  function runCli(args: string[]): string {
    return execFileSync(process.execPath, [tsxCli, 'src/cli.ts', ...args], {
      encoding: 'utf8',
      env: { ...process.env, GOALS_FILE: goalsFile, TODAY: '2027-02-15' },
    });
  }

  before(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gt2027-cli-test-'));
    goalsFile = path.join(tempDir, 'goals.json');
    fs.copyFileSync(path.resolve('data', 'goals.example.json'), goalsFile);
  });

  after(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('runs list, today, stats, forecast, and doctor cleanly', () => {
    assert.ok(runCli(['list']).length > 0);
    assert.match(runCli(['today', '--today', '2027-02-15']), /Do now:/);
    assert.ok(runCli(['stats']).length > 0);
    assert.match(runCli(['forecast', '--today', '2027-02-15']), /Momentum Score:/);
    assert.match(runCli(['doctor']), /OK|doctor|goals/i);
  });
});
