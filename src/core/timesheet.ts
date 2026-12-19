import { DayLog } from './types';

/**
 * Pure timesheet builder (no vscode import) for CSV / Markdown export.
 * One row per day, or per day + branch, with active time optionally rounded for billing.
 */

export type TimesheetGrouping = 'day' | 'branch';
export type TimesheetRange = 'thisWeek' | 'lastWeek' | 'thisMonth' | 'lastMonth' | 'last30' | 'all';

export interface TimesheetOptions {
  project: string;
  grouping: TimesheetGrouping;
  /** Round active time to the nearest N minutes (0 = no rounding). */
  roundToMinutes: number;
  /** How many top files to list per row. */
  topFiles?: number;
}

export interface TimesheetRow {
  date: string;
  project: string;
  branch: string; // '' when grouping by day
  activeMs: number; // after rounding
  rawActiveMs: number;
  start: number; // epoch ms, 0 if unknown
  end: number;
  sessions: number;
  commits: number;
  filesTouched: number;
  linesAdded: number;
  linesRemoved: number;
  topFiles: string[];
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Inclusive [from, to] YYYY-MM-DD bounds for a range, relative to `today` (YYYY-MM-DD). Weeks start Monday. */
export function resolveRange(range: TimesheetRange, today: string): { from: string; to: string } {
  const [y, m, d] = today.split('-').map(Number);
  const base = new Date(Date.UTC(y, m - 1, d));
  const fmt = (dt: Date) => dt.toISOString().slice(0, 10);
  const addDays = (dt: Date, n: number) => new Date(dt.getTime() + n * DAY_MS);
  const mondayOffset = (base.getUTCDay() + 6) % 7; // 0 = Monday

  switch (range) {
    case 'thisWeek':
      return { from: fmt(addDays(base, -mondayOffset)), to: today };
    case 'lastWeek': {
      const thisMonday = addDays(base, -mondayOffset);
      return { from: fmt(addDays(thisMonday, -7)), to: fmt(addDays(thisMonday, -1)) };
    }
    case 'thisMonth':
      return { from: fmt(new Date(Date.UTC(y, m - 1, 1))), to: today };
    case 'lastMonth':
      return { from: fmt(new Date(Date.UTC(y, m - 2, 1))), to: fmt(new Date(Date.UTC(y, m - 1, 0))) };
    case 'last30':
      return { from: fmt(addDays(base, -29)), to: today };
    case 'all':
    default:
      return { from: '0000-01-01', to: '9999-12-31' };
  }
}

export function roundMs(ms: number, roundToMinutes: number): number {
  if (!roundToMinutes || roundToMinutes <= 0) return ms;
  const unit = roundToMinutes * 60_000;
  return Math.round(ms / unit) * unit;
}

export function buildTimesheetRows(days: DayLog[], options: TimesheetOptions): TimesheetRow[] {
  const topN = options.topFiles ?? 3;
  const rows: TimesheetRow[] = [];
  const sortedDays = [...days].sort((a, b) => a.date.localeCompare(b.date));

  for (const day of sortedDays) {
    const fileEntries = Object.entries(day.files || {});
    const dayActive = fileEntries.reduce((sum, [, s]) => sum + (s.activeMs || 0), 0);
    if (dayActive <= 0 && day.sessions.length === 0) continue;

    if (options.grouping === 'day') {
      const sessions = day.sessions.filter((s) => s.activeMs > 0 || s.end > s.start);
      rows.push(
        makeRow(day.date, options, '', dayActive, sessions.map((s) => [s.start, s.end]), sessions.length, {
          commits: day.events.filter((e) => e.type === 'commit').length,
          files: fileEntries,
          topN,
        })
      );
      continue;
    }

    // Group by branch: time comes from each session's active time; files from session membership.
    const byBranch = new Map<string, typeof day.sessions>();
    for (const s of day.sessions) {
      const key = s.branch || '(no git)';
      const list = byBranch.get(key) || [];
      list.push(s);
      byBranch.set(key, list);
    }
    for (const [branch, sessions] of [...byBranch.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      const active = sessions.reduce((sum, s) => sum + (s.activeMs || 0), 0);
      if (active <= 0) continue;
      const fileSet = new Set(sessions.flatMap((s) => s.files || []));
      const files = fileEntries.filter(([p]) => fileSet.has(p));
      rows.push(
        makeRow(day.date, options, branch, active, sessions.map((s) => [s.start, s.end]), sessions.length, {
          commits: day.events.filter((e) => e.type === 'commit' && (e.branch || '(no git)') === branch).length,
          files,
          topN,
        })
      );
    }
  }
  return rows;
}

function makeRow(
  date: string,
  options: TimesheetOptions,
  branch: string,
  rawActiveMs: number,
  spans: Array<[number, number]>,
  sessionCount: number,
  extra: { commits: number; files: Array<[string, DayLog['files'][string]]>; topN: number }
): TimesheetRow {
  const starts = spans.map(([s]) => s).filter((n) => n > 0);
  const ends = spans.map(([, e]) => e).filter((n) => n > 0);
  return {
    date,
    project: options.project,
    branch,
    activeMs: roundMs(rawActiveMs, options.roundToMinutes),
    rawActiveMs,
    start: starts.length ? Math.min(...starts) : 0,
    end: ends.length ? Math.max(...ends) : 0,
    sessions: sessionCount,
    commits: extra.commits,
    filesTouched: extra.files.length,
    linesAdded: extra.files.reduce((n, [, s]) => n + (s.linesAdded || 0), 0),
    linesRemoved: extra.files.reduce((n, [, s]) => n + (s.linesRemoved || 0), 0),
    topFiles: [...extra.files]
      .sort((a, b) => (b[1].activeMs || 0) - (a[1].activeMs || 0))
      .slice(0, extra.topN)
      .map(([p]) => p),
  };
}

// ---------------------------------------------------------------------------
// Renderers
// ---------------------------------------------------------------------------

/** Decimal hours with 2 decimals, e.g. 1.25 */
export function toHours(ms: number): string {
  return (ms / 3_600_000).toFixed(2);
}

/** H:MM, e.g. 1:15 */
export function toHoursMinutes(ms: number): string {
  const totalMin = Math.round(ms / 60_000);
  return `${Math.floor(totalMin / 60)}:${String(totalMin % 60).padStart(2, '0')}`;
}

/** Local wall-clock HH:MM, or '' when unknown. */
export function toClock(ms: number): string {
  if (!ms) return '';
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/**
 * CSV cell escaping (RFC 4180) plus spreadsheet formula-injection protection:
 * text starting with = + - @ (or tab/CR) is prefixed with ' so Excel/Sheets won't execute it.
 */
export function csvCell(value: string | number): string {
  if (typeof value === 'number') return String(value);
  let v = value;
  if (/^[=+\-@\t\r]/.test(v)) v = `'${v}`;
  if (/[",\r\n]/.test(v)) v = `"${v.replace(/"/g, '""')}"`;
  return v;
}

export function renderTimesheetCsv(rows: TimesheetRow[], grouping: TimesheetGrouping): string {
  const header = [
    'Date',
    'Project',
    ...(grouping === 'branch' ? ['Branch'] : []),
    'Hours',
    'Duration (h:mm)',
    'Start',
    'End',
    'Sessions',
    'Commits',
    'Files',
    'Lines Added',
    'Lines Removed',
    'Top Files',
  ];
  const lines = [header.map(csvCell).join(',')];
  for (const r of rows) {
    lines.push(
      [
        r.date,
        r.project,
        ...(grouping === 'branch' ? [r.branch] : []),
        toHours(r.activeMs),
        toHoursMinutes(r.activeMs),
        toClock(r.start),
        toClock(r.end),
        r.sessions,
        r.commits,
        r.filesTouched,
        r.linesAdded,
        r.linesRemoved,
        r.topFiles.join('; '),
      ]
        .map((c) => csvCell(c))
        .join(',')
    );
  }
  // CRLF line endings: what Excel expects.
  return lines.join('\r\n') + '\r\n';
}

/** Escapes Markdown table cell content. */
function mdCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

export function renderTimesheetMarkdown(
  rows: TimesheetRow[],
  grouping: TimesheetGrouping,
  meta: { project: string; from: string; to: string; roundToMinutes: number }
): string {
  const total = rows.reduce((n, r) => n + r.activeMs, 0);
  const period = meta.from === '0000-01-01' ? 'All recorded history' : `${meta.from} to ${meta.to}`;
  const out: string[] = [
    `# Timesheet: ${mdCell(meta.project)}`,
    '',
    `**Period:** ${period}  `,
    `**Total:** ${toHoursMinutes(total)} (${toHours(total)} h)` +
      (meta.roundToMinutes > 0 ? ` · rounded to the nearest ${meta.roundToMinutes} min` : ''),
    '',
  ];

  if (rows.length === 0) {
    out.push('_No tracked activity in this period._', '');
    return out.join('\n');
  }

  const branchCol = grouping === 'branch';
  out.push(
    `| Date |${branchCol ? ' Branch |' : ''} Time | Start–End | Commits | Files | Lines | Top files |`,
    `|---|${branchCol ? '---|' : ''}---:|---|---:|---:|---|---|`
  );
  for (const r of rows) {
    const span = r.start && r.end ? `${toClock(r.start)}–${toClock(r.end)}` : '';
    out.push(
      `| ${r.date} |${branchCol ? ` ${mdCell(r.branch)} |` : ''} ${toHoursMinutes(r.activeMs)} | ${span} | ${r.commits} | ${r.filesTouched} | +${r.linesAdded} −${r.linesRemoved} | ${r.topFiles.map((f) => `\`${mdCell(f)}\``).join(', ')} |`
    );
  }
  out.push(
    `| **Total** |${branchCol ? ' |' : ''} **${toHoursMinutes(total)}** | | ${rows.reduce((n, r) => n + r.commits, 0)} | | | |`,
    '',
    '_Generated locally by DevLog Studio. Times are active editing time, not wall-clock time._',
    ''
  );
  return out.join('\n');
}
