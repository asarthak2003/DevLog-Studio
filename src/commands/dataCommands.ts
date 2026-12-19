import * as vscode from 'vscode';
import { registerSafeCommand } from '../util/safe';
import { ActivityModel } from '../core/activityModel';
import {
  buildTimesheetRows,
  renderTimesheetCsv,
  renderTimesheetMarkdown,
  resolveRange,
  TimesheetGrouping,
  TimesheetRange,
  toHoursMinutes,
} from '../core/timesheet';
import { DayLog } from '../core/types';
import { getLocalDateString } from '../util/time';

const TIMESHEET_PREFS_KEY = 'devlogstudio.timesheetPrefs';
import { showWhatDoesDevLogStore, stopTrackingCurrentWorkspace } from '../features/privacy';
import { Store } from '../storage/store';
import { logger } from '../util/logger';

export interface DataCommandDeps {
  context: vscode.ExtensionContext;
  store: Store;
  activityModel: ActivityModel;
  workspaceId: string;
  workspaceName: string;
  folderPath: string;
  onAfterClear: () => void;
}

export function registerDataCommands(deps: DataCommandDeps): vscode.Disposable[] {
  const { context, store, activityModel, workspaceId, workspaceName, folderPath, onAfterClear } = deps;

  async function exportTimesheet(format: 'csv' | 'md'): Promise<void> {
    const last = context.globalState.get<{ range?: TimesheetRange; grouping?: TimesheetGrouping; round?: number }>(
      TIMESHEET_PREFS_KEY,
      {}
    );
    const markLast = <T extends { value: unknown }>(items: Array<T & vscode.QuickPickItem>, value: unknown) =>
      items.map((i) => (i.value === value ? { ...i, description: '(last used)' } : i));

    const range = await vscode.window.showQuickPick(
      markLast(
        [
          { label: 'This week', value: 'thisWeek' as TimesheetRange },
          { label: 'Last week', value: 'lastWeek' as TimesheetRange },
          { label: 'This month', value: 'thisMonth' as TimesheetRange },
          { label: 'Last month', value: 'lastMonth' as TimesheetRange },
          { label: 'Last 30 days', value: 'last30' as TimesheetRange },
          { label: 'All recorded history', value: 'all' as TimesheetRange },
        ],
        last.range
      ),
      { title: 'Timesheet: period (1/3)', placeHolder: 'Which period?' }
    );
    if (!range) return;

    const grouping = await vscode.window.showQuickPick(
      markLast(
        [
          { label: 'One row per day', value: 'day' as TimesheetGrouping },
          { label: 'One row per day and branch', detail: 'Useful when branches map to tickets', value: 'branch' as TimesheetGrouping },
        ],
        last.grouping
      ),
      { title: 'Timesheet: rows (2/3)' }
    );
    if (!grouping) return;

    const rounding = await vscode.window.showQuickPick(
      markLast(
        [
          { label: 'Exact time', value: 0 },
          { label: 'Round to nearest 6 min (0.1 h)', value: 6 },
          { label: 'Round to nearest 15 min', value: 15 },
          { label: 'Round to nearest 30 min', value: 30 },
        ],
        last.round
      ),
      { title: 'Timesheet: rounding (3/3)' }
    );
    if (!rounding) return;

    await context.globalState.update(TIMESHEET_PREFS_KEY, {
      range: range.value,
      grouping: grouping.value,
      round: rounding.value,
    });

    // Persist today's in-memory activity first so it is included.
    await store.flush();
    const today = getLocalDateString();
    const { from, to } = resolveRange(range.value, today);
    const dates = (await store.listDays(workspaceId)).filter((d) => d >= from && d <= to);
    const days: DayLog[] = [];
    for (const d of dates) {
      const log = await store.loadDay(workspaceId, d);
      if (log) days.push(log);
    }
    // If today's activity hasn't reached disk yet, use the in-memory copy.
    const snap = activityModel.getSnapshot();
    if (snap.date >= from && snap.date <= to && !dates.includes(snap.date) && Object.keys(snap.files).length > 0) {
      days.push(snap);
    }

    const rows = buildTimesheetRows(days, {
      project: workspaceName,
      grouping: grouping.value,
      roundToMinutes: rounding.value,
    });
    const content =
      format === 'csv'
        ? renderTimesheetCsv(rows, grouping.value)
        : renderTimesheetMarkdown(rows, grouping.value, {
            project: workspaceName,
            from,
            to,
            roundToMinutes: rounding.value,
          });

    const safeName = workspaceName.replace(/[^\w.-]+/g, '-');
    const suffix = range.value === 'all' ? 'all' : `${from}_to_${to}`;
    const targetUri = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.joinPath(
        vscode.workspace.workspaceFolders?.[0]?.uri || context.globalStorageUri,
        `timesheet-${safeName}-${suffix}.${format}`
      ),
      filters: format === 'csv' ? { 'CSV Files': ['csv'] } : { 'Markdown Files': ['md'] },
      saveLabel: 'Export Timesheet',
    });
    if (!targetUri) return;

    // UTF-8 BOM so Excel shows non-ASCII file and branch names correctly.
    const bytes = Buffer.from((format === 'csv' ? '﻿' : '') + content, 'utf-8');
    await vscode.workspace.fs.writeFile(targetUri, bytes);
    const total = rows.reduce((n, r) => n + r.activeMs, 0);
    const choice = await vscode.window.showInformationMessage(
      `DevLog Studio: Timesheet exported (${rows.length} row${rows.length === 1 ? '' : 's'}, ${toHoursMinutes(total)} h).`,
      'Open'
    );
    if (choice === 'Open') {
      await vscode.window.showTextDocument(targetUri);
    }
  }

  return [
    registerSafeCommand('devlogstudio.openDataFolder', async () => {
      await vscode.commands.executeCommand('revealFileInOS', store.getStorageUri());
    }),

    registerSafeCommand('devlogstudio.flushNow', async () => {
      await store.flush();
      vscode.window.showInformationMessage('DevLog Studio: Activity data flushed to disk.');
    }),

    registerSafeCommand('devlogstudio.exportData', async () => {
      const format = await vscode.window.showQuickPick(
        [
          { label: '$(table) CSV Timesheet', detail: 'Hours per day for Excel, Google Sheets or invoicing', value: 'csv' as const },
          { label: '$(markdown) Markdown Timesheet', detail: 'A readable table for reports, PRs or wikis', value: 'md' as const },
          { label: '$(json) Full Data Backup (JSON)', detail: 'Everything DevLog recorded for this workspace', value: 'json' as const },
        ],
        { title: 'DevLog Studio: Export', placeHolder: 'Choose an export format' }
      );
      if (!format) return;
      if (format.value !== 'json') {
        await exportTimesheet(format.value);
        return;
      }
      try {
        const exportPayload = await store.exportAll(workspaceId);
        const defaultUri = vscode.Uri.joinPath(
          vscode.workspace.workspaceFolders?.[0]?.uri || context.globalStorageUri,
          `devlog-export-${workspaceId}-${new Date().toISOString().slice(0, 10)}.json`
        );

        const targetUri = await vscode.window.showSaveDialog({
          defaultUri,
          filters: { 'JSON Files': ['json'] },
          saveLabel: 'Export DevLog Data',
        });

        if (targetUri) {
          const bytes = Buffer.from(JSON.stringify(exportPayload, null, 2), 'utf-8');
          await vscode.workspace.fs.writeFile(targetUri, bytes);
          vscode.window.showInformationMessage(`DevLog Studio: Exported successfully to ${targetUri.fsPath}`);
        }
      } catch (err) {
        logger.error('Failed to export DevLog Studio data', err);
        vscode.window.showErrorMessage('DevLog Studio: Export failed. Check logs for details.');
      }
    }),

    registerSafeCommand('devlogstudio.whatDoesDevLogStore', async () => {
      await showWhatDoesDevLogStore(store, workspaceId, workspaceName);
    }),

    registerSafeCommand('devlogstudio.stopTrackingWorkspace', async () => {
      await stopTrackingCurrentWorkspace(workspaceId, workspaceName, folderPath, activityModel, onAfterClear);
    }),

    registerSafeCommand('devlogstudio.changeStorageFolder', async () => {
      const picked = await vscode.window.showOpenDialog({
        canSelectFiles: false,
        canSelectFolders: true,
        canSelectMany: false,
        openLabel: 'Select DevLog Data Folder',
      });
      if (!picked || picked.length === 0) return;

      const targetUri = picked[0];
      const cleanupChoice = await vscode.window.showQuickPick(
        [
          { label: 'Copy data & remove old VS Code Cache folder', deleteOld: true },
          { label: 'Copy data & keep old folder as backup', deleteOld: false },
        ],
        { placeHolder: `Migrate DevLog data to "${targetUri.fsPath}"?` }
      );
      if (!cleanupChoice) return;

      try {
        await store.migrateToFolder(targetUri, cleanupChoice.deleteOld);
        await vscode.workspace
          .getConfiguration('devlogstudio')
          .update('storagePath', targetUri.fsPath, vscode.ConfigurationTarget.Global);
        onAfterClear();
        vscode.window.showInformationMessage(
          `DevLog Studio: Data migrated to "${targetUri.fsPath}".`
        );
      } catch (err) {
        logger.error('Failed to migrate storage folder', err);
        vscode.window.showErrorMessage('DevLog Studio: Failed to migrate storage folder. Check logs.');
      }
    }),

    registerSafeCommand('devlogstudio.clearData', async () => {
      const workspaces = await store.listWorkspaces();
      type WorkspaceClearPick = vscode.QuickPickItem & {
        action: 'today' | 'one' | 'all';
        targetId?: string;
        targetName?: string;
      };

      const items: WorkspaceClearPick[] = [
        {
          label: `$(calendar) Clear Today Only (${workspaceName})`,
          description: `[${workspaceId}]`,
          detail: 'Delete only today’s recorded activity for the current workspace',
          action: 'today',
          targetId: workspaceId,
          targetName: workspaceName,
        },
      ];
      if (!workspaces.some((w) => w.id === workspaceId)) {
        items.push({
          label: `$(folder) ${workspaceName} (current)`,
          description: `[${workspaceId}]`,
          detail: folderPath || '(no workspace path)',
          action: 'one',
          targetId: workspaceId,
          targetName: workspaceName,
        });
      }

      for (const ws of workspaces) {
        const isCurrent = ws.id === workspaceId;
        items.push({
          label: `$(folder) ${ws.name}${isCurrent ? ' (current)' : ''}`,
          description: `[${ws.id}]`,
          detail: ws.folderPath || '(no workspace path)',
          action: 'one',
          targetId: ws.id,
          targetName: ws.name,
        });
      }

      items.push({
        label: '$(trash) Clear ALL Workspaces Data',
        description: `${workspaces.length || 1} workspace(s)`,
        detail: 'Delete all locally stored DevLog history across every tracked project',
        action: 'all',
      });

      const picked = await vscode.window.showQuickPick(items, {
        placeHolder: 'Select a tracked workspace to clear (or clear all workspaces)',
        matchOnDescription: true,
        matchOnDetail: true,
      });
      if (!picked) return;

      if (picked.action === 'today') {
        const confirmation = await vscode.window.showWarningMessage(
          `Delete today's DevLog tracking data for "${workspaceName}"?`,
          { modal: true },
          'Clear Today'
        );
        if (confirmation !== 'Clear Today') return;

        await store.clearToday(workspaceId);
        activityModel.reset();
        onAfterClear();
        vscode.window.showInformationMessage(`DevLog Studio: Today's data for "${workspaceName}" cleared.`);
        logger.info(`Cleared today's storage data for workspace: ${workspaceId}`);
      } else if (picked.action === 'all') {
        const confirmation = await vscode.window.showWarningMessage(
          'Are you sure you want to delete ALL stored DevLog tracking history across every workspace?',
          { modal: true },
          'Clear All Data'
        );
        if (confirmation !== 'Clear All Data') return;

        await store.clearData();
        activityModel.reset();
        onAfterClear();
        vscode.window.showInformationMessage('DevLog Studio: All workspace data cleared.');
        logger.info('Cleared storage data for ALL workspaces.');
      } else if (picked.targetId) {
        const targetLabel = `${picked.targetName || picked.targetId} [${picked.targetId}]`;
        const confirmation = await vscode.window.showWarningMessage(
          `Are you sure you want to delete all stored DevLog tracking history for "${targetLabel}"?`,
          { modal: true },
          'Clear Data'
        );
        if (confirmation !== 'Clear Data') return;

        await store.clearData(picked.targetId);
        if (picked.targetId === workspaceId) {
          activityModel.reset();
        }
        onAfterClear();
        vscode.window.showInformationMessage(`DevLog Studio: Data for "${targetLabel}" cleared.`);
        logger.info(`Cleared storage data for workspace: ${picked.targetId} (${picked.targetName || ''})`);
      }
    }),

    // One palette entry for every privacy / storage action.
    registerSafeCommand('devlogstudio.privacyAndData', async () => {
      await runCommandMenu('Privacy & Data', [
        { label: '$(shield) What Does DevLog Store?', detail: 'See exactly which fields are saved and where', command: 'devlogstudio.whatDoesDevLogStore' },
        { label: '$(export) Export Data…', detail: 'Save all recorded history for this workspace to a file', command: 'devlogstudio.exportData' },
        { label: '$(folder-opened) Open Data Folder', detail: 'Reveal the storage folder in your file manager', command: 'devlogstudio.openDataFolder' },
        { label: '$(file-symlink-directory) Change Data Storage Folder…', detail: 'Move DevLog data to another folder or drive', command: 'devlogstudio.changeStorageFolder' },
        { label: '$(git-merge) Bring History from a Moved Folder…', detail: 'Merge the history of an old folder location into this workspace', command: 'devlogstudio.mergeWorkspaceHistory' },
        { label: '$(circle-slash) Stop Tracking This Workspace', detail: 'Never record activity in this workspace again', command: 'devlogstudio.stopTrackingWorkspace' },
        { label: '$(trash) Clear Workspace Data…', detail: 'Delete recorded history (asks to confirm)', command: 'devlogstudio.clearData' },
      ]);
    }),

    // Diagnostics, only offered in the palette when devlogstudio.developerMode is on.
    registerSafeCommand('devlogstudio.developerTools', async () => {
      await runCommandMenu('Developer Tools', [
        { label: '$(output) Show Log', detail: 'Open the DevLog Studio output channel', command: 'devlogstudio.showLog' },
        { label: '$(debug) Dump Activity Model to Log', detail: "Print today's in-memory model as a table", command: 'devlogstudio.dumpModel' },
        { label: '$(save) Flush Data to Disk Now', detail: 'Write pending activity immediately', command: 'devlogstudio.flushNow' },
        { label: '$(refresh) Refresh Timeline', detail: 'Force the Timeline view to reload', command: 'devlogstudio.refreshTimeline' },
      ]);
    }),

    registerSafeCommand('devlogstudio.getStarted', async () => {
      await vscode.commands.executeCommand(
        'workbench.action.openWalkthrough',
        `${context.extension.id}#devlogstudio.gettingStarted`,
        false
      );
    }),
  ];
}

interface CommandMenuItem extends vscode.QuickPickItem {
  command: string;
}

async function runCommandMenu(title: string, items: CommandMenuItem[]): Promise<void> {
  const picked = await vscode.window.showQuickPick(items, {
    title: `DevLog Studio: ${title}`,
    placeHolder: 'Choose an action',
    matchOnDetail: true,
  });
  if (picked) {
    await vscode.commands.executeCommand(picked.command);
  }
}
