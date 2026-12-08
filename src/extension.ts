import * as path from 'path';
import * as vscode from 'vscode';
import { ActivityModel } from './core/activityModel';
import { HeartbeatTracker } from './core/heartbeat';
import { IgnoreFilter } from './core/ignore';
import { AnySymbolLike, findSymbolLineByPath } from './core/symbolResolver';
import { WorkspaceInfo } from './core/types';
import { runGenerateStandup } from './features/standup';
import { runRetentionJob } from './storage/retention';
import { Store } from './storage/store';
import { EditorTracker } from './tracking/editorTracker';
import { GitTracker } from './tracking/gitTracker';
import { SymbolTracker } from './tracking/symbolTracker';
import { StatusBarController } from './ui/statusBar';
import { FileNode } from './ui/timelineNodes';
import { TimelineProvider } from './ui/timelineProvider';
import { UncommittedProvider } from './ui/uncommittedProvider';
import { logger } from './util/logger';
import { getWorkspaceId } from './util/paths';

let activityModel: ActivityModel | undefined;
let store: Store | undefined;

/**
 * Extension entry point: wiring and dependency injection only.
 * No business logic should reside in this file.
 */
export async function activate(context: vscode.ExtensionContext): Promise<void> {
  // 1. Initialize logging system
  logger.init(context);
  logger.info('DevLog Studio extension activating (Phase 3: Storage & Data Model)');

  // 2. Read configuration
  const config = vscode.workspace.getConfiguration('devlogstudio');
  const idleTimeoutMinutes = config.get<number>('idleTimeoutMinutes', 3);
  const sessionGapMinutes = config.get<number>('sessionGapMinutes', 30);
  const ignorePatterns = config.get<string[]>('ignore', []);
  const minTouchSeconds = config.get<number>('minTouchSeconds', 5);
  const retentionDays = config.get<number>('retentionDays', 90);

  // 3. Resolve workspace identity
  const primaryFolder = vscode.workspace.workspaceFolders?.[0];
  const folderUriString = primaryFolder?.uri.toString();
  const workspaceId = getWorkspaceId(folderUriString);
  const workspaceName = primaryFolder?.name || '(no workspace)';
  const folderPath = primaryFolder?.uri.fsPath || '';

  const workspaceInfo: WorkspaceInfo = {
    id: workspaceId,
    name: workspaceName,
    folderPath,
    lastSeen: Date.now(),
  };

  // 4. Initialize local storage engine
  const sessionId = vscode.env.sessionId;
  store = new Store(context.globalStorageUri, sessionId);
  context.subscriptions.push(store);

  await store.init(workspaceInfo);

  // 5. Initialize in-memory activity model and restore today's data if present
  activityModel = new ActivityModel(workspaceId);

  try {
    const existingToday = await store.loadToday(workspaceId);
    if (existingToday) {
      activityModel.restoreFromSnapshot(existingToday);
      logger.info(`Restored today's activity snapshot for ${workspaceName} (${Object.keys(existingToday.files).length} files)`);
    }
  } catch (err) {
    logger.warn('Failed to restore today activity snapshot on startup', err);
  }

  // Hook model snapshot to store write-behind flusher
  store.setPendingLogProvider(workspaceId, () => activityModel?.getSnapshot() || null);

  // 6. Initialize heartbeat and ignore filters
  const heartbeatTracker = new HeartbeatTracker({
    idleTimeoutMs: idleTimeoutMinutes * 60 * 1000,
    sessionGapMs: sessionGapMinutes * 60 * 1000,
  });

  const ignoreFilter = new IgnoreFilter(ignorePatterns);
  const showAllProjects = config.get<boolean>('showAllProjects', false);
  const showAllUncommitted = config.get<boolean>('uncommitted.showAll', false);
  const timelineGroupBy = config.get<'branch' | 'session'>('timeline.groupBy', 'branch');
  const symbolsEnabled = config.get<boolean>('symbols.enabled', true);
  const symbolsDebounceMs = config.get<number>('symbols.debounceMs', 1500);

  // 7. Initialize GitTracker, Timeline Sidebar TreeView, Uncommitted Work View & Status Bar
  let timelineProvider: TimelineProvider | undefined;
  let uncommittedProvider: UncommittedProvider | undefined;
  let statusBar: StatusBarController | undefined;

  const gitTracker = new GitTracker(activityModel, () => {
    store?.markDirty();
    timelineProvider?.scheduleRefresh();
    uncommittedProvider?.refresh();
    statusBar?.update(true);
  });
  context.subscriptions.push(gitTracker);

  timelineProvider = new TimelineProvider(store, workspaceId, folderPath, activityModel, gitTracker);
  timelineProvider.setShowAllProjects(showAllProjects);
  timelineProvider.setGroupBy(timelineGroupBy);
  const timelineView = vscode.window.createTreeView('devlogstudio.timeline', {
    treeDataProvider: timelineProvider,
    showCollapseAll: true,
  });
  context.subscriptions.push(timelineProvider, timelineView, timelineProvider.attachTreeView(timelineView));

  uncommittedProvider = new UncommittedProvider(gitTracker);
  uncommittedProvider.setShowAll(showAllUncommitted);
  const uncommittedView = vscode.window.createTreeView('devlogstudio.uncommitted', {
    treeDataProvider: uncommittedProvider,
    showCollapseAll: true,
  });
  context.subscriptions.push(uncommittedProvider, uncommittedView);

  statusBar = new StatusBarController(activityModel, gitTracker);
  context.subscriptions.push(statusBar);

  // Start Git integration asynchronously without blocking activation
  gitTracker.init().catch((err) => logger.warn('GitTracker init error', err));

  // 8. Initialize symbol tracker & editor tracking listeners
  const symbolTracker = new SymbolTracker(
    activityModel,
    { enabled: symbolsEnabled, debounceMs: symbolsDebounceMs },
    () => {
      store?.markDirty();
      timelineProvider.scheduleRefresh();
      statusBar?.update();
    }
  );
  context.subscriptions.push(symbolTracker);

  const editorTracker = new EditorTracker(
    activityModel,
    heartbeatTracker,
    ignoreFilter,
    () => {
      store?.markDirty();
      store?.flush().catch((err) => logger.warn('Immediate flush error', err));
      timelineProvider.scheduleRefresh();
      uncommittedProvider?.refresh();
      statusBar?.update();
    },
    symbolTracker,
    gitTracker
  );
  context.subscriptions.push(editorTracker);

  // 8. Register commands
  context.subscriptions.push(
    vscode.commands.registerCommand('devlogstudio.showLog', () => {
      logger.show();
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('devlogstudio.togglePause', () => {
      if (!activityModel) return;
      const isPaused = activityModel.setPaused(!activityModel.isTrackingPaused());
      timelineProvider.updateViewHeader();
      statusBar.update(true);
      const message = isPaused ? 'Tracking paused' : 'Tracking resumed';
      logger.info(`DevLog Studio: ${message}`);
      vscode.window.showInformationMessage(`DevLog Studio: ${message}`);
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('devlogstudio.dumpModel', () => {
      if (!activityModel) return;
      const dumpText = activityModel.formatDump(minTouchSeconds);
      logger.info('\n' + dumpText);
      logger.show();
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('devlogstudio.openDataFolder', async () => {
      if (!store) return;
      const uri = store.getStorageUri();
      await vscode.commands.executeCommand('revealFileInOS', uri);
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('devlogstudio.flushNow', async () => {
      if (!store) return;
      await store.flush();
      vscode.window.showInformationMessage('DevLog Studio: Activity data flushed to disk.');
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('devlogstudio.exportData', async () => {
      if (!store) return;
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
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('devlogstudio.clearData', async () => {
      if (!store || !activityModel) return;

      const workspaces = await store.listWorkspaces();
      type WorkspaceClearPick = vscode.QuickPickItem & {
        action: 'one' | 'all';
        targetId?: string;
        targetName?: string;
      };

      const items: WorkspaceClearPick[] = [];

      // Ensure current workspace is represented even if index.json didn't have it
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

      if (picked.action === 'all') {
        const confirmation = await vscode.window.showWarningMessage(
          'Are you sure you want to delete ALL stored DevLog tracking history across every workspace?',
          { modal: true },
          'Clear All Data'
        );
        if (confirmation !== 'Clear All Data') return;

        await store.clearData();
        activityModel.reset();
        timelineProvider.refreshNow();
        statusBar.update(true);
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
        timelineProvider.refreshNow();
        statusBar.update(true);
        vscode.window.showInformationMessage(`DevLog Studio: Data for "${targetLabel}" cleared.`);
        logger.info(`Cleared storage data for workspace: ${picked.targetId} (${picked.targetName || ''})`);
      }
    })
  );

  // 9. Register Timeline, Standup & Context Menu commands
  context.subscriptions.push(
    vscode.commands.registerCommand('devlogstudio.openTimeline', async () => {
      await vscode.commands.executeCommand('workbench.view.extension.devlogstudio');
    }),
    vscode.commands.registerCommand('devlogstudio.generateStandup', async () => {
      if (!store || !activityModel) return;
      await runGenerateStandup(context, store, activityModel, workspaceId, workspaceName, gitTracker);
    }),
    vscode.commands.registerCommand('devlogstudio.refreshTimeline', () => {
      timelineProvider.refreshNow();
    }),
    vscode.commands.registerCommand('devlogstudio.toggleShowAllProjects', async () => {
      const next = !timelineProvider.isShowingAllProjects();
      timelineProvider.setShowAllProjects(next);
      await vscode.workspace
        .getConfiguration('devlogstudio')
        .update('showAllProjects', next, vscode.ConfigurationTarget.Global);
    }),
    vscode.commands.registerCommand('devlogstudio.toggleShowAllUncommitted', async () => {
      if (!uncommittedProvider) return;
      const next = !uncommittedProvider.isShowingAll();
      uncommittedProvider.setShowAll(next);
      await vscode.workspace
        .getConfiguration('devlogstudio')
        .update('uncommitted.showAll', next, vscode.ConfigurationTarget.Global);
      vscode.window.showInformationMessage(
        `DevLog Studio: Uncommitted Work showing ${next ? 'all uncommitted files' : 'touched files only'}.`
      );
    }),
    vscode.commands.registerCommand('devlogstudio.copyRelativePath', async (node?: FileNode) => {
      if (!node || node.kind !== 'file') return;
      await vscode.env.clipboard.writeText(node.relativePath);
      vscode.window.showInformationMessage(`Copied: ${node.relativePath}`);
    }),
    vscode.commands.registerCommand('devlogstudio.revealInExplorer', async (node?: FileNode) => {
      if (!node || node.kind !== 'file' || !node.folderPath) return;
      const uri = vscode.Uri.file(path.join(node.folderPath, node.relativePath));
      await vscode.commands.executeCommand('revealInExplorer', uri);
    }),
    vscode.commands.registerCommand('devlogstudio.openDeletedFileNotice', (relativePath?: string) => {
      vscode.window.showInformationMessage(
        `DevLog Studio: "${relativePath || 'This file'}" no longer exists on disk.`
      );
    }),
    vscode.commands.registerCommand(
      'devlogstudio.openSymbol',
      async (uri?: vscode.Uri, symbolPath?: string, fallbackLine = 0) => {
        if (!uri) return;
        try {
          const doc = await vscode.workspace.openTextDocument(uri);
          let targetLine = Math.max(0, fallbackLine);
          if (symbolPath) {
            try {
              const symbols = await vscode.commands.executeCommand<AnySymbolLike[] | undefined>(
                'vscode.executeDocumentSymbolProvider',
                uri
              );
              const resolvedLine = findSymbolLineByPath(symbols, symbolPath);
              if (resolvedLine !== null) {
                targetLine = resolvedLine;
              }
            } catch {
              // Fall back to lastKnownLine
            }
          }
          const clamped = Math.min(targetLine, Math.max(0, doc.lineCount - 1));
          const pos = new vscode.Position(clamped, 0);
          await vscode.window.showTextDocument(doc, {
            selection: new vscode.Range(pos, pos),
            preview: false,
          });
        } catch (err) {
          logger.warn('Failed to open symbol location', err);
        }
      }
    ),
    vscode.commands.registerCommand('devlogstudio.ignoreFile', async (node?: FileNode) => {
      if (!node || node.kind !== 'file') return;
      await addIgnorePattern(node.relativePath.replace(/\\/g, '/'), ignoreFilter, timelineProvider);
    }),
    vscode.commands.registerCommand('devlogstudio.ignoreFolder', async (node?: FileNode) => {
      if (!node || node.kind !== 'file') return;
      const dir = path.posix.dirname(node.relativePath.replace(/\\/g, '/'));
      if (!dir || dir === '.') {
        vscode.window.showInformationMessage('DevLog Studio: File is at workspace root; use "Ignore This File" instead.');
        return;
      }
      await addIgnorePattern(`${dir}/**`, ignoreFilter, timelineProvider);
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      const updated = vscode.workspace.getConfiguration('devlogstudio');
      if (e.affectsConfiguration('devlogstudio.ignore')) {
        ignoreFilter.updatePatterns(updated.get<string[]>('ignore', []));
        timelineProvider.refreshNow();
      }
      if (e.affectsConfiguration('devlogstudio.showAllProjects')) {
        timelineProvider.setShowAllProjects(updated.get<boolean>('showAllProjects', false));
      }
      if (e.affectsConfiguration('devlogstudio.timeline.groupBy')) {
        timelineProvider.setGroupBy(updated.get<'branch' | 'session'>('timeline.groupBy', 'branch'));
      }
      if (e.affectsConfiguration('devlogstudio.uncommitted.showAll')) {
        uncommittedProvider?.setShowAll(updated.get<boolean>('uncommitted.showAll', false));
      }
    })
  );

  // 10. Low-priority retention background task
  setTimeout(() => {
    if (store) {
      runRetentionJob(store, workspaceId, retentionDays).catch((err) => {
        logger.warn('Retention task error', err);
      });
    }
  }, 6000);

  logger.info(`DevLog Studio extension activated successfully for workspace: ${workspaceName} [${workspaceId}]`);
}

/**
 * Clean up extension resources on deactivation.
 * Flushes pending dirty logs before extension shutdown.
 */
export async function deactivate(): Promise<void> {
  logger.info('DevLog Studio extension deactivating (flushing pending writes)...');
  if (store) {
    try {
      await store.flush();
    } catch (err) {
      logger.warn('Failed to flush storage on deactivation', err);
    }
  }
}

async function addIgnorePattern(
  pattern: string,
  ignoreFilter: IgnoreFilter,
  timelineProvider: TimelineProvider
): Promise<void> {
  const targetPick = await vscode.window.showQuickPick(
    [
      { label: 'Workspace Settings', target: vscode.ConfigurationTarget.Workspace },
      { label: 'User (Global) Settings', target: vscode.ConfigurationTarget.Global },
    ],
    { placeHolder: `Where should "${pattern}" be ignored?` }
  );
  if (!targetPick) return;

  const config = vscode.workspace.getConfiguration('devlogstudio');
  const current = config.get<string[]>('ignore', []);
  if (!current.includes(pattern)) {
    const next = [...current, pattern];
    await config.update('ignore', next, targetPick.target);
    ignoreFilter.updatePatterns(next);
    timelineProvider.refreshNow();
    vscode.window.showInformationMessage(`DevLog Studio: Ignored "${pattern}".`);
  }
}
