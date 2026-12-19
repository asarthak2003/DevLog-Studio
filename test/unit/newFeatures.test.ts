import * as assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { listBranches, renderBranchSummaryMarkdown, summarizeBranch } from '../../src/core/branchSummary';
import { buildHistoryIndex, formatAgo } from '../../src/core/historyIndex';
import { buildStandupText } from '../../src/core/standupBuilder';
import { STANDUP_TEMPLATE_PRESETS } from '../../src/core/standupTemplates';
import { DayLog, FileStats, MonthlySummary, WorkspaceInfo } from '../../src/core/types';
import { buildWeeklyReport, renderWeeklyReportMarkdown, weekStartOf } from '../../src/core/weeklyReport';
import { findMovedWorkspaceCandidates, mergedDayFileName } from '../../src/core/workspaceMerge';
import { combineMonthlySummaries, createMonthlySummary } from '../../src/storage/merge';

const MIN = 60_000;
const at = (date: string, h: number, m = 0) => {
  const [y, mo, d] = date.split('-').map(Number);
  return new Date(y, mo - 1, d, h, m).getTime();
};
const file = (date: string, activeMin: number, edits: number, extra: Partial<FileStats> = {}): FileStats => ({
  activeMs: activeMin * MIN,
  editCount: edits,
  linesAdded: edits,
  linesRemoved: 1,
  firstTouch: at(date, 9),
  lastTouch: at(date, 17),
  ...extra,
});

function day(date: string, opts: { branch?: string; second?: string } = {}): DayLog {
  const branch = opts.branch ?? 'main';
  return {
    schemaVersion: 1,
    workspaceId: 'ws',
    date,
    sessions: [
      { id: 'a', start: at(date, 9), end: at(date, 11), activeMs: 60 * MIN, branch, files: ['src/a.ts'] },
      ...(opts.second
        ? [{ id: 'b', start: at(date, 13), end: at(date, 14), activeMs: 20 * MIN, branch: opts.second, files: ['src/b.ts'] }]
        : []),
    ],
    files: {
      'src/a.ts': file(date, 60, 10, {
        manualLines: 6,
        assistedLines: 4,
        symbols: { 'Parser.parse': { edits: 7, lastTouch: at(date, 10), lastKnownLine: 42 } },
      }),
      ...(opts.second ? { 'src/b.ts': file(date, 20, 3) } : {}),
    },
    events: [
      { type: 'commit', time: at(date, 11), hash: `h${date}`, subject: `Work on ${date}`, branch },
      { type: 'task', time: at(date, 12), category: 'test', exitCode: 1 },
    ],
    notes: [
      { id: `n${date}`, text: 'Handle empty input', file: 'src/a.ts', line: 41, kind: 'next', branch, createdAt: at(date, 16), done: false, anchorText: '' },
    ],
  } as DayLog;
}

describe('history index', () => {
  it('finds the last touch of files, symbols, branches and notes across days', () => {
    const idx = buildHistoryIndex([day('2026-12-01'), day('2026-12-10', { second: 'feat/x' })]);
    const a = idx.find((e) => e.kind === 'file' && e.key === 'src/a.ts')!;
    assert.deepEqual(a.dates, ['2026-12-10', '2026-12-01']);
    assert.equal(a.lastTouch, at('2026-12-10', 17));
    assert.equal(a.firstTouch, at('2026-12-01', 9));
    assert.equal(a.activeMs, 120 * MIN);
    const sym = idx.find((e) => e.kind === 'symbol')!;
    assert.equal(sym.label, 'Parser.parse');
    assert.equal(sym.line, 42);
    assert.equal(sym.edits, 14);
    const main = idx.find((e) => e.kind === 'branch' && e.key === 'main')!;
    assert.equal(main.commits, 2);
    assert.ok(idx.some((e) => e.kind === 'branch' && e.key === 'feat/x'));
    assert.equal(idx.filter((e) => e.kind === 'note').length, 2);
    assert.ok(idx[0].lastTouch >= idx[idx.length - 1].lastTouch, 'newest first');
  });

  it('formats relative days', () => {
    const now = at('2026-12-18', 12);
    assert.equal(formatAgo(at('2026-12-18', 1), now), 'today');
    assert.equal(formatAgo(at('2026-12-17', 23), now), 'yesterday');
    assert.equal(formatAgo(at('2026-12-13', 9), now), '5 days ago');
    assert.equal(formatAgo(at('2026-11-13', 9), now), '5 weeks ago');
  });
});

describe('branch summary', () => {
  it('lists branches and summarizes one across days', () => {
    const days = [day('2026-12-01', { branch: 'feat/x' }), day('2026-12-02', { branch: 'main', second: 'feat/x' })];
    assert.deepEqual(
      listBranches(days).map((b) => b.name),
      ['feat/x', 'main']
    );
    const s = summarizeBranch(days, 'feat/x')!;
    assert.deepEqual(s.dates, ['2026-12-01', '2026-12-02']);
    assert.equal(s.activeMs, 80 * MIN);
    assert.deepEqual(
      s.files.map((f) => f.path),
      ['src/a.ts', 'src/b.ts'],
      'day 1 is all feat/x; day 2 only the files of its feat/x session'
    );
    assert.equal(s.commits.length, 1);
    assert.equal(s.openNextSteps.length, 1);
    const md = renderBranchSummaryMarkdown(s, 'DevLog');
    assert.ok(md.includes('## Summary of `feat/x`'));
    assert.ok(md.includes('`h2026-1` Work on 2026-12-01'));
    assert.ok(md.includes('- [ ] Handle empty input (`src/a.ts:42`)'));
    assert.equal(summarizeBranch(days, 'nope'), null);
  });
});

describe('standup templates', () => {
  it('every preset renders without leftover placeholders', () => {
    for (const p of STANDUP_TEMPLATE_PRESETS) {
      const out = buildStandupText([{ workspaceId: 'ws', projectName: 'DevLog', days: [day('2026-12-17')] }], {
        dateLabel: '2026-12-17',
        minTouchSeconds: 0,
        format: 'plain',
        template: p.template,
      })!;
      assert.ok(out.includes('DevLog'), p.id);
      assert.doesNotMatch(out, /\{(date|project|branch|files|functions|commits|activeTime|sessions|linesAdded|linesRemoved|nextSteps|uncommitted)\}/, p.id);
    }
  });

  it('inserts values verbatim, even with $ patterns, and lists open next steps', () => {
    const d = day('2026-12-17');
    d.events[0].subject = 'Price is $& and {date}';
    const out = buildStandupText([{ workspaceId: 'ws', projectName: 'P', days: [d] }], {
      dateLabel: 'X',
      minTouchSeconds: 0,
      format: 'plain',
      template: '{commits} | {nextSteps}',
    });
    assert.equal(out, '"Price is $& and {date}" | Handle empty input');
  });
});

describe('weekly report', () => {
  it('starts weeks on Monday and compares with the previous week', () => {
    assert.equal(weekStartOf('2026-12-18'), '2026-12-14');
    assert.equal(weekStartOf('2026-12-20'), '2026-12-14');
    assert.equal(weekStartOf('2026-12-14'), '2026-12-14');
    const r = buildWeeklyReport([day('2026-12-08'), day('2026-12-15'), day('2026-12-16', { second: 'feat/x' })], '2026-12-14');
    assert.equal(r.perDay.length, 7);
    assert.equal(r.activeDays, 2);
    assert.equal(r.totals.activeMs, 140 * MIN);
    assert.equal(r.previous.activeMs, 60 * MIN);
    assert.equal(r.totals.commits, 2);
    assert.equal(r.totals.testRuns, 2);
    assert.equal(r.totals.testFailures, 2);
    const md = renderWeeklyReportMarkdown(r, 'DevLog');
    assert.ok(md.includes('▲ 133% vs last week'));
    assert.ok(md.includes('Tue 12-15'));
    assert.ok(md.includes('40% of added lines'));
  });

  it('handles an empty week', () => {
    const md = renderWeeklyReportMarkdown(buildWeeklyReport([], '2026-12-14'), 'P');
    assert.ok(md.includes('No tracked activity this week.'));
  });
});

describe('workspace merge', () => {
  const ws = (id: string, folderPath: string, lastSeen = 1): WorkspaceInfo => ({ id, name: folderPath.split(/[\\/]/).pop()!, folderPath, lastSeen });

  it('suggests old locations with the same folder name that no longer exist', () => {
    const all = [ws('new', 'D:/code/DevLog'), ws('old', 'C:/Users/me/Desktop/DevLog', 5), ws('other', 'C:/x/Other'), ws('alive', 'E:/DevLog'), ws('empty', 'F:/DevLog')];
    const found = findMovedWorkspaceCandidates(
      { id: 'new', name: 'DevLog' },
      all,
      (p) => p === 'E:/DevLog',
      (id) => id !== 'empty'
    );
    assert.deepEqual(found.map((w) => w.id), ['old']);
    assert.equal(findMovedWorkspaceCandidates({ id: 'new', name: 'DevLog' }, all, () => false, () => true, new Set(['old', 'alive', 'empty'])).length, 0);
  });

  it('renames clashing day files but keeps the store pattern', () => {
    assert.equal(mergedDayFileName('2026-01-02.abc.json', new Set()), '2026-01-02.abc.json');
    assert.equal(mergedDayFileName('2026-01-02.abc.json.gz', new Set(['2026-01-02.abc.json.gz'])), '2026-01-02.abc-m1.json.gz');
    assert.equal(
      mergedDayFileName('2026-01-02.abc.json', new Set(['2026-01-02.abc.json', '2026-01-02.abc-m1.json'])),
      '2026-01-02.abc-m2.json'
    );
  });

  it('combines monthly summaries without double-counting commits', () => {
    const a = createMonthlySummary('2026-09', 'old', [day('2026-09-01')]);
    const b = createMonthlySummary('2026-09', 'new', [day('2026-09-01'), day('2026-09-02')]);
    const c: MonthlySummary = combineMonthlySummaries(a, b, 'new');
    assert.equal(c.workspaceId, 'new');
    assert.equal(c.totalActiveMs, 180 * MIN);
    assert.equal(c.files['src/a.ts'].editCount, 30);
    assert.deepEqual(c.commits, ['h2026-09-01', 'h2026-09-02']);
    assert.deepEqual(c.days, ['2026-09-01', '2026-09-02']);
  });
});
