import * as vscode from 'vscode';
import { ActivityModel } from '../core/activityModel';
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

  return [
    vscode.commands.registerCommand('devlogstudio.openDataFolder', async () => {
      await vscode.commands.executeCommand('revealFileInOS', store.getStorageUri());
    }),

    vscode.commands.registerCommand('devlogstudio.flushNow', async () => {
      await store.flush();
      vscode.window.showInformationMessage('DevLog Studio: Activity data flushed to disk.');
    }),

    vscode.commands.registerCommand('devlogstudio.exportData', async () => {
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

    vscode.commands.registerCommand('devlogstudio.whatDoesDevLogStore', async () => {
      await showWhatDoesDevLogStore(store, workspaceId, workspaceName);
    }),

    vscode.commands.registerCommand('devlogstudio.stopTrackingWorkspace', async () => {
      await stopTrackingCurrentWorkspace(workspaceId, workspaceName, folderPath, activityModel, onAfterClear);
    }),

    vscode.commands.registerCommand('devlogstudio.changeStorageFolder', async () => {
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

    vscode.commands.registerCommand('devlogstudio.clearData', async () => {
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
  ];
}
