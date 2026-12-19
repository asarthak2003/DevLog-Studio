import * as assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { hasLegacyAnchorText, hashAnchorLine, reanchorNote, shiftNoteLines, upgradeNoteAnchor } from '../../src/core/noteAnchor';
import { UserNote } from '../../src/core/types';
import { migrateDayLog } from '../../src/storage/migrate';

const ANCHOR = 'function refreshToken() {';

function makeNote(overrides: Partial<UserNote> = {}): UserNote {
  return {
    id: 'n1',
    createdAt: 1000,
    file: 'src/app.ts',
    line: 10,
    anchorText: '',
    anchorHash: hashAnchorLine(ANCHOR),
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

  it('hash is stable, ignores surrounding whitespace, and does not contain the code', () => {
    const h = hashAnchorLine(`   ${ANCHOR}  `);
    assert.equal(h, hashAnchorLine(ANCHOR));
    assert.match(h, /^[0-9a-f]{16}$/);
    assert.ok(!h.includes('refresh'));
  });

  it('keeps note anchored when line content matches', () => {
    const lines = Array.from({ length: 20 }, (_, i) => `line ${i}`);
    lines[10] = `  ${ANCHOR}  `;
    const res = reanchorNote(makeNote({ line: 10 }), (l) => lines[l], lines.length);
    assert.deepEqual(res, { line: 10, stale: false, moved: false });
  });

  it('re-anchors nearby within ±50 lines when lines shifted externally', () => {
    const lines = Array.from({ length: 40 }, (_, i) => `line ${i}`);
    lines[18] = ANCHOR;
    const res = reanchorNote(makeNote({ line: 10 }), (l) => lines[l], lines.length);
    assert.deepEqual(res, { line: 18, stale: false, moved: true });
  });

  it('re-anchors across the entire file if moved beyond 50 lines', () => {
    const lines = Array.from({ length: 120 }, (_, i) => `line ${i}`);
    lines[95] = ANCHOR;
    const res = reanchorNote(makeNote({ line: 10 }), (l) => lines[l], lines.length);
    assert.deepEqual(res, { line: 95, stale: false, moved: true });
  });

  it('marks note stale when the anchored line is no longer found', () => {
    const lines = Array.from({ length: 15 }, (_, i) => `line ${i}`);
    const res = reanchorNote(makeNote({ line: 10 }), (l) => lines[l], lines.length);
    assert.deepEqual(res, { line: 10, stale: true, moved: false });
  });

  it('notes without any anchor just clamp to the document', () => {
    const res = reanchorNote(makeNote({ line: 30, anchorHash: undefined }), () => 'x', 10);
    assert.deepEqual(res, { line: 9, stale: false, moved: true });
  });

  it('still re-anchors legacy notes that stored raw text', () => {
    const lines = Array.from({ length: 30 }, (_, i) => `line ${i}`);
    lines[22] = ANCHOR;
    const legacy = makeNote({ line: 10, anchorText: ANCHOR, anchorHash: undefined });
    const res = reanchorNote(legacy, (l) => lines[l], lines.length);
    assert.deepEqual(res, { line: 22, stale: false, moved: true });
  });

  it('upgradeNoteAnchor replaces legacy text with its hash', () => {
    const legacy = makeNote({ anchorText: ANCHOR, anchorHash: undefined });
    assert.equal(upgradeNoteAnchor(legacy), true);
    assert.equal(legacy.anchorText, '');
    assert.equal(legacy.anchorHash, hashAnchorLine(ANCHOR));
    assert.equal(upgradeNoteAnchor(legacy), false);
  });

  it('hasLegacyAnchorText detects only notes that still hold code text', () => {
    assert.equal(hasLegacyAnchorText({ notes: [{ anchorText: 'init()' }] }), true);
    assert.equal(hasLegacyAnchorText({ notes: [{ anchorText: '  ' }, { anchorHash: 'abc' }] }), false);
    assert.equal(hasLegacyAnchorText({ files: {} }), false);
    assert.equal(hasLegacyAnchorText(null), false);
  });

  it('a cleaned legacy log no longer needs cleaning', async () => {
    const { gzipJson, gunzipJson } = await import('../../src/storage/compact');
    const raw = {
      schemaVersion: 1,
      workspaceId: 'ws',
      date: '2026-11-01',
      sessions: [],
      files: {},
      events: [],
      notes: [{ ...makeNote({ anchorHash: undefined }), anchorText: 'apiKey = load()' }],
    };
    const roundTrip = await gunzipJson(await gzipJson(migrateDayLog(raw)));
    assert.equal(hasLegacyAnchorText(roundTrip), false);
    assert.ok(!JSON.stringify(roundTrip).includes('apiKey'));
  });

  it('migrateDayLog strips legacy anchor text from stored notes', () => {
    const log = migrateDayLog({
      schemaVersion: 1,
      workspaceId: 'ws',
      date: '2026-12-01',
      sessions: [],
      files: {},
      events: [],
      notes: [{ ...makeNote({ anchorHash: undefined }), anchorText: 'const secret = getKey();' }],
    });
    assert.equal(log.notes![0].anchorText, '');
    assert.equal(log.notes![0].anchorHash, hashAnchorLine('const secret = getKey();'));
    assert.ok(!JSON.stringify(log).includes('getKey'));
  });
});
