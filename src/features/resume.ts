import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { ActivityModel } from '../core/activityModel';
import { DayLog, FileStats, Session } from '../core/types';
import { Store } from '../storage/store';
import { GitTracker } from '../tracking/gitTracker';
import { formatDuration, getLocalDateString } from '../util/time';

const STARTUP_PROMPT_KEY = 'devlogstudio.lastResumePromptDate';
const MIN_IDLE_FOR_PROMPT_MS = 60 * 60 * 1000; // 1 hour

export interface ResumeCandidate {
  dayLog: DayLog;
  session: Session;
  files: Array<{ relativePath: string; stats: FileStats }>;
}

/**
 * Pure selector: picks the most recent session with tracked files across recent DayLogs,
 * preferring a session on `preferredBranch` when available.
 */
export function selectResumeSession(
  logs: DayLog[],
  preferredBranch?: string
): ResumeCandidate | null {
  const candidates: ResumeCandidate[] = [];

  for (const log of logs) {
    const sortedSessions = [...log.sessions].sort((a, b) => b.end - a.end);
    for (const session of sortedSessions) {
      const fileEntries: Array<{ relativePath: string; stats: FileStats }> = [];
      if (session.files && session.files.length > 0) {
        for (const rel of session.files) {
          const stats = log.files[rel];
          if (stats) fileEntries.push({ relativePath: rel, stats });
        }
      } else {
        for (const [rel, stats] of Object.entries(log.files)) {
          if (stats.lastTouch >= session.start && stats.firstTouch <= session.end) {
            fileEntries.push({ relativePath: rel, stats });
          }
        }
      }

      if (fileEntries.length > 0) {
        fileEntries.sort((a, b) => b.stats.lastTouch - a.stats.lastTouch);
        candidates.push({ dayLog: log, session, files: fileEntries });
      }
    }
  }

  if (candidates.length === 0) return null;

  if (preferredBranch && preferredBranch !== '(no git)') {
    const branchMatch = candidates.find((c) => c.session.branch === preferredBranch);
    if (branchMatch) return branchMatch;
  }

  return candidates[0];
}

async function loadRecentLogs(
  store: Store,
  activityModel: ActivityModel,
  workspaceId: string
): Promise<DayLog[]> {
  const todayStr = getLocalDateString();
  const days = await store.listDays(workspaceId);
  const recentDates = days.slice(0, 7);
  const logs: DayLog[] = [];

  const snap = activityModel.getSnapshot();
  if (snap.sessions.length > 0 || Object.keys(snap.files).length > 0) {
    logs.push(snap);
  }

  for (const date of recentDates) {
    if (date === todayStr && logs.length > 0) continue;
    const loaded = await store.loadDay(workspaceId, date);
    if (loaded) logs.push(loaded);
  }

  logs.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  return logs;
}

/**
 * Interactive "Resume Last Session" workflow.
 */
export async function runResumeLastSession(
  store: Store,
  activityModel: ActivityModel,
  gitTracker: GitTracker | undefined,
  workspaceId: string,
  folderPath: string
): Promise<void> {
  const logs = await loadRecentLogs(store, activityModel, workspaceId);
  const currentBranch = gitTracker?.getCurrentBranch();
  const candidate = selectResumeSession(logs, currentBranch);

  if (!candidate) {
    vscode.window.showInformationMessage('DevLog Studio: No previous session with files found to resume.');
    return;
  }

  // Optional branch mismatch prompt (never switches automatically)
  if (
    candidate.session.branch &&
    candidate.session.branch !== '(no git)' &&
    currentBranch &&
    currentBranch !== '(no git)' &&
    candidate.session.branch !== currentBranch
  ) {
    const choice = await vscode.window.showInformationMessage(
      `This session was on branch "${candidate.session.branch}" (currently on "${currentBranch}"). Switch branch first?`,
      'Switch Branch',
      'Continue Without Switching'
    );
    if (!choice) return;
    if (choice === 'Switch Branch') {
      try {
        await vscode.commands.executeCommand('git.checkout', candidate.session.branch);
      } catch {
        vscode.window.showWarningMessage(`DevLog Studio: Could not switch to "${candidate.session.branch}".`);
      }
    }
  }

  const now = Date.now();
  const quickPickItems = candidate.files.map((item, idx) => {
    const ago = formatDuration(Math.max(0, now - item.stats.lastTouch));
    const lineNum = (item.stats.lastCursor?.line ?? 0) + 1;
    const isTopEdited = idx < 5 && (item.stats.editCount > 0 || idx < 3);
    return {
      label: item.relativePath,
      description: `edited ${ago} ago · line ${lineNum}`,
      picked: isTopEdited,
      file: item,
    };
  });

  const selected = await vscode.window.showQuickPick(quickPickItems, {
    canPickMany: true,
    placeHolder: 'Select files to reopen from your last session',
  });
  if (!selected || selected.length === 0) return;

  let missingCount = 0;
  const toOpen: Array<{ uri: vscode.Uri; line: number; char: number }> = [];

  for (const pick of selected) {
    const fullPath = folderPath ? path.join(folderPath, pick.file.relativePath) : pick.file.relativePath;
    if (!fs.existsSync(fullPath)) {
      missingCount += 1;
      continue;
    }
    toOpen.push({
      uri: vscode.Uri.file(fullPath),
      line: pick.file.stats.lastCursor?.line ?? 0,
      char: pick.file.stats.lastCursor?.character ?? 0,
    });
  }

  for (let i = 0; i < toOpen.length; i++) {
    const target = toOpen[i];
    const doc = await vscode.workspace.openTextDocument(target.uri);
    const clampedLine = Math.max(0, Math.min(target.line, Math.max(0, doc.lineCount - 1)));
    const clampedChar = Math.max(0, target.char);
    const pos = new vscode.Position(clampedLine, clampedChar);
    const selection = new vscode.Range(pos, pos);

    const editor = await vscode.window.showTextDocument(doc, {
      selection,
      preview: false,
      preserveFocus: i < toOpen.length - 1,
    });
    editor.revealRange(selection, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
  }

  const openNextSteps = activityModel.getOpenNextStepsCount();
  const statusParts: string[] = [];
  if (toOpen.length > 0) statusParts.push(`Resumed ${toOpen.length} ${toOpen.length === 1 ? 'file' : 'files'}`);
  if (missingCount > 0) statusParts.push(`${missingCount} ${missingCount === 1 ? 'file' : 'files'} no longer exist`);
  if (openNextSteps > 0) statusParts.push(`${openNextSteps} next ${openNextSteps === 1 ? 'step' : 'steps'} pending`);

  if (statusParts.length > 0) {
    vscode.window.showInformationMessage(`DevLog Studio: ${statusParts.join(' · ')}.`);
  }
}

/**
 * Optional once-per-day startup prompt when returning after >= 1 hour.
 */
export async function maybePromptResumeOnStartup(
  context: vscode.ExtensionContext,
  store: Store,
  activityModel: ActivityModel,
  gitTracker: GitTracker | undefined,
  workspaceId: string,
  folderPath: string
): Promise<void> {
  const mode = vscode.workspace
    .getConfiguration('devlogstudio')
    .get<'always' | 'once' | 'never' | boolean>('resume.promptOnStartup', 'once');
  if (mode === 'never' || mode === false) return;

  const todayStr = getLocalDateString();
  if (mode === 'once' || mode === true) {
    const lastPrompted = context.workspaceState.get<string>(STARTUP_PROMPT_KEY);
    if (lastPrompted === todayStr) return;
  }

  const logs = await loadRecentLogs(store, activityModel, workspaceId);
  const candidate = selectResumeSession(logs, gitTracker?.getCurrentBranch());
  if (!candidate) return;

  const elapsed = Date.now() - candidate.session.end;
  if (mode !== 'always' && elapsed < MIN_IDLE_FOR_PROMPT_MS) return;

  await context.workspaceState.update(STARTUP_PROMPT_KEY, todayStr);
  const choice = await vscode.window.showInformationMessage(
    'DevLog Studio: Resume where you left off?',
    'Resume',
    'Not now'
  );
  if (choice === 'Resume') {
    await runResumeLastSession(store, activityModel, gitTracker, workspaceId, folderPath);
  }
}
