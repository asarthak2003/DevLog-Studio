import * as assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { reanchorNote, shiftNoteLines } from '../../src/core/noteAnchor';
import { UserNote } from '../../src/core/types';

function makeNote(overrides: Partial<UserNote> = {}): UserNote {
  return {
    id: 'n1',
    createdAt: 1000,
    file: 'src/app.ts',
    line: 10,
    anchorText: 'function refreshToken() {',
    text: 'Check retry logic',
    kind: 'next',
    done: false,
    ...overrides,
  };
}

describe('noteAnchor', () => {
  it('shifts note lines when edits occur above them', () => {
    const notes = [makeNote({ line: 5 }), makeNote({ id: 'n2', line: 20 })];
    const changed = shiftNoteLines(notes, 'src/app.ts', 10, 4);
    assert.equal(changed, true);
    assert.equal(notes[0].line, 5);
    assert.equal(notes[1].line, 24);
  });

  it('keeps note anchored when line content matches', () => {
    const lines = Array.from({ length: 20 }, (_, i) => `line ${i}`);
    lines[10] = '  function refreshToken() {  ';
    const res = reanchorNote(makeNote({ line: 10 }), (l) => lines[l], lines.length);
    assert.deepEqual(res, { line: 10, stale: false, moved: false });
  });

  it('re-anchors nearby within ±50 lines when lines shifted externally', () => {
    const lines = Array.from({ length: 40 }, (_, i) => `line ${i}`);
    lines[18] = 'function refreshToken() {';
    const res = reanchorNote(makeNote({ line: 10 }), (l) => lines[l], lines.length);
    assert.deepEqual(res, { line: 18, stale: false, moved: true });
  });

  it('re-anchors across the entire file if moved beyond 50 lines', () => {
    const lines = Array.from({ length: 120 }, (_, i) => `line ${i}`);
    lines[95] = 'function refreshToken() {';
    const res = reanchorNote(makeNote({ line: 10 }), (l) => lines[l], lines.length);
    assert.deepEqual(res, { line: 95, stale: false, moved: true });
  });

  it('marks note stale when anchorText is no longer found', () => {
    const lines = Array.from({ length: 15 }, (_, i) => `line ${i}`);
    const res = reanchorNote(makeNote({ line: 10 }), (l) => lines[l], lines.length);
    assert.deepEqual(res, { line: 10, stale: true, moved: false });
  });
});
