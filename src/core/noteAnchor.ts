import { UserNote } from './types';

export interface ReanchorResult {
  line: number;
  stale: boolean;
  moved: boolean;
}

const NEARBY_SEARCH_RADIUS = 50;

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
 * 1. If anchorText is empty, clamps line to document bounds and marks not stale.
 * 2. If document line at note.line matches anchorText, keeps it.
 * 3. Searches ±50 lines outward from note.line, then scans the entire file.
 * 4. If not found, marks stale: true and clamps line to bounds.
 */
export function reanchorNote(
  note: Pick<UserNote, 'line' | 'anchorText'>,
  getLineText: (line: number) => string | undefined,
  lineCount: number
): ReanchorResult {
  if (lineCount <= 0) {
    return { line: 0, stale: true, moved: note.line !== 0 };
  }

  const clampedLine = Math.max(0, Math.min(note.line, lineCount - 1));
  const anchor = (note.anchorText || '').trim();

  if (!anchor) {
    return { line: clampedLine, stale: false, moved: clampedLine !== note.line };
  }

  const currentText = getLineText(clampedLine)?.trim();
  if (currentText === anchor) {
    return { line: clampedLine, stale: false, moved: clampedLine !== note.line };
  }

  // Search nearby (±50 lines) outward from clampedLine
  for (let offset = 1; offset <= NEARBY_SEARCH_RADIUS; offset++) {
    const up = clampedLine - offset;
    if (up >= 0 && getLineText(up)?.trim() === anchor) {
      return { line: up, stale: false, moved: true };
    }
    const down = clampedLine + offset;
    if (down < lineCount && getLineText(down)?.trim() === anchor) {
      return { line: down, stale: false, moved: true };
    }
  }

  // Fallback: scan entire file
  for (let i = 0; i < lineCount; i++) {
    if (Math.abs(i - clampedLine) <= NEARBY_SEARCH_RADIUS) continue;
    if (getLineText(i)?.trim() === anchor) {
      return { line: i, stale: false, moved: true };
    }
  }

  return { line: clampedLine, stale: true, moved: clampedLine !== note.line };
}
