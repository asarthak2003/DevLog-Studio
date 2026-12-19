import { formatDuration } from '../util/time';
import { formatCommitSubjectWithPR } from './gitStateDiff';
import { DayLog, FileStats } from './types';

/**
 * Pure branch / pull-request summary builder (no vscode import).
 * Collects everything recorded while on one branch, across all days, as Markdown
 * that can be pasted straight into a PR description.
 */

export interface BranchInfo {
  name: string;
  lastActive: number;
  activeMs: number;
}

/** Branches seen in sessions, most recently active first. */
export function listBranches(days: DayLog[]): BranchInfo[] {
  const map = new Map<string, BranchInfo>();
  for (const day of days) {
    for (const s of day.sessions || []) {
      if (!s.branch || s.branch === '(no git)') continue;
      const b = map.get(s.branch) || { name: s.branch, lastActive: 0, activeMs: 0 };
      b.lastActive = Math.max(b.lastActive, s.end || s.start);
      b.activeMs += s.activeMs || 0;
      map.set(s.branch, b);
    }
  }
  return Array.from(map.values()).sort((a, b) => b.lastActive - a.lastActive);
}

export interface BranchSummary {
  branch: string;
  activeMs: number;
  sessions: number;
  dates: string[];
  files: Array<{ path: string; edits: number; linesAdded: number; linesRemoved: number; activeMs: number }>;
  symbols: Array<{ name: string; file: string; edits: number }>;
  commits: Array<{ hash: string; subject: string; time: number }>;
  openNextSteps: Array<{ text: string; file: string; line: number }>;
  manualLines: number;
  aiLines: number;
}

export function summarizeBranch(days: DayLog[], branch: string): BranchSummary | null {
  const summary: BranchSummary = {
    branch,
    activeMs: 0,
    sessions: 0,
    dates: [],
    files: [],
    symbols: [],
    commits: [],
    openNextSteps: [],
    manualLines: 0,
    aiLines: 0,
  };
  const files = new Map<string, BranchSummary['files'][number]>();
  const symbols = new Map<string, BranchSummary['symbols'][number]>();
  const notes = new Map<string, BranchSummary['openNextSteps'][number]>();

  for (const day of days) {
    const sessions = (day.sessions || []).filter((s) => s.branch === branch);
    const dayCommits = (day.events || []).filter((e) => e.type === 'commit' && e.branch === branch);
    if (sessions.length === 0 && dayCommits.length === 0) continue;

    summary.dates.push(day.date);
    summary.sessions += sessions.length;
    summary.activeMs += sessions.reduce((n, s) => n + (s.activeMs || 0), 0);

    // Files that day attributed to this branch's sessions. If the day was spent entirely on
    // this branch, every file of the day counts (older logs may lack session.files).
    const onlyBranchThatDay = (day.sessions || []).every((s) => !s.branch || s.branch === branch);
    const memberFiles = new Set(sessions.flatMap((s) => s.files || []));
    for (const [p, stats] of Object.entries(day.files || {})) {
      if (!memberFiles.has(p) && !onlyBranchThatDay) continue;
      addFile(files, p, stats);
      summary.manualLines += stats.manualLines || 0;
      summary.aiLines += (stats.assistedLines || 0) + (stats.agentLines || 0);
      for (const [name, sym] of Object.entries(stats.symbols || {})) {
        const key = `${p}#${name}`;
        const cur = symbols.get(key) || { name, file: p, edits: 0 };
        cur.edits += sym.edits;
        symbols.set(key, cur);
      }
    }

    for (const c of dayCommits) {
      summary.commits.push({
        hash: typeof c.hash === 'string' ? c.hash : '',
        subject: typeof c.subject === 'string' ? c.subject : String(c.message || 'Commit'),
        time: c.time,
      });
    }

    for (const n of day.notes || []) {
      if (n.branch === branch && n.kind === 'next') {
        if (n.done) notes.delete(n.id);
        else notes.set(n.id, { text: n.text, file: n.file, line: n.line });
      }
    }
  }

  if (summary.dates.length === 0) return null;

  summary.dates.sort();
  summary.files = Array.from(files.values()).sort((a, b) => b.edits - a.edits || b.activeMs - a.activeMs);
  summary.symbols = Array.from(symbols.values()).sort((a, b) => b.edits - a.edits);
  summary.commits.sort((a, b) => a.time - b.time);
  const seen = new Set<string>();
  summary.commits = summary.commits.filter((c) => {
    const k = c.hash || `${c.time}:${c.subject}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  summary.openNextSteps = Array.from(notes.values());
  return summary;
}

function addFile(map: Map<string, BranchSummary['files'][number]>, p: string, s: FileStats): void {
  const cur = map.get(p) || { path: p, edits: 0, linesAdded: 0, linesRemoved: 0, activeMs: 0 };
  cur.edits += s.editCount || 0;
  cur.linesAdded += s.linesAdded || 0;
  cur.linesRemoved += s.linesRemoved || 0;
  cur.activeMs += s.activeMs || 0;
  map.set(p, cur);
}

export function renderBranchSummaryMarkdown(s: BranchSummary, project: string, maxFiles = 15): string {
  const first = s.dates[0];
  const last = s.dates[s.dates.length - 1];
  const span = first === last ? first : `${first} → ${last}`;
  const out: string[] = [
    `## Summary of \`${s.branch}\``,
    '',
    `_${project} · ${span} · ${s.dates.length} day${s.dates.length === 1 ? '' : 's'} · ${formatDuration(s.activeMs)} active · ${s.sessions} session${s.sessions === 1 ? '' : 's'}_`,
    '',
  ];

  if (s.commits.length > 0) {
    out.push('### Commits', '');
    for (const c of s.commits) {
      out.push(`- ${c.hash ? `\`${c.hash.slice(0, 7)}\` ` : ''}${formatCommitSubjectWithPR(c.subject)}`);
    }
    out.push('');
  }

  if (s.files.length > 0) {
    const totalAdded = s.files.reduce((n, f) => n + f.linesAdded, 0);
    const totalRemoved = s.files.reduce((n, f) => n + f.linesRemoved, 0);
    out.push(`### Files changed (${s.files.length}, +${totalAdded} −${totalRemoved})`, '');
    for (const f of s.files.slice(0, maxFiles)) {
      out.push(`- \`${f.path}\` (+${f.linesAdded} −${f.linesRemoved})`);
    }
    if (s.files.length > maxFiles) out.push(`- …and ${s.files.length - maxFiles} more`);
    out.push('');
  }

  if (s.symbols.length > 0) {
    out.push('### Functions & classes touched', '');
    out.push(
      s.symbols
        .slice(0, 12)
        .map((x) => `\`${x.name}\``)
        .join(', ')
    );
    out.push('');
  }

  const codeLines = s.manualLines + s.aiLines;
  if (s.aiLines > 0 && codeLines > 0) {
    out.push(`### Authoring`, '', `${Math.round((s.aiLines / codeLines) * 100)}% of added lines were AI/assisted (${s.aiLines} of ${codeLines}).`, '');
  }

  if (s.openNextSteps.length > 0) {
    out.push('### Open next steps', '');
    for (const n of s.openNextSteps) out.push(`- [ ] ${n.text} (\`${n.file}:${n.line + 1}\`)`);
    out.push('');
  }

  out.push('_Generated locally by DevLog Studio._', '');
  return out.join('\n');
}
