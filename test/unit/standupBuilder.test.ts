import * as assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildStandupText, ProjectDayLogs } from '../../src/core/standupBuilder';
import { DayLog } from '../../src/core/types';

function makeDayLog(date: string, overrides: Partial<DayLog> = {}): DayLog {
  return {
    schemaVersion: 1,
    workspaceId: 'ws-1',
    date,
    sessions: [
      { id: 's1', start: 1000, end: 61_000, activeMs: 60_000 },
    ],
    files: {},
    events: [],
    ...overrides,
  };
}

describe('standupBuilder', () => {
  it('filters out low-touch noise files with zero edits', () => {
    const project: ProjectDayLogs = {
      workspaceId: 'ws-1',
      projectName: 'devlog',
      days: [
        makeDayLog('2026-12-04', {
          files: {
            'src/noise.ts': {
              activeMs: 2000, // < 5s
              editCount: 0,
              linesAdded: 0,
              linesRemoved: 0,
              firstTouch: 1000,
              lastTouch: 3000,
            },
            'src/main.ts': {
              activeMs: 120_000,
              editCount: 5,
              linesAdded: 20,
              linesRemoved: 4,
              firstTouch: 1000,
              lastTouch: 121_000,
            },
          },
        }),
      ],
    };

    const output = buildStandupText([project], {
      dateLabel: 'Today',
      minTouchSeconds: 5,
      format: 'markdown',
    });

    assert.ok(output);
    assert.ok(output.includes('src/main.ts'));
    assert.ok(!output.includes('src/noise.ts'));
    assert.ok(output.includes('2m'));
  });

  it('collapses folders with 4 or more files', () => {
    const files: DayLog['files'] = {
      'src/auth/token.ts': { activeMs: 60_000, editCount: 2, linesAdded: 10, linesRemoved: 2, firstTouch: 1, lastTouch: 2 },
      'tests/auth/a.test.ts': { activeMs: 30_000, editCount: 1, linesAdded: 5, linesRemoved: 0, firstTouch: 1, lastTouch: 2 },
      'tests/auth/b.test.ts': { activeMs: 30_000, editCount: 1, linesAdded: 5, linesRemoved: 0, firstTouch: 1, lastTouch: 2 },
      'tests/auth/c.test.ts': { activeMs: 30_000, editCount: 1, linesAdded: 5, linesRemoved: 0, firstTouch: 1, lastTouch: 2 },
      'tests/auth/d.test.ts': { activeMs: 30_000, editCount: 1, linesAdded: 5, linesRemoved: 0, firstTouch: 1, lastTouch: 2 },
    };

    const output = buildStandupText(
      [{ workspaceId: 'ws-1', projectName: 'billing-api', days: [makeDayLog('2026-12-04', { files })] }],
      { dateLabel: 'Mon 4 Dec', minTouchSeconds: 5, format: 'markdown' }
    );

    assert.ok(output);
    assert.ok(output.includes('4 files in tests/auth'));
    assert.ok(output.includes('src/auth/token.ts'));
    assert.ok(!output.includes('tests/auth/a.test.ts'));
  });

  it('renders Slack and Plain Text formats correctly', () => {
    const project: ProjectDayLogs = {
      workspaceId: 'ws-1',
      projectName: 'app',
      days: [
        makeDayLog('2026-12-04', {
          files: {
            'index.ts': { activeMs: 180_000, editCount: 3, linesAdded: 12, linesRemoved: 1, firstTouch: 1, lastTouch: 2 },
          },
        }),
      ],
    };

    const slack = buildStandupText([project], { dateLabel: 'Today', minTouchSeconds: 5, format: 'slack' });
    assert.ok(slack?.includes('*Standup — Today*'));
    assert.ok(slack?.includes('• Worked ~3m'));

    const plain = buildStandupText([project], { dateLabel: 'Today', minTouchSeconds: 5, format: 'plain' });
    assert.ok(plain?.startsWith('Standup — Today'));
    assert.ok(plain?.includes('Project: app'));
  });

  it('uses custom template when valid placeholders are present and falls back when invalid', () => {
    const project: ProjectDayLogs = {
      workspaceId: 'ws-1',
      projectName: 'app',
      days: [
        makeDayLog('2026-12-04', {
          files: {
            'index.ts': { activeMs: 60_000, editCount: 1, linesAdded: 2, linesRemoved: 0, firstTouch: 1, lastTouch: 2 },
          },
        }),
      ],
    };

    const custom = buildStandupText([project], {
      dateLabel: 'Today',
      minTouchSeconds: 5,
      format: 'markdown',
      template: '[{date}] {project}: {activeTime} ({files})',
    });
    assert.equal(custom, '[Today] app: 1m (index.ts)');

    const invalidFallback = buildStandupText([project], {
      dateLabel: 'Today',
      minTouchSeconds: 5,
      format: 'markdown',
      template: 'invalid template without placeholders',
    });
    assert.ok(invalidFallback?.startsWith('### Standup — Today'));
  });

  it('returns null when there is no meaningful activity', () => {
    const empty = buildStandupText(
      [{ workspaceId: 'ws-1', projectName: 'app', days: [makeDayLog('2026-12-04', { sessions: [], files: {} })] }],
      { dateLabel: 'Today', minTouchSeconds: 5, format: 'markdown' }
    );
    assert.equal(empty, null);
  });

  it('lists top 5 edited symbols in standup output', () => {
    const project: ProjectDayLogs = {
      workspaceId: 'ws-1',
      projectName: 'devlog',
      days: [
        makeDayLog('2026-12-08', {
          files: {
            'src/token.ts': {
              activeMs: 120_000,
              editCount: 10,
              linesAdded: 30,
              linesRemoved: 5,
              firstTouch: 1,
              lastTouch: 2,
              symbols: {
                'TokenStore.refresh': { kind: 'method', edits: 6, lastTouch: 2, lastKnownLine: 10 },
                validateToken: { kind: 'function', edits: 4, lastTouch: 2, lastKnownLine: 30 },
              },
            },
          },
        }),
      ],
    };

    const output = buildStandupText([project], {
      dateLabel: 'Today',
      minTouchSeconds: 5,
      format: 'markdown',
    });
    assert.ok(output?.includes('Edited: TokenStore.refresh, validateToken'));
  });

  it('includes uncommitted files in progress when provided', () => {
    const project: ProjectDayLogs = {
      workspaceId: 'ws-1',
      projectName: 'i2e',
      days: [
        makeDayLog('2026-12-08', {
          files: {
            'server.js': { activeMs: 60_000, editCount: 2, linesAdded: 5, linesRemoved: 1, firstTouch: 1, lastTouch: 2 },
          },
        }),
      ],
      uncommittedFiles: ['server.js', 'auth.js'],
    };

    const output = buildStandupText([project], {
      dateLabel: 'Today',
      minTouchSeconds: 5,
      format: 'markdown',
    });
    assert.ok(output?.includes('Uncommitted in progress: server.js, auth.js'));
  });
});
