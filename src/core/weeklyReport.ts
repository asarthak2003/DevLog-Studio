import { formatDuration } from '../util/time';
import { formatCommitSubjectWithPR } from './gitStateDiff';
import { DayLog } from './types';

/**
 * Pure weekly report builder (no vscode import). A week is Monday–Sunday.
 */

export interface WeekTotals {
  activeMs: number;
  sessions: number;
  commits: number;
  linesAdded: number;
  linesRemoved: number;
  manualLines: number;
  aiLines: number;
  testRuns: number;
  testFailures: number;
}

export interface WeeklyReport {
  weekStart: string;
  weekEnd: string;
  /** Seven entries Monday..Sunday. */
  perDay: Array<{ date: string; activeMs: number; commits: number }>;
  totals: WeekTotals;
  previous: WeekTotals;
  topFiles: Array<{ path: string; activeMs: number; edits: number }>;
  branches: Array<{ name: string; activeMs: number }>;
  commitSubjects: string[];
  activeDays: number;
}

function addDays(date: string, n: number): string {
  const [y, m, d] = date.split('-').map(Number);
  const dt = new Date(y, m - 1, d + n);
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const dd = String(dt.getDate()).padStart(2, '0');
  return `${dt.getFullYear()}-${mm}-${dd}`;
}

/** Monday of the week containing `date`. */
export function weekStartOf(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  const dow = new Date(y, m - 1, d).getDay(); // 0 = Sunday
  return addDays(date, -((dow + 6) % 7));
}

function emptyTotals(): WeekTotals {
  return { activeMs: 0, sessions: 0, commits: 0, linesAdded: 0, linesRemoved: 0, manualLines: 0, aiLines: 0, testRuns: 0, testFailures: 0 };
}

function accumulate(t: WeekTotals, day: DayLog): void {
  for (const f of Object.values(day.files || {})) {
    t.activeMs += f.activeMs || 0;
    t.linesAdded += f.linesAdded || 0;
    t.linesRemoved += f.linesRemoved || 0;
    t.manualLines += f.manualLines || 0;
    t.aiLines += (f.assistedLines || 0) + (f.agentLines || 0);
  }
  t.sessions += (day.sessions || []).length;
  for (const e of day.events || []) {
    if (e.type === 'commit') t.commits++;
    if ((e.type === 'terminal' || e.type === 'task') && e.category === 'test') {
      t.testRuns += typeof e.count === 'number' ? e.count : 1;
      if (e.lastFailed || (typeof e.exitCode === 'number' && e.exitCode !== 0)) t.testFailures++;
    }
  }
}

/** `days` may contain any dates; only the target week and the week before are used. */
export function buildWeeklyReport(days: DayLog[], weekStart: string): WeeklyReport {
  const weekEnd = addDays(weekStart, 6);
  const prevStart = addDays(weekStart, -7);
  const prevEnd = addDays(weekStart, -1);

  const report: WeeklyReport = {
    weekStart,
    weekEnd,
    perDay: Array.from({ length: 7 }, (_, i) => ({ date: addDays(weekStart, i), activeMs: 0, commits: 0 })),
    totals: emptyTotals(),
    previous: emptyTotals(),
    topFiles: [],
    branches: [],
    commitSubjects: [],
    activeDays: 0,
  };
  const files = new Map<string, { path: string; activeMs: number; edits: number }>();
  const branches = new Map<string, number>();

  for (const day of days) {
    if (day.date >= prevStart && day.date <= prevEnd) {
      accumulate(report.previous, day);
      continue;
    }
    if (day.date < weekStart || day.date > weekEnd) continue;

    accumulate(report.totals, day);
    const slot = report.perDay.find((p) => p.date === day.date)!;
    for (const [p, f] of Object.entries(day.files || {})) {
      slot.activeMs += f.activeMs || 0;
      const cur = files.get(p) || { path: p, activeMs: 0, edits: 0 };
      cur.activeMs += f.activeMs || 0;
      cur.edits += f.editCount || 0;
      files.set(p, cur);
    }
    for (const s of day.sessions || []) {
      if (s.branch && s.branch !== '(no git)') branches.set(s.branch, (branches.get(s.branch) || 0) + (s.activeMs || 0));
    }
    for (const e of day.events || []) {
      if (e.type !== 'commit') continue;
      slot.commits++;
      if (typeof e.subject === 'string' && e.subject) report.commitSubjects.push(formatCommitSubjectWithPR(e.subject));
    }
  }

  report.activeDays = report.perDay.filter((d) => d.activeMs > 0 || d.commits > 0).length;
  report.topFiles = Array.from(files.values()).sort((a, b) => b.activeMs - a.activeMs).slice(0, 10);
  report.branches = Array.from(branches.entries())
    .map(([name, activeMs]) => ({ name, activeMs }))
    .sort((a, b) => b.activeMs - a.activeMs);
  return report;
}

const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function change(now: number, before: number): string {
  if (before === 0) return now === 0 ? '' : ' (new)';
  const pct = Math.round(((now - before) / before) * 100);
  if (pct === 0) return ' (same as last week)';
  return ` (${pct > 0 ? '▲' : '▼'} ${Math.abs(pct)}% vs last week)`;
}

function bar(ms: number, maxMs: number, width = 20): string {
  if (maxMs <= 0 || ms <= 0) return '';
  return '█'.repeat(Math.max(1, Math.round((ms / maxMs) * width)));
}

export function renderWeeklyReportMarkdown(r: WeeklyReport, project: string): string {
  const t = r.totals;
  const out: string[] = [`# Weekly report: ${project}`, '', `**${r.weekStart} → ${r.weekEnd}**`, ''];

  if (t.activeMs === 0 && t.commits === 0) {
    out.push('No tracked activity this week.', '');
    if (r.previous.activeMs > 0) out.push(`Last week: ${formatDuration(r.previous.activeMs)} active.`, '');
    return out.join('\n');
  }

  out.push(
    '| | This week |',
    '| --- | --- |',
    `| Active time | **${formatDuration(t.activeMs)}**${change(t.activeMs, r.previous.activeMs)} |`,
    `| Active days | ${r.activeDays} of 7 |`,
    `| Sessions | ${t.sessions} |`,
    `| Commits | ${t.commits}${change(t.commits, r.previous.commits)} |`,
    `| Lines | +${t.linesAdded} −${t.linesRemoved} |`
  );
  const code = t.manualLines + t.aiLines;
  if (t.aiLines > 0 && code > 0) out.push(`| AI/assisted share | ${Math.round((t.aiLines / code) * 100)}% of added lines |`);
  if (t.testRuns > 0) out.push(`| Test runs | ${t.testRuns} (${t.testFailures} failed) |`);
  out.push('');

  const maxDay = Math.max(...r.perDay.map((d) => d.activeMs));
  out.push('## By day', '', '```');
  r.perDay.forEach((d, i) => {
    const time = d.activeMs > 0 ? formatDuration(d.activeMs) : '—';
    const commits = d.commits > 0 ? `  ${d.commits} commit${d.commits === 1 ? '' : 's'}` : '';
    out.push(`${DAY_NAMES[i]} ${d.date.slice(5)}  ${time.padEnd(8)} ${bar(d.activeMs, maxDay)}${commits}`);
  });
  out.push('```', '');

  if (r.branches.length > 0) {
    out.push('## Branches', '');
    for (const b of r.branches.slice(0, 8)) out.push(`- \`${b.name}\`: ${formatDuration(b.activeMs)}`);
    out.push('');
  }
  if (r.topFiles.length > 0) {
    out.push('## Most worked-on files', '');
    for (const f of r.topFiles) out.push(`- \`${f.path}\`: ${formatDuration(f.activeMs)}, ${f.edits} edits`);
    out.push('');
  }
  if (r.commitSubjects.length > 0) {
    out.push('## Commits', '');
    for (const c of r.commitSubjects.slice(0, 25)) out.push(`- ${c}`);
    if (r.commitSubjects.length > 25) out.push(`- …and ${r.commitSubjects.length - 25} more`);
    out.push('');
  }
  out.push('_Active time = time spent editing, not wall-clock time. Generated locally by DevLog Studio._', '');
  return out.join('\n');
}
