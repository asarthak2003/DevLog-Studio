import * as assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ActivityModel } from '../../src/core/activityModel';
import { classifyEditOrigin, mergeLineRanges, subtractLineRange } from '../../src/core/editOrigin';

function makeChange(startLine: number, text: string) {
  return {
    text,
    range: {
      start: { line: startLine },
      end: { line: startLine },
    },
  };
}

describe('editOrigin', () => {
  it('classifies single-char typing and multi-cursor small typing as manual', () => {
    const single = classifyEditOrigin({
      isFocusedWindow: true,
      isActiveDocument: true,
      isSaving: false,
      msSinceGitMove: 10_000,
      contentChanges: [makeChange(5, 'a')],
    });
    assert.equal(single.origin, 'manual');

    const multiCursor = classifyEditOrigin({
      isFocusedWindow: true,
      isActiveDocument: true,
      isSaving: false,
      msSinceGitMove: 10_000,
      contentChanges: [
        makeChange(1, 'x'),
        makeChange(2, 'x'),
        makeChange(3, 'x'),
        makeChange(4, 'x'),
        makeChange(5, 'x'),
      ],
    });
    assert.equal(multiCursor.origin, 'manual');
  });

  it('classifies large foreground bursts as assisted and background edits as agent', () => {
    const assisted = classifyEditOrigin({
      isFocusedWindow: true,
      isActiveDocument: true,
      isSaving: false,
      msSinceGitMove: 10_000,
      contentChanges: [makeChange(10, 'line1\nline2\nline3\nline4')],
    });
    assert.equal(assisted.origin, 'assisted');
    assert.deepEqual(assisted.affectedRanges, [{ startLine: 10, endLine: 13 }]);

    const agent = classifyEditOrigin({
      isFocusedWindow: true,
      isActiveDocument: false,
      isSaving: false,
      msSinceGitMove: 10_000,
      contentChanges: [makeChange(20, 'const a = 1;\nconst b = 2;\nconst c = 3;')],
    });
    assert.equal(agent.origin, 'agent');
  });

  it('suppresses undo/redo, format-on-save, and recent git reloads', () => {
    const undo = classifyEditOrigin({
      isFocusedWindow: true,
      isActiveDocument: true,
      changeReason: 1,
      isSaving: false,
      msSinceGitMove: 10_000,
      contentChanges: [makeChange(1, 'a\nb\nc\nd')],
    });
    assert.equal(undo.origin, 'ignored');

    const formatter = classifyEditOrigin({
      isFocusedWindow: true,
      isActiveDocument: true,
      isSaving: true,
      msSinceGitMove: 10_000,
      contentChanges: [makeChange(1, 'a\nb\nc\nd')],
    });
    assert.equal(formatter.origin, 'formatter');

    const gitReload = classifyEditOrigin({
      isFocusedWindow: true,
      isActiveDocument: false,
      isSaving: false,
      msSinceGitMove: 500,
      contentChanges: [makeChange(1, 'a\nb\nc\nd')],
    });
    assert.equal(gitReload.origin, 'gitReload');
  });

  it('merges and subtracts unreviewed line ranges cleanly', () => {
    const merged = mergeLineRanges(
      [{ startLine: 10, endLine: 15 }],
      [{ startLine: 16, endLine: 20 }, { startLine: 30, endLine: 35 }]
    );
    assert.deepEqual(merged, [
      { startLine: 10, endLine: 20 },
      { startLine: 30, endLine: 35 },
    ]);

    const afterScroll = subtractLineRange(merged, 10, 22);
    assert.deepEqual(afterScroll, [{ startLine: 30, endLine: 35 }]);
  });

  it('flags needsReview on agent edits and clears when scrolled in ActivityModel', () => {
    const model = new ActivityModel('ws-1');
    const t0 = Date.now();
    model.recordEdit('src/auth.ts', 10, 0, t0, 'agent', [{ startLine: 5, endLine: 15 }]);

    let stats = model.getFileStats('src/auth.ts');
    assert.equal(stats?.agentLines, 10);
    assert.equal(stats?.needsReview, true);
    assert.equal(model.getFilesNeedingReview().length, 1);

    const cleared = model.markRangesReviewed('src/auth.ts', 0, 20, t0 + 1000);
    assert.equal(cleared, true);
    stats = model.getFileStats('src/auth.ts');
    assert.equal(stats?.needsReview, false);
    assert.equal(model.getFilesNeedingReview().length, 0);
  });
});
