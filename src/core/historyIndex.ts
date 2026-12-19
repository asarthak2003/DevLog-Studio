import { DayLog } from './types';

/**
 * Pure "When did I last touch X?" index over recorded days (no vscode import).
 * Aggregates files, symbols, branches and notes across every loaded day.
 */

export type HistoryKind = 'file' | 'symbol' | 'branch' | 'note';

export interface HistoryEntry {
  kind: HistoryKind;
  /** Unique key: file path, `file#Symbol.path`, branch name, or note id. */
  key: string;
  label: string;
  file?: string;
  line?: number;
  firstTouch: number;
  lastTouch: number;
  /** Distinct dates (YYYY-MM-DD), newest first. */
  dates: string[];
  activeMs: number;
  edits: number;
  commits: number;
}

export function buildHistoryIndex(days: DayLog[]): HistoryEntry[] {
  const map = new Map<string, HistoryEntry & { dateSet: Set<string> }>();

  const upsert = (
    id: string,
    init: Omit<HistoryEntry, 'dates' | 'firstTouch' | 'lastTouch' | 'activeMs' | 'edits' | 'commits'>,
    date: string,
    first: number,
    last: number,
    activeMs = 0,
    edits = 0,
    commits = 0
  ) => {
    let e = map.get(id);
    if (!e) {
      e = { ...init, dates: [], dateSet: new Set(), firstTouch: first || last, lastTouch: last, activeMs: 0, edits: 0, commits: 0 };
      map.set(id, e);
    }
    e.dateSet.add(date);
    if (first && (!e.firstTouch || first < e.firstTouch)) e.firstTouch = first;
    if (last > e.lastTouch) {
      e.lastTouch = last;
      if (init.line !== undefined) e.line = init.line; // newest known position wins
    }
    e.activeMs += activeMs;
    e.edits += edits;
    e.commits += commits;
  };

  for (const day of days) {
    for (const [file, stats] of Object.entries(day.files || {})) {
      upsert(`file:${file}`, { kind: 'file', key: file, label: file, file }, day.date, stats.firstTouch, stats.lastTouch, stats.activeMs, stats.editCount);
      for (const [symbol, s] of Object.entries(stats.symbols || {})) {
        upsert(
          `symbol:${file}#${symbol}`,
          { kind: 'symbol', key: `${file}#${symbol}`, label: symbol, file, line: s.lastKnownLine },
          day.date,
          s.lastTouch,
          s.lastTouch,
          0,
          s.edits
        );
      }
    }

    for (const session of day.sessions || []) {
      if (!session.branch || session.branch === '(no git)') continue;
      upsert(
        `branch:${session.branch}`,
        { kind: 'branch', key: session.branch, label: session.branch },
        day.date,
        session.start,
        session.end,
        session.activeMs
      );
    }
    for (const ev of day.events || []) {
      if (ev.type === 'commit' && typeof ev.branch === 'string' && map.has(`branch:${ev.branch}`)) {
        map.get(`branch:${ev.branch}`)!.commits += 1;
      }
    }

    for (const note of day.notes || []) {
      upsert(
        `note:${note.id}`,
        { kind: 'note', key: note.id, label: note.text, file: note.file, line: note.line },
        day.date,
        note.createdAt,
        note.createdAt
      );
    }
  }

  return Array.from(map.values())
    .map(({ dateSet, ...e }) => ({ ...e, dates: Array.from(dateSet).sort().reverse() }))
    .sort((a, b) => b.lastTouch - a.lastTouch);
}

/** "today", "yesterday", "3 days ago", "5 weeks ago", "4 months ago". */
export function formatAgo(thenMs: number, nowMs: number): string {
  const startOfDay = (ms: number) => {
    const d = new Date(ms);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  };
  const days = Math.round((startOfDay(nowMs) - startOfDay(thenMs)) / 86_400_000);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 14) return `${days} days ago`;
  if (days < 60) return `${Math.round(days / 7)} weeks ago`;
  if (days < 730) return `${Math.round(days / 30)} months ago`;
  return `${Math.round(days / 365)} years ago`;
}
