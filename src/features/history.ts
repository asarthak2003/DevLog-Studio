import * as path from 'path';
import * as vscode from 'vscode';
import { ActivityModel } from '../core/activityModel';
import { buildHistoryIndex, formatAgo, HistoryEntry, HistoryKind } from '../core/historyIndex';
import { DayLog } from '../core/types';
import { Store } from '../storage/store';
import { formatDuration, getLocalDateString } from '../util/time';

/**
 * Loads every recorded day for a workspace (optionally limited to [from, to]), using the
 * live in-memory model for today so unsaved activity is included.
 */
export async function loadWorkspaceDays(
  store: Store,
  activityModel: ActivityModel,
  workspaceId: string,
  from = '0000-01-01',
  to = '9999-12-31'
): Promise<DayLog[]> {
  const today = getLocalDateString();
  const dates = (await store.listDays(workspaceId)).filter((d) => d >= from && d <= to);
  const days: DayLog[] = [];
  for (const d of dates) {
    if (d === today && activityModel.getWorkspaceId() === workspaceId) continue; // use live copy below
    const log = await store.loadDay(workspaceId, d);
    if (log) days.push(log);
  }
  const snap = activityModel.getSnapshot();
  if (
    activityModel.getWorkspaceId() === workspaceId &&
    snap.date >= from &&
    snap.date <= to &&
    (snap.sessions.length > 0 || Object.keys(snap.files).length > 0)
  ) {
    days.push(snap);
  }
  return days.sort((a, b) => a.date.localeCompare(b.date));
}

const KIND_ICON: Record<HistoryKind, string> = {
  file: '$(file)',
  symbol: '$(symbol-method)',
  branch: '$(git-branch)',
  note: '$(note)',
};

type HistoryItem = vscode.QuickPickItem & { entry?: HistoryEntry };

/** "When did I last touch X?" — searchable list of files, symbols, branches and notes. */
export async function runSearchHistory(
  store: Store,
  activityModel: ActivityModel,
  workspaceId: string,
  folderPath: string
): Promise<void> {
  const days = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Window, title: 'DevLog Studio: Loading history…' },
    () => loadWorkspaceDays(store, activityModel, workspaceId)
  );
  const entries = buildHistoryIndex(days);
  if (entries.length === 0) {
    vscode.window.showInformationMessage('DevLog Studio: No history recorded for this workspace yet.');
    return;
  }

  const now = Date.now();
  const sections: Array<[HistoryKind, string]> = [
    ['file', 'Files'],
    ['symbol', 'Functions & classes'],
    ['branch', 'Branches'],
    ['note', 'Notes'],
  ];
  const items: HistoryItem[] = [];
  for (const [kind, title] of sections) {
    const group = entries.filter((e) => e.kind === kind);
    if (group.length === 0) continue;
    items.push({ label: title, kind: vscode.QuickPickItemKind.Separator });
    for (const e of group) {
      items.push({
        label: `${KIND_ICON[kind]} ${kind === 'file' ? path.basename(e.label) : e.label}`,
        description: kind === 'file' ? path.dirname(e.label) : e.file || '',
        detail: describeEntry(e, now),
        entry: e,
      });
    }
  }

  const picked = await vscode.window.showQuickPick(items, {
    title: 'DevLog Studio: When did I last touch…?',
    placeHolder: 'Type a file, function, branch or note',
    matchOnDescription: true,
    matchOnDetail: false,
  });
  const entry = picked?.entry;
  if (!entry) return;

  if (entry.kind === 'branch') {
    await vscode.commands.executeCommand('devlogstudio.summarizeBranch', entry.key);
    return;
  }
  if (entry.file) {
    const uri = vscode.Uri.file(folderPath ? path.join(folderPath, entry.file) : entry.file);
    try {
      const doc = await vscode.workspace.openTextDocument(uri);
      const line = Math.min(Math.max(0, entry.line ?? 0), Math.max(0, doc.lineCount - 1));
      const pos = new vscode.Position(line, 0);
      await vscode.window.showTextDocument(doc, { selection: new vscode.Range(pos, pos) });
    } catch {
      vscode.window.showWarningMessage(`DevLog Studio: "${entry.file}" no longer exists (last touched ${formatAgo(entry.lastTouch, now)}).`);
    }
  }
}

function describeEntry(e: HistoryEntry, now: number): string {
  const last = new Date(e.lastTouch);
  const when = `Last ${formatAgo(e.lastTouch, now)} (${last.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })})`;
  const parts = [when];
  if (e.kind !== 'note') parts.push(`${e.dates.length} day${e.dates.length === 1 ? '' : 's'}`);
  if (e.activeMs > 0) parts.push(formatDuration(e.activeMs));
  if (e.edits > 0) parts.push(`${e.edits} edits`);
  if (e.commits > 0) parts.push(`${e.commits} commit${e.commits === 1 ? '' : 's'}`);
  if (e.dates.length > 1 && e.kind !== 'note') parts.push(`first ${e.dates[e.dates.length - 1]}`);
  return parts.join(' · ');
}
