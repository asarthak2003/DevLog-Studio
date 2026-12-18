import * as path from 'path';
import * as vscode from 'vscode';
import { registerDataCommands } from './commands/dataCommands';
import { registerNoteCommands } from './commands/noteCommands';
import { ActivityModel } from './core/activityModel';
import { HeartbeatTracker } from './core/heartbeat';
import { IgnoreFilter } from './core/ignore';
import { AnySymbolLike, findSymbolLineByPath } from './core/symbolResolver';
import { DayLog, WorkspaceInfo } from './core/types';
import { isWorkspaceIgnored } from './features/privacy';
import { maybePromptResumeOnStartup, runResumeLastSession } from './features/resume';
import { runGenerateStandup } from './features/standup';
import { runRetentionJob } from './storage/retention';
import { Store } from './storage/store';
import { DebugTaskTracker } from './tracking/debugTaskTracker';
import { EditorTracker } from './tracking/editorTracker';
import { GitTracker } from './tracking/gitTracker';
import { SymbolTracker } from './tracking/symbolTracker';
import { TerminalTracker } from './tracking/terminalTracker';
import { NotesDecorations } from './ui/notesDecorations';
import { NotesProvider } from './ui/notesProvider';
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
  const extVersion = (context.extension.packageJSON as { version?: string })?.version || '0.0.0';
  logger.info(`DevLog Studio v${extVersion} activating...`);

  // 2. Read configuration
  const config = vscode.workspace.getConfiguration('devlogstudio');
  const idleTimeoutMinutes = config.get<number>('idleTimeoutMinutes', 3);
  const sessionGapMinutes = config.get<number>('sessionGapMinutes', 30);
  const ignorePatterns = config.get<string[]>('ignore', []);
  const minTouchSeconds = config.get<number>('minTouchSeconds', 5);
  const retentionDays = config.get<number>('retentionDays', 90);
  const customStoragePath = config.get<string>('storagePath', '');
  const compressAfterDays = config.get<number>('storage.compressAfterDays', 1);
  const showAllProjects = config.get<boolean>('showAllProjects', false);
  const showAllUncommitted = config.get<boolean>('uncommitted.showAll', false);
  const timelineGroupBy = config.get<'branch' | 'session'>('timeline.groupBy', 'branch');
  const symbolsEnabled = config.get<boolean>('symbols.enabled', true);
  const symbolsDebounceMs = config.get<number>('symbols.debounceMs', 1500);

  const ignoredWorkspaces = config.get<string[]>('ignoreWorkspaces', []);

  // 3. Resolve workspace identity
  const primaryFolder = vscode.workspace.workspaceFolders?.[0];
  const folderUriString = primaryFolder?.uri.toString();
  const workspaceId = getWorkspaceId(folderUriString);
  const workspaceName = primaryFolder?.name || '(no workspace)';
  const folderPath = primaryFolder?.uri.fsPath || '';

  const workspaceIgnored = isWorkspaceIgnored(workspaceId, folderPath, ignoredWorkspaces);

  const workspaceInfo: WorkspaceInfo = {
    id: workspaceId,
    name: workspaceName,
    folderPath,
    lastSeen: Date.now(),
  };

  // 4. Initialize local storage engine
  store = new Store(context.globalStorageUri, vscode.env.sessionId, customStoragePath);
  context.subscriptions.push(store);
  await store.init(workspaceInfo);

  // 5. Initialize in-memory activity model and restore today's data + carried-over open notes
  activityModel = new ActivityModel(workspaceId);
  if (workspaceIgnored) {
    activityModel.setPaused(true);
    logger.info(`Workspace "${workspaceName}" [${workspaceId}] is excluded via devlogstudio.ignoreWorkspaces.`);
  }
  try {
    const existingToday = await store.loadToday(workspaceId);
    if (existingToday) {
      activityModel.restoreFromSnapshot(existingToday);
      logger.info(
        `Restored today's activity snapshot for ${workspaceName} (${Object.keys(existingToday.files).length} files)`
      );
    }
    const carriedNotes = await store.loadOpenNotesFromRecentDays(workspaceId);
    if (carriedNotes.length > 0) {
      activityModel.mergeCarriedNotes(carriedNotes);
      logger.info(`Carried over ${carriedNotes.length} open note(s) from prior days`);
    }
  } catch (err) {
    logger.warn('Failed to restore activity snapshot on startup', err);
  }

  store.setPendingLogProvider(workspaceId, () => activityModel?.getSnapshot() || null);

  // 6. Initialize heartbeat and ignore filters
  const heartbeatTracker = new HeartbeatTracker({
    idleTimeoutMs: idleTimeoutMinutes * 60 * 1000,
    sessionGapMs: sessionGapMinutes * 60 * 1000,
  });
  const ignoreFilter = new IgnoreFilter(ignorePatterns);

  // 7. Initialize GitTracker, Views & Status Bar
  const gitTracker = new GitTracker(activityModel, () => {
    store?.markDirty();
    timelineProvider.scheduleRefresh();
    uncommittedProvider.refresh();
    statusBar.update(true);
  });
  context.subscriptions.push(gitTracker);

  const timelineProvider = new TimelineProvider(store, workspaceId, folderPath, activityModel, gitTracker);
  timelineProvider.setShowAllProjects(showAllProjects);
  timelineProvider.setGroupBy(timelineGroupBy);
  const timelineView = vscode.window.createTreeView('devlogstudio.timeline', {
    treeDataProvider: timelineProvider,
    showCollapseAll: true,
  });
  context.subscriptions.push(timelineProvider, timelineView, timelineProvider.attachTreeView(timelineView));

  const uncommittedProvider = new UncommittedProvider(gitTracker);
  uncommittedProvider.setShowAll(showAllUncommitted);
  const uncommittedView = vscode.window.createTreeView('devlogstudio.uncommitted', {
    treeDataProvider: uncommittedProvider,
    showCollapseAll: true,
  });
  context.subscriptions.push(uncommittedProvider, uncommittedView);

  const statusBar = new StatusBarController(activityModel, gitTracker);
  context.subscriptions.push(statusBar);

  const notesProvider = new NotesProvider(activityModel, folderPath);
  const notesView = vscode.window.createTreeView('devlogstudio.notes', {
    treeDataProvider: notesProvider,
  });
  const notesDecorations = new NotesDecorations(context, activityModel, () => {
    store?.markDirty();
    notesProvider.refresh();
    statusBar.update();
  });
  context.subscriptions.push(notesProvider, notesView, notesDecorations);

  gitTracker.init().catch((err) => logger.warn('GitTracker init error', err));

  // 8. Initialize symbol tracker & editor tracking listeners
  const symbolTracker = new SymbolTracker(
    activityModel,
    { enabled: symbolsEnabled, debounceMs: symbolsDebounceMs },
    () => {
      store?.markDirty();
      timelineProvider.scheduleRefresh();
      statusBar.update();
    }
  );
  context.subscriptions.push(symbolTracker);

  const editorTracker = new EditorTracker(
    activityModel,
    heartbeatTracker,
    ignoreFilter,
    (rolloverSnapshot?: DayLog) => {
      if (rolloverSnapshot && store) {
        store.save(workspaceId, rolloverSnapshot.date, rolloverSnapshot).catch((err) =>
          logger.warn('Rollover flush error', err)
        );
      }
      store?.markDirty();
      store?.flush().catch((err) => logger.warn('Immediate flush error', err));
      timelineProvider.scheduleRefresh();
      uncommittedProvider.refresh();
      statusBar.update();
    },
    symbolTracker,
    gitTracker,
    () => {
      notesProvider.refresh();
      notesDecorations.refreshAllVisibleEditors();
      timelineProvider.scheduleRefresh();
    }
  );
  context.subscriptions.push(editorTracker);

  const terminalTracker = new TerminalTracker(context, activityModel, () => {
    store?.markDirty();
    timelineProvider.scheduleRefresh();
  });
  const debugTaskTracker = new DebugTaskTracker(activityModel, () => {
    store?.markDirty();
    timelineProvider.scheduleRefresh();
  });
  context.subscriptions.push(terminalTracker, debugTaskTracker);

  // 9. Register commands
  context.subscriptions.push(
    ...registerDataCommands({
      context,
      store,
      activityModel,
      workspaceId,
      workspaceName,
      folderPath,
      onAfterClear: () => {
        timelineProvider.refreshNow();
        notesProvider.refresh();
        notesDecorations.refreshAllVisibleEditors();
        statusBar.update(true);
      },
    }),
    ...registerNoteCommands({
      activityModel,
      gitTracker,
      notesProvider,
      notesDecorations,
      statusBar,
      folderPath,
      markDirty: () => store?.markDirty(),
    }),
    vscode.commands.registerCommand('devlogstudio.showLog', () => logger.show()),
    vscode.commands.registerCommand('devlogstudio.togglePause', () => {
      if (!activityModel) return;
      const isPaused = activityModel.setPaused(!activityModel.isTrackingPaused());
      timelineProvider.updateViewHeader();
      statusBar.update(true);
      const message = isPaused ? 'Tracking paused' : 'Tracking resumed';
      logger.info(`DevLog Studio: ${message}`);
      vscode.window.showInformationMessage(`DevLog Studio: ${message}`);
    }),
    vscode.commands.registerCommand('devlogstudio.dumpModel', () => {
      if (!activityModel) return;
      logger.info('\n' + activityModel.formatDump(minTouchSeconds));
      logger.show();
    }),
    vscode.commands.registerCommand('devlogstudio.openTimeline', async () => {
      await vscode.commands.executeCommand('workbench.view.extension.devlogstudio');
    }),
    vscode.commands.registerCommand('devlogstudio.generateStandup', async () => {
      if (!store || !activityModel) return;
      await runGenerateStandup(context, store, activityModel, workspaceId, workspaceName, gitTracker);
    }),
    vscode.commands.registerCommand('devlogstudio.resumeLastSession', async () => {
      if (!store || !activityModel) return;
      await runResumeLastSession(store, activityModel, gitTracker, workspaceId, folderPath);
    }),
    vscode.commands.registerCommand('devlogstudio.refreshTimeline', () => timelineProvider.refreshNow()),
    vscode.commands.registerCommand('devlogstudio.toggleShowAllProjects', async () => {
      const next = !timelineProvider.isShowingAllProjects();
      timelineProvider.setShowAllProjects(next);
      await vscode.workspace
        .getConfiguration('devlogstudio')
        .update('showAllProjects', next, vscode.ConfigurationTarget.Global);
    }),
    vscode.commands.registerCommand('devlogstudio.toggleShowAllUncommitted', async () => {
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
              if (resolvedLine !== null) targetLine = resolvedLine;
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
        uncommittedProvider.setShowAll(updated.get<boolean>('uncommitted.showAll', false));
      }
      if (e.affectsConfiguration('devlogstudio.notes.showInlineHint')) {
        notesDecorations.refreshAllVisibleEditors();
      }
      if (e.affectsConfiguration('devlogstudio.ignoreWorkspaces') && activityModel) {
        const excluded = isWorkspaceIgnored(
          workspaceId,
          folderPath,
          updated.get<string[]>('ignoreWorkspaces', [])
        );
        activityModel.setPaused(excluded);
        timelineProvider.updateViewHeader();
        statusBar.update(true);
      }
    })
  );

  // 10. Low-priority compression, retention & optional startup resume prompt
  setTimeout(() => {
    if (store) {
      store
        .compressClosedDays(workspaceId, compressAfterDays, minTouchSeconds)
        .then((count) => {
          if (count > 0) logger.info(`Compressed ${count} closed daily log(s) to .json.gz`);
        })
        .catch((err) => logger.warn('Compression task error', err));
      runRetentionJob(store, workspaceId, retentionDays).catch((err) =>
        logger.warn('Retention task error', err)
      );
      if (activityModel) {
        maybePromptResumeOnStartup(context, store, activityModel, gitTracker, workspaceId, folderPath).catch(
          (err) => logger.warn('Startup resume prompt error', err)
        );
      }
    }
  }, 6000);

  logger.info(`DevLog Studio v${extVersion} activated for workspace: ${workspaceName} [${workspaceId}]`);
}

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
