import * as path from 'path';
import { formatDuration } from '../util/time';
import { formatCommitSubjectWithPR } from './gitStateDiff';
import { DayLog, FileStats } from './types';

export type StandupFormat = 'markdown' | 'plain' | 'slack';

export interface ProjectDayLogs {
  workspaceId: string;
  projectName: string;
  days: DayLog[];
  uncommittedFiles?: string[];
}

export interface StandupOptions {
  dateLabel: string;
  minTouchSeconds: number;
  maxFiles?: number;
  format: StandupFormat;
  template?: string;
  includeNotes?: boolean;
}

export interface ProjectSummary {
  projectName: string;
  branches: string[];
  activeMs: number;
  sessions: number;
  filesTouched: number;
  linesAdded: number;
  linesRemoved: number;
  mainFiles: string[];
  functions: string[];
  commits: string[];
  uncommittedFiles: string[];
  notes: string[];
  nextSteps: string[];
  testRuns: number;
  testFailures: number;
  debugSessions: number;
  manualLines: number;
  aiAssistedLines: number;
  aiFilesTotal: number;
  aiFilesReviewed: number;
}

const DEFAULT_MAX_FILES = 8;
const FOLDER_COLLAPSE_THRESHOLD = 4;
const EDIT_WEIGHT_MS = 15_000;
const TEMPLATE_PLACEHOLDERS = [
  '{date}',
  '{project}',
  '{branch}',
  '{files}',
  '{functions}',
  '{commits}',
  '{activeTime}',
  '{sessions}',
  '{linesAdded}',
  '{linesRemoved}',
  '{nextSteps}',
  '{uncommitted}',
];

/**
 * Pure deterministic standup summary builder.
 * Aggregates merged DayLogs per project, filters noise, collapses dense folders,
 * and formats output as Markdown, Plain Text, Slack, or a custom template.
 */
export function buildStandupText(
  projects: ProjectDayLogs[],
  options: StandupOptions
): string | null {
  const summaries = projects
    .map((p) =>
      summarizeProject(
        p,
        options.minTouchSeconds,
        options.maxFiles ?? DEFAULT_MAX_FILES,
        options.includeNotes ?? false
      )
    )
    .filter((s): s is ProjectSummary => s !== null);

  if (summaries.length === 0) {
    return null;
  }

  const customTemplate = options.template?.trim();
  if (customTemplate && TEMPLATE_PLACEHOLDERS.some((ph) => customTemplate.includes(ph))) {
    return summaries
      .map((s) => renderTemplate(customTemplate, s, options.dateLabel))
      .join('\n\n');
  }

  switch (options.format) {
    case 'slack':
      return renderSlack(summaries, options.dateLabel);
    case 'plain':
      return renderPlain(summaries, options.dateLabel);
    case 'markdown':
    default:
      return renderMarkdown(summaries, options.dateLabel);
  }
}

export function summarizeProject(
  project: ProjectDayLogs,
  minTouchSeconds: number,
  maxFiles: number = DEFAULT_MAX_FILES,
  includeNotes = false
): ProjectSummary | null {
  const minTouchMs = Math.max(0, minTouchSeconds) * 1000;
  const mergedFiles = new Map<string, FileStats>();
  const branchSet = new Set<string>();
  const commitSet = new Set<string>();
  const noteSet = new Set<string>();
  const nextStepMap = new Map<string, string>();
  let totalSessions = 0;
  let testRuns = 0;
  let testFailures = 0;
  let debugSessions = 0;

  for (const day of project.days) {
    totalSessions += day.sessions.length;
    for (const session of day.sessions) {
      if (session.branch && session.branch !== '(no git)') {
        branchSet.add(session.branch);
      }
    }

    for (const [relPath, stats] of Object.entries(day.files)) {
      const existing = mergedFiles.get(relPath);
      if (!existing) {
        mergedFiles.set(relPath, {
          ...stats,
          symbols: stats.symbols ? { ...stats.symbols } : undefined,
        });
      } else {
        existing.activeMs += stats.activeMs;
        existing.editCount += stats.editCount;
        existing.linesAdded += stats.linesAdded;
        existing.linesRemoved += stats.linesRemoved;
        existing.firstTouch = Math.min(existing.firstTouch, stats.firstTouch);
        existing.lastTouch = Math.max(existing.lastTouch, stats.lastTouch);
        if (stats.symbols) {
          existing.symbols = existing.symbols || {};
          for (const [symName, symStats] of Object.entries(stats.symbols)) {
            const curSym = existing.symbols[symName];
            if (!curSym) {
              existing.symbols[symName] = { ...symStats };
            } else {
              curSym.edits += symStats.edits;
              curSym.lastTouch = Math.max(curSym.lastTouch, symStats.lastTouch);
            }
          }
        }
      }
    }

    for (const evt of day.events || []) {
      if (evt.type === 'commit') {
        const msg = typeof evt.subject === 'string' ? evt.subject : typeof evt.message === 'string' ? evt.message : '';
        if (msg.trim()) {
          commitSet.add(formatCommitSubjectWithPR(msg.trim()));
        }
      } else if (evt.type === 'debug') {
        debugSessions += 1;
      } else if ((evt.type === 'terminal' || evt.type === 'task') && evt.category === 'test') {
        const cnt = typeof evt.count === 'number' ? evt.count : 1;
        testRuns += cnt;
        if (evt.lastFailed || (typeof evt.exitCode === 'number' && evt.exitCode !== 0)) {
          testFailures += 1;
        }
      }
    }

    // Open next steps are always collected; only the {nextSteps} template placeholder uses them.
    for (const n of day.notes || []) {
      if (n.kind === 'next' && n.text && n.text.trim()) {
        if (n.done) nextStepMap.delete(n.id);
        else nextStepMap.set(n.id, n.text.trim());
      }
    }

    if (includeNotes && day.notes) {
      for (const n of day.notes) {
        if (n.text && n.text.trim()) {
          const prefix = n.kind === 'next' ? (n.done ? '[done] ' : '[next] ') : '';
          noteSet.add(`${prefix}${n.text.trim()}`);
        }
      }
    }
  }

  // Filter out noise: files under minTouchSeconds with no edits
  const meaningfulFiles: Array<{ relPath: string; stats: FileStats; score: number }> = [];
  let totalActiveMs = 0;
  let totalLinesAdded = 0;
  let totalLinesRemoved = 0;
  let manualLines = 0;
  let aiAssistedLines = 0;
  let aiFilesTotal = 0;
  let aiFilesReviewed = 0;

  for (const [relPath, stats] of mergedFiles.entries()) {
    if (stats.editCount === 0 && stats.activeMs < minTouchMs) {
      continue;
    }
    totalActiveMs += stats.activeMs;
    totalLinesAdded += stats.linesAdded;
    totalLinesRemoved += stats.linesRemoved;
    manualLines += stats.manualLines || 0;
    const fileAi = (stats.assistedLines || 0) + (stats.agentLines || 0);
    aiAssistedLines += fileAi;
    if (fileAi > 0) {
      aiFilesTotal += 1;
      if (!stats.needsReview) aiFilesReviewed += 1;
    }
    meaningfulFiles.push({
      relPath: relPath.replace(/\\/g, '/'),
      stats,
      score: stats.activeMs + stats.editCount * EDIT_WEIGHT_MS,
    });
  }

  if (meaningfulFiles.length === 0 && totalSessions === 0 && commitSet.size === 0) {
    return null;
  }

  // Collapse folders with >= 4 files
  const folderGroups = new Map<string, Array<{ relPath: string; score: number }>>();
  for (const f of meaningfulFiles) {
    const dir = path.posix.dirname(f.relPath);
    const list = folderGroups.get(dir) || [];
    list.push({ relPath: f.relPath, score: f.score });
    folderGroups.set(dir, list);
  }

  const displayEntries: Array<{ label: string; score: number }> = [];
  for (const [dir, items] of folderGroups.entries()) {
    if (dir !== '.' && items.length >= FOLDER_COLLAPSE_THRESHOLD) {
      const combinedScore = items.reduce((acc, item) => acc + item.score, 0);
      displayEntries.push({
        label: `${items.length} files in ${dir}`,
        score: combinedScore,
      });
    } else {
      for (const item of items) {
        displayEntries.push({
          label: item.relPath,
          score: item.score,
        });
      }
    }
  }

  displayEntries.sort((a, b) => b.score - a.score);
  const mainFiles = displayEntries.slice(0, Math.max(1, maxFiles)).map((e) => e.label);

  // Top 5 symbols (Phase 6)
  const symbolEdits = new Map<string, number>();
  for (const f of meaningfulFiles) {
    if (f.stats.symbols) {
      for (const [sym, symStats] of Object.entries(f.stats.symbols)) {
        symbolEdits.set(sym, (symbolEdits.get(sym) || 0) + symStats.edits);
      }
    }
  }
  const functions = Array.from(symbolEdits.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([name]) => name);

  return {
    projectName: project.projectName,
    branches: Array.from(branchSet),
    activeMs: totalActiveMs,
    sessions: totalSessions,
    filesTouched: meaningfulFiles.length,
    linesAdded: totalLinesAdded,
    linesRemoved: totalLinesRemoved,
    mainFiles,
    functions,
    commits: Array.from(commitSet),
    uncommittedFiles: project.uncommittedFiles || [],
    notes: Array.from(noteSet),
    nextSteps: Array.from(nextStepMap.values()),
    testRuns,
    testFailures,
    debugSessions,
    manualLines,
    aiAssistedLines,
    aiFilesTotal,
    aiFilesReviewed,
  };
}

function renderMarkdown(summaries: ProjectSummary[], dateLabel: string): string {
  const lines: string[] = [`### Standup — ${dateLabel}`];
  for (const s of summaries) {
    const branchPart = s.branches.length > 0 ? ` (branch \`${s.branches.join(', ')}\`)` : '';
    lines.push('');
    lines.push(`**project: ${s.projectName}**${branchPart}`);
    lines.push(
      `- Worked ~${formatDuration(s.activeMs)} across ${s.sessions} ${s.sessions === 1 ? 'session' : 'sessions'} (+${s.linesAdded} −${s.linesRemoved} lines, ${s.filesTouched} ${s.filesTouched === 1 ? 'file' : 'files'})`
    );
    if (s.functions.length > 0) {
      lines.push(`- Edited: ${s.functions.join(', ')}`);
    }
    if (s.mainFiles.length > 0) {
      lines.push(`- Main files: ${s.mainFiles.join(', ')}`);
    }
    if (s.commits.length > 0) {
      lines.push(`- Commits: ${s.commits.map((c) => `"${c}"`).join(', ')}`);
    }
    if (s.uncommittedFiles.length > 0) {
      lines.push(`- Uncommitted in progress: ${formatUncommittedList(s.uncommittedFiles)}`);
    }
    if (s.notes.length > 0) {
      lines.push(`- Notes: ${s.notes.join('; ')}`);
    }
    const activitySummary = formatActivityLine(s);
    if (activitySummary) {
      lines.push(`- Activity: ${activitySummary}`);
    }
    if (s.aiAssistedLines > 0) {
      lines.push(
        `- Code split: +${s.manualLines} manual, +${s.aiAssistedLines} AI/assisted (reviewed ${s.aiFilesReviewed}/${s.aiFilesTotal} files)`
      );
    }
  }
  return lines.join('\n');
}

function renderPlain(summaries: ProjectSummary[], dateLabel: string): string {
  const lines: string[] = [`Standup — ${dateLabel}`];
  for (const s of summaries) {
    const branchPart = s.branches.length > 0 ? ` (branch ${s.branches.join(', ')})` : '';
    lines.push('');
    lines.push(`Project: ${s.projectName}${branchPart}`);
    lines.push(
      `- Worked ~${formatDuration(s.activeMs)} across ${s.sessions} ${s.sessions === 1 ? 'session' : 'sessions'} (+${s.linesAdded} -${s.linesRemoved} lines, ${s.filesTouched} ${s.filesTouched === 1 ? 'file' : 'files'})`
    );
    if (s.functions.length > 0) {
      lines.push(`- Edited: ${s.functions.join(', ')}`);
    }
    if (s.mainFiles.length > 0) {
      lines.push(`- Main files: ${s.mainFiles.join(', ')}`);
    }
    if (s.commits.length > 0) {
      lines.push(`- Commits: ${s.commits.map((c) => `"${c}"`).join(', ')}`);
    }
    if (s.uncommittedFiles.length > 0) {
      lines.push(`- Uncommitted in progress: ${formatUncommittedList(s.uncommittedFiles)}`);
    }
    if (s.notes.length > 0) {
      lines.push(`- Notes: ${s.notes.join('; ')}`);
    }
    const activitySummary = formatActivityLine(s);
    if (activitySummary) {
      lines.push(`- Activity: ${activitySummary}`);
    }
    if (s.aiAssistedLines > 0) {
      lines.push(
        `- Code split: +${s.manualLines} manual, +${s.aiAssistedLines} AI/assisted (reviewed ${s.aiFilesReviewed}/${s.aiFilesTotal} files)`
      );
    }
  }
  return lines.join('\n');
}

function renderSlack(summaries: ProjectSummary[], dateLabel: string): string {
  const lines: string[] = [`*Standup — ${dateLabel}*`];
  for (const s of summaries) {
    const branchPart = s.branches.length > 0 ? ` (branch \`${s.branches.join(', ')}\`)` : '';
    lines.push('');
    lines.push(`*project: ${s.projectName}*${branchPart}`);
    lines.push(
      `• Worked ~${formatDuration(s.activeMs)} across ${s.sessions} ${s.sessions === 1 ? 'session' : 'sessions'} (+${s.linesAdded} −${s.linesRemoved} lines, ${s.filesTouched} ${s.filesTouched === 1 ? 'file' : 'files'})`
    );
    if (s.functions.length > 0) {
      lines.push(`• Edited: ${s.functions.map((f) => `\`${f}\``).join(', ')}`);
    }
    if (s.mainFiles.length > 0) {
      lines.push(`• Main files: ${s.mainFiles.map((f) => `\`${f}\``).join(', ')}`);
    }
    if (s.commits.length > 0) {
      lines.push(`• Commits: ${s.commits.map((c) => `"${c}"`).join(', ')}`);
    }
    if (s.uncommittedFiles.length > 0) {
      lines.push(`• Uncommitted in progress: ${formatUncommittedList(s.uncommittedFiles)}`);
    }
    if (s.notes.length > 0) {
      lines.push(`• Notes: ${s.notes.join('; ')}`);
    }
    const activitySummary = formatActivityLine(s);
    if (activitySummary) {
      lines.push(`• Activity: ${activitySummary}`);
    }
    if (s.aiAssistedLines > 0) {
      lines.push(
        `• Code split: +${s.manualLines} manual, +${s.aiAssistedLines} AI/assisted (reviewed ${s.aiFilesReviewed}/${s.aiFilesTotal} files)`
      );
    }
  }
  return lines.join('\n');
}

function formatActivityLine(s: ProjectSummary): string | null {
  const parts: string[] = [];
  if (s.testRuns > 0) {
    const failPart = s.testFailures > 0 ? ` (${s.testFailures} failed)` : '';
    parts.push(`Ran tests ${s.testRuns}×${failPart}`);
  }
  if (s.debugSessions > 0) {
    parts.push(`${s.debugSessions} debug ${s.debugSessions === 1 ? 'session' : 'sessions'}`);
  }
  return parts.length > 0 ? parts.join(', ') : null;
}

function formatUncommittedList(files: string[]): string {
  const shown = files.slice(0, 5);
  const extra = files.length - shown.length;
  return extra > 0 ? `${shown.join(', ')} (+${extra} more)` : shown.join(', ');
}

function renderTemplate(template: string, s: ProjectSummary, dateLabel: string): string {
  const values: Record<string, string> = {
    date: dateLabel,
    project: s.projectName,
    branch: s.branches.join(', ') || 'none',
    files: s.mainFiles.join(', ') || 'none',
    functions: s.functions.join(', ') || 'none',
    commits: s.commits.map((c) => `"${c}"`).join(', ') || 'none',
    activeTime: formatDuration(s.activeMs),
    sessions: String(s.sessions),
    linesAdded: String(s.linesAdded),
    linesRemoved: String(s.linesRemoved),
    nextSteps: s.nextSteps.join('; ') || 'none',
    uncommitted: s.uncommittedFiles.join(', ') || 'none',
  };
  // Single pass with a function replacer: values containing "$&" or "{date}" are inserted verbatim.
  return template.replace(/\{(\w+)\}/g, (m, key: string) => (key in values ? values[key] : m));
}
