import * as assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DayLog } from '../../src/core/types';
import { compactDayLog, gunzipJson, gzipJson } from '../../src/storage/compact';

function makeLog(overrides: Partial<DayLog> = {}): DayLog {
  return {
    schemaVersion: 1,
    workspaceId: 'ws-1',
    date: '2026-12-01',
    sessions: [{ id: 's1', start: 1, end: 100, activeMs: 99 }],
    files: {},
    events: [],
    ...overrides,
  };
}

describe('storage compaction & gzip', () => {
  it('prunes transient zero-edit files under minTouchSeconds but keeps needsReview files', () => {
    const log = makeLog({
      files: {
        'src/noise.ts': {
          activeMs: 2000,
          editCount: 0,
          linesAdded: 0,
          linesRemoved: 0,
          firstTouch: 1,
          lastTouch: 2,
        },
        'src/ai-touched.ts': {
          activeMs: 1000,
          editCount: 0,
          linesAdded: 0,
          linesRemoved: 0,
          firstTouch: 1,
          lastTouch: 2,
          needsReview: true,
        },
        'src/real.ts': {
          activeMs: 60_000,
          editCount: 3,
          linesAdded: 10,
          linesRemoved: 2,
          firstTouch: 1,
          lastTouch: 2,
          lastCursor: { line: 42, character: 4 },
        },
      },
    });

    const compacted = compactDayLog(log, 5, 2);
    assert.equal(compacted.files['src/noise.ts'], undefined);
    assert.ok(compacted.files['src/ai-touched.ts']);
    assert.deepEqual(compacted.files['src/real.ts'].lastCursor, { line: 42, character: 4 });
  });

  it('strips lastCursor/lastVisibleRange and caps events when ageDays > 7', () => {
    const manyEvents = Array.from({ length: 250 }, (_, i) => ({ type: 'terminal' as const, time: i }));
    const log = makeLog({
      files: {
        'src/old.ts': {
          activeMs: 30_000,
          editCount: 2,
          linesAdded: 5,
          linesRemoved: 1,
          firstTouch: 1,
          lastTouch: 2,
          lastCursor: { line: 10, character: 0 },
          lastVisibleRange: { startLine: 0, endLine: 30 },
        },
      },
      events: manyEvents,
    });

    const compacted = compactDayLog(log, 5, 10);
    assert.equal(compacted.files['src/old.ts'].lastCursor, undefined);
    assert.equal(compacted.files['src/old.ts'].lastVisibleRange, undefined);
    assert.equal(compacted.events.length, 200);
  });

  it('round-trips DayLog cleanly through gzipJson and gunzipJson with smaller size', async () => {
    const log = makeLog({
      files: {
        'src/index.ts': {
          activeMs: 120_000,
          editCount: 15,
          linesAdded: 80,
          linesRemoved: 20,
          firstTouch: 1000,
          lastTouch: 5000,
        },
      },
    });
    const prettySize = Buffer.byteLength(JSON.stringify(log, null, 2), 'utf-8');
    const gz = await gzipJson(log);
    assert.ok(gz.length < prettySize);

    const decoded = await gunzipJson<DayLog>(gz);
    assert.deepEqual(decoded, log);
  });
});
