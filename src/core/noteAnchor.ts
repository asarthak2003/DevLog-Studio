import { createHash } from 'node:crypto';
import { UserNote } from './types';

export interface ReanchorResult {
  line: number;
  stale: boolean;
  moved: boolean;
}

const NEARBY_SEARCH_RADIUS = 50;

/**
 * One-way fingerprint of an anchored line (trimmed). Lets notes re-align after edits
 * without ever storing source code: only this 16-hex-char digest is written to disk.
 */
export function hashAnchorLine(text: string): string {
  return createHash('sha256').update(text.trim(), 'utf8').digest('hex').slice(0, 16);
}

/**
 * Converts a legacy note that stored raw line text into the hashed form, in place.
 * Returns true if the note was changed.
 */
export function upgradeNoteAnchor(note: Pick<UserNote, 'anchorText' | 'anchorHash'>): boolean {
  const legacy = (note.anchorText || '').trim();
  if (!legacy) return false;
  if (!note.anchorHash) {
    note.anchorHash = hashAnchorLine(legacy);
  }
  note.anchorText = '';
  return true;
}

/** True if a raw stored day log has any note that still holds raw code text in `anchorText`. */
export function hasLegacyAnchorText(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object') return false;
  const notes = (raw as { notes?: unknown }).notes;
  if (!Array.isArray(notes)) return false;
  return notes.some(
    (n) => n && typeof n === 'object' && typeof n.anchorText === 'string' && n.anchorText.trim() !== ''
  );
}

/**
 * Shifts note line numbers in-place for a given file when text edits insert or delete lines above them.
 * Returns true if any note line changed.
 */
export function shiftNoteLines(
  notes: UserNote[],
  file: string,
  changeEndLine: number,
  delta: number
): boolean {
  if (delta === 0) return false;
  let changed = false;
  for (const note of notes) {
    if (note.file === file && note.line > changeEndLine) {
      note.line = Math.max(0, note.line + delta);
      changed = true;
    }
  }
  return changed;
}

/**
 * Pure re-anchoring algorithm:
 * 1. If the note has no anchor (hash or legacy text), clamps line to document bounds and marks not stale.
 * 2. If the document line at note.line matches the anchor, keeps it.
 * 3. Searches ±50 lines outward from note.line, then scans the entire file.
 * 4. If not found, marks stale: true and clamps line to bounds.
 */
export function reanchorNote(
  note: Pick<UserNote, 'line' | 'anchorText' | 'anchorHash'>,
  getLineText: (line: number) => string | undefined,
  lineCount: number
): ReanchorResult {
  if (lineCount <= 0) {
    return { line: 0, stale: true, moved: note.line !== 0 };
  }

  const clampedLine = Math.max(0, Math.min(note.line, lineCount - 1));
  const hash = note.anchorHash || '';
  const legacyText = (note.anchorText || '').trim();

  if (!hash && !legacyText) {
    return { line: clampedLine, stale: false, moved: clampedLine !== note.line };
  }

  const matches = (line: number): boolean => {
    const text = getLineText(line);
    if (text === undefined) return false;
    const trimmed = text.trim();
    if (!trimmed) return false;
    return hash ? hashAnchorLine(trimmed) === hash : trimmed === legacyText;
  };

  if (matches(clampedLine)) {
    return { line: clampedLine, stale: false, moved: clampedLine !== note.line };
  }

  // Search nearby (±50 lines) outward from clampedLine
  for (let offset = 1; offset <= NEARBY_SEARCH_RADIUS; offset++) {
    const up = clampedLine - offset;
    if (up >= 0 && matches(up)) {
      return { line: up, stale: false, moved: true };
    }
    const down = clampedLine + offset;
    if (down < lineCount && matches(down)) {
      return { line: down, stale: false, moved: true };
    }
  }

  // Fallback: scan entire file
  for (let i = 0; i < lineCount; i++) {
    if (Math.abs(i - clampedLine) <= NEARBY_SEARCH_RADIUS) continue;
    if (matches(i)) {
      return { line: i, stale: false, moved: true };
    }
  }

  return { line: clampedLine, stale: true, moved: clampedLine !== note.line };
}
