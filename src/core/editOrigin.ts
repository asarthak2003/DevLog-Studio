export type EditOrigin = 'manual' | 'assisted' | 'agent' | 'ignored' | 'formatter' | 'gitReload';

export interface LineRange {
  startLine: number;
  endLine: number;
}

export interface ContentChangeLike {
  text: string;
  range: {
    start: { line: number };
    end: { line: number };
  };
}

export interface EditOriginInput {
  isFocusedWindow: boolean;
  isActiveDocument: boolean;
  /** VS Code TextDocumentChangeReason: 1 = Undo, 2 = Redo, undefined = normal */
  changeReason?: number;
  isSaving: boolean;
  msSinceGitMove: number;
  contentChanges: readonly ContentChangeLike[];
}

export interface EditOriginResult {
  origin: EditOrigin;
  affectedRanges: LineRange[];
}

/**
 * Pure heuristic classifier distinguishing manual typing, AI/assisted bulk bursts,
 * background agent edits, undo/redo, format-on-save, and Git reloads.
 */
export function classifyEditOrigin(input: EditOriginInput): EditOriginResult {
  if (input.changeReason === 1 || input.changeReason === 2) {
    return { origin: 'ignored', affectedRanges: [] };
  }
  if (input.isSaving) {
    return { origin: 'formatter', affectedRanges: [] };
  }
  if (input.msSinceGitMove >= 0 && input.msSinceGitMove < 2000) {
    return { origin: 'gitReload', affectedRanges: [] };
  }

  let maxSingleNewLines = 0;
  let maxSingleChars = 0;
  let totalNewLines = 0;
  let totalChars = 0;
  const affectedRanges: LineRange[] = [];

  for (const ch of input.contentChanges) {
    const newLines = (ch.text.match(/\n/g) || []).length;
    const chars = ch.text.length;
    if (newLines > maxSingleNewLines) maxSingleNewLines = newLines;
    if (chars > maxSingleChars) maxSingleChars = chars;
    totalNewLines += newLines;
    totalChars += chars;

    const startLine = ch.range.start.line;
    const endLine = Math.max(startLine, startLine + newLines);
    affectedRanges.push({ startLine, endLine });
  }

  // Multi-cursor guard: if every individual change is small (< 2 lines and < 15 chars),
  // e.g. 5 cursors typing 1 char each, treat as manual typing.
  const isMultiCursorSmallTyping =
    input.contentChanges.length > 1 && maxSingleNewLines < 2 && maxSingleChars < 15;

  if (!isMultiCursorSmallTyping) {
    if ((!input.isActiveDocument || !input.isFocusedWindow) && (totalNewLines >= 2 || totalChars >= 30)) {
      return { origin: 'agent', affectedRanges };
    }
    if (maxSingleNewLines >= 3 || maxSingleChars >= 60 || totalNewLines >= 3 || totalChars >= 60) {
      return { origin: 'assisted', affectedRanges };
    }
  }

  return { origin: 'manual', affectedRanges };
}

/**
 * Merges overlapping or adjacent line ranges into sorted disjoint intervals.
 */
export function mergeLineRanges(existing: LineRange[] = [], added: LineRange[] = []): LineRange[] {
  const combined = [...existing, ...added]
    .filter((r) => r.startLine >= 0 && r.endLine >= r.startLine)
    .sort((a, b) => a.startLine - b.startLine);

  if (combined.length === 0) return [];

  const merged: LineRange[] = [{ ...combined[0] }];
  for (let i = 1; i < combined.length; i++) {
    const cur = combined[i];
    const last = merged[merged.length - 1];
    if (cur.startLine <= last.endLine + 1) {
      last.endLine = Math.max(last.endLine, cur.endLine);
    } else {
      merged.push({ ...cur });
    }
  }
  return merged;
}

/**
 * Subtracts a reviewed/edited visible range [visStart, visEnd] from unreviewedRanges.
 */
export function subtractLineRange(
  ranges: LineRange[] = [],
  visStart: number,
  visEnd: number
): LineRange[] {
  if (ranges.length === 0 || visEnd < visStart) return ranges;

  const next: LineRange[] = [];
  for (const r of ranges) {
    if (r.endLine < visStart || r.startLine > visEnd) {
      next.push(r);
      continue;
    }
    if (r.startLine < visStart) {
      next.push({ startLine: r.startLine, endLine: visStart - 1 });
    }
    if (r.endLine > visEnd) {
      next.push({ startLine: visEnd + 1, endLine: r.endLine });
    }
  }
  return next;
}
