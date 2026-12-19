import * as assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildTimesheetRows,
  csvCell,
  renderTimesheetCsv,
  renderTimesheetMarkdown,
  resolveRange,
  roundMs,
  toHours,
  toHoursMinutes,
} from '../../src/core/timesheet';
import { DayLog, FileStats } from '../../src/core/types';

const MIN = 60_000;

function file(activeMin: number, added = 0, removed = 0): FileStats {
  return { activeMs: activeMin * MIN, editCount: 1, linesAdded: added, linesRemoved: removed, firstTouch: 0, lastTouch: 0 };
}

function at(date: string, h: number, m = 0): number {
  const [y, mo, d] = date.split('-').map(Number);
  return new Date(y, mo - 1, d, h, m).getTime();
}

function day(date: string): DayLog {
  return {
    schemaVersion: 1,
    workspaceId: 'ws',
    date,
    sessions: [
      { id: 's1', start: at(date, 9), end: at(date, 10), activeMs: 50 * MIN, branch: 'main', files: ['src/a.ts'] },
      { id: 's2', start: at(date, 14), end: at(date, 15, 30), activeMs: 37 * MIN, branch: 'feat/x', files: ['src/b.ts', 'README.md'] },
    ],
    files: { 'src/a.ts': file(50, 10, 2), 'src/b.ts': file(30, 5, 1), 'README.md': file(7, 1, 0) },
    events: [
      { type: 'commit', time: at(date, 10), branch: 'main' },
      { type: 'commit', time: at(date, 15), branch: 'feat/x' },
      { type: 'terminal', time: at(date, 15) },
    ],
  };
}

describe('timesheet', () => {
  it('resolves week and month ranges (weeks start Monday)', () => {
    // 2026-12-18 is a Friday
    assert.deepEqual(resolveRange('thisWeek', '2026-12-18'), { from: '2026-12-14', to: '2026-12-18' });
    assert.deepEqual(resolveRange('lastWeek', '2026-12-18'), { from: '2026-12-07', to: '2026-12-13' });
    assert.deepEqual(resolveRange('thisMonth', '2026-12-18'), { from: '2026-12-01', to: '2026-12-18' });
    assert.deepEqual(resolveRange('lastMonth', '2026-12-18'), { from: '2026-11-01', to: '2026-11-30' });
    assert.deepEqual(resolveRange('lastMonth', '2026-01-10'), { from: '2025-12-01', to: '2025-12-31' });
    assert.deepEqual(resolveRange('last30', '2026-12-18'), { from: '2026-11-19', to: '2026-12-18' });
    // Sunday belongs to the week that started the previous Monday
    assert.deepEqual(resolveRange('thisWeek', '2026-12-20'), { from: '2026-12-14', to: '2026-12-20' });
  });

  it('rounds to the nearest increment', () => {
    assert.equal(roundMs(87 * MIN, 15), 90 * MIN);
    assert.equal(roundMs(82 * MIN, 15), 75 * MIN);
    assert.equal(roundMs(87 * MIN, 0), 87 * MIN);
    assert.equal(toHours(90 * MIN), '1.50');
    assert.equal(toHoursMinutes(87 * MIN), '1:27');
  });

  it('builds one row per day with totals, span, commits and top files', () => {
    const rows = buildTimesheetRows([day('2026-12-16'), day('2026-12-15')], {
      project: 'DevLog',
      grouping: 'day',
      roundToMinutes: 0,
    });
    assert.equal(rows.length, 2);
    assert.equal(rows[0].date, '2026-12-15', 'sorted by date');
    assert.equal(rows[0].activeMs, 87 * MIN);
    assert.equal(rows[0].start, at('2026-12-15', 9));
    assert.equal(rows[0].end, at('2026-12-15', 15, 30));
    assert.equal(rows[0].commits, 2);
    assert.equal(rows[0].filesTouched, 3);
    assert.equal(rows[0].linesAdded, 16);
    assert.deepEqual(rows[0].topFiles, ['src/a.ts', 'src/b.ts', 'README.md']);
  });

  it('splits rows by branch using session time and membership', () => {
    const rows = buildTimesheetRows([day('2026-12-15')], { project: 'P', grouping: 'branch', roundToMinutes: 0 });
    assert.deepEqual(
      rows.map((r) => [r.branch, r.activeMs / MIN, r.commits, r.filesTouched]),
      [
        ['feat/x', 37, 1, 2],
        ['main', 50, 1, 1],
      ]
    );
  });

  it('skips days with no activity', () => {
    const empty: DayLog = { schemaVersion: 1, workspaceId: 'ws', date: '2026-12-01', sessions: [], files: {}, events: [] };
    assert.equal(buildTimesheetRows([empty], { project: 'P', grouping: 'day', roundToMinutes: 0 }).length, 0);
  });

  it('escapes CSV cells and blocks spreadsheet formulas', () => {
    assert.equal(csvCell('plain'), 'plain');
    assert.equal(csvCell('a,b'), '"a,b"');
    assert.equal(csvCell('say "hi"'), '"say ""hi"""');
    assert.equal(csvCell('=HYPERLINK("x")'), '"\'=HYPERLINK(""x"")"');
    assert.equal(csvCell('-feature'), "'-feature");
    assert.equal(csvCell(42), '42');
  });

  it('renders CSV with a header row and CRLF line endings', () => {
    const rows = buildTimesheetRows([day('2026-12-15')], { project: 'Dev,Log', grouping: 'branch', roundToMinutes: 15 });
    const csv = renderTimesheetCsv(rows, 'branch');
    const lines = csv.split('\r\n');
    assert.ok(lines[0].startsWith('Date,Project,Branch,Hours,'));
    assert.ok(lines[1].startsWith('2026-12-15,"Dev,Log",feat/x,0.50,0:30,14:00,15:30,1,1,2,'));
    assert.equal(lines.at(-1), '');
  });

  it('renders a Markdown table with a total and escapes pipes', () => {
    const rows = buildTimesheetRows([day('2026-12-15')], { project: 'My|App', grouping: 'day', roundToMinutes: 0 });
    const md = renderTimesheetMarkdown(rows, 'day', { project: 'My|App', from: '2026-12-14', to: '2026-12-18', roundToMinutes: 0 });
    assert.ok(md.startsWith('# Timesheet: My\\|App'));
    assert.ok(md.includes('**Period:** 2026-12-14 to 2026-12-18'));
    assert.ok(md.includes('| 2026-12-15 | 1:27 | 09:00–15:30 | 2 | 3 | +16 −3 |'));
    assert.ok(md.includes('| **Total** | **1:27** |'));
  });

  it('says so when the period is empty', () => {
    const md = renderTimesheetMarkdown([], 'day', { project: 'P', from: '0000-01-01', to: '9999-12-31', roundToMinutes: 0 });
    assert.ok(md.includes('All recorded history'));
    assert.ok(md.includes('No tracked activity'));
  });
});
