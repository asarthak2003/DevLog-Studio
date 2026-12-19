import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, it } from 'node:test';
import { DayLog } from '../../src/core/types';
import { compactDayLog, gunzipJson, gzipJson } from '../../src/storage/compact';
import { createMonthlySummary, mergeDayLogs } from '../../src/storage/merge';
import { migrateDayLog } from '../../src/storage/migrate';

describe('storage end-to-end pipeline (migrate -> merge -> compact -> gzip)', () => {
  it('migrates, merges multi-window logs, compacts noise, and persists .json.gz on disk', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'devlog-store-test-'));
    try {
      const rawWindow1 = {
        schemaVersion: 1,
        workspaceId: 'ws-test',
        date: '2026-12-01',
        sessions: [{ id: 's1', start: 1000, end: 61_000, activeMs: 60_000, branch: 'main' }],
        files: {
          'src/app.ts': { activeMs: 60_000, editCount: 4, linesAdded: 12, linesRemoved: 2, firstTouch: 1000, lastTouch: 61_000 },
          'src/glance.ts': { activeMs: 1500, editCount: 0, linesAdded: 0, linesRemoved: 0, firstTouch: 2000, lastTouch: 3500 },
        },
        events: [{ type: 'commit', time: 50_000, hash: 'abc1234', subject: 'feat: init', branch: 'main' }],
        notes: [
          { id: 'n1', createdAt: 1000, file: 'src/app.ts', line: 5, anchorText: 'init()', text: 'Check error', kind: 'next', done: false },
        ],
      };

      const rawWindow2 = {
        schemaVersion: 1,
        workspaceId: 'ws-test',
        date: '2026-12-01',
        sessions: [{ id: 's2', start: 70_000, end: 130_000, activeMs: 60_000, branch: 'main' }],
        files: {
          'src/app.ts': { activeMs: 30_000, editCount: 2, linesAdded: 5, linesRemoved: 1, firstTouch: 70_000, lastTouch: 130_000 },
        },
        events: [],
      };

      const migrated = [migrateDayLog(rawWindow1), migrateDayLog(rawWindow2)];
      const merged = mergeDayLogs(migrated);
      const compacted = compactDayLog(merged, 5, 10);

      assert.equal(compacted.files['src/glance.ts'], undefined);
      assert.equal(compacted.files['src/app.ts'].activeMs, 90_000);
      assert.equal(compacted.files['src/app.ts'].editCount, 6);
      assert.equal(compacted.notes?.length, 1);

      const gzPath = path.join(tmpDir, '2026-12-01.merged.json.gz');
      const gzBytes = await gzipJson(compacted);
      await fs.writeFile(gzPath, gzBytes);

      const readBack = await gunzipJson<DayLog>(await fs.readFile(gzPath));
      assert.equal(readBack.files['src/app.ts'].activeMs, 90_000);
      assert.equal(readBack.sessions.length, 2);

      const summary = createMonthlySummary('2026-12', 'ws-test', [readBack]);
      assert.equal(summary.totalActiveMs, 90_000);
      assert.equal(summary.totalEdits, 6);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
