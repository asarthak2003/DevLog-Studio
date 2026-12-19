import * as vscode from 'vscode';
import { safeEvent } from '../util/safe';
import { ActivityModel } from '../core/activityModel';
import { classifyEditOrigin } from '../core/editOrigin';
import { HeartbeatTracker } from '../core/heartbeat';
import { IgnoreFilter } from '../core/ignore';
import { DayLog } from '../core/types';
import { GitTracker } from './gitTracker';
import { SymbolTracker } from './symbolTracker';

export class EditorTracker implements vscode.Disposable {
  private disposables: vscode.Disposable[] = [];
  private model: ActivityModel;
  private heartbeat: HeartbeatTracker;
  private ignoreFilter: IgnoreFilter;
  private onFlushRequest?: (rolloverSnapshot?: DayLog) => void;
  private symbolTracker?: SymbolTracker;
  private gitTracker?: GitTracker;
  private onFilesChanged?: () => void;
  private readonly savingUris = new Map<string, number>();
  private isWindowFocused = vscode.window.state.focused;
  // Cached so keystroke/scroll handlers never call getConfiguration(); refreshed in updateConfiguration().
  private aiTrackingEnabled = true;
  private autoMarkReviewedOnScroll = true;

  constructor(
    model: ActivityModel,
    heartbeat: HeartbeatTracker,
    ignoreFilter: IgnoreFilter,
    onFlushRequest?: (rolloverSnapshot?: DayLog) => void,
    symbolTracker?: SymbolTracker,
    gitTracker?: GitTracker,
    onFilesChanged?: () => void
  ) {
    this.model = model;
    this.heartbeat = heartbeat;
    this.ignoreFilter = ignoreFilter;
    this.onFlushRequest = onFlushRequest;
    this.symbolTracker = symbolTracker;
    this.gitTracker = gitTracker;
    this.onFilesChanged = onFilesChanged;

    this.registerListeners();
    this.updateConfiguration();

    // A file turned out to be git-ignored: drop what was recorded for it today.
    this.gitTracker?.setOnIgnoredDiscovered((uri) => {
      const rel = vscode.workspace.asRelativePath(uri, false);
      if (this.model.getFileStats(rel)) {
        this.model.deleteFile(rel);
        this.onFilesChanged?.();
      }
    });
  }

  private getRelativePath(uri: vscode.Uri): string | null {
    if (this.ignoreFilter.isIgnored(uri.scheme, uri.fsPath)) {
      return null;
    }

    const relative = vscode.workspace.asRelativePath(uri, false);
    if (this.ignoreFilter.isIgnored(uri.scheme, relative)) {
      return null;
    }

    // Cache-only check (never awaits on the hot path). Unknown files are tracked until the
    // background check answers; if ignored, they are removed via onIgnoredDiscovered.
    if (this.gitTracker?.isGitIgnoredCached(uri) === true) {
      return null;
    }

    return relative;
  }

  private processInteraction(file: string | null, uri?: vscode.Uri): void {
    if (!file || this.model.isTrackingPaused()) {
      return;
    }

    if (uri && this.gitTracker) {
      const { branch, repoName } = this.gitTracker.getRepoForUri(uri);
      this.model.setGitContext(branch, repoName);
    }

    const now = Date.now();
    const rollover = this.model.checkMidnightRollover(now);
    if (rollover.rolledOver && this.onFlushRequest) {
      this.onFlushRequest(rollover.previousSnapshot);
    }

    const result = this.heartbeat.heartbeat(file, now);

    if (result.file && result.creditedMs > 0) {
      this.model.addActiveTime(result.file, result.creditedMs, now);
    }

    if (result.isSessionSplit) {
      this.model.startNewSession(now);
    }

    this.model.touchFile(file, now);
  }

  private registerListeners(): void {
    // 1. Active editor switched
    this.disposables.push(
      safeEvent(vscode.window.onDidChangeActiveTextEditor, 'onDidChangeActiveTextEditor')((editor) => {
        if (!editor || this.model.isTrackingPaused()) {
          return;
        }
        const file = this.getRelativePath(editor.document.uri);
        this.processInteraction(file, editor.document.uri);
      })
    );

    // 2. Cursor selection changed
    this.disposables.push(
      safeEvent(vscode.window.onDidChangeTextEditorSelection, 'onDidChangeTextEditorSelection')((e) => {
        if (this.model.isTrackingPaused()) return;
        const file = this.getRelativePath(e.textEditor.document.uri);
        if (!file) return;

        this.processInteraction(file, e.textEditor.document.uri);

        if (e.selections.length > 0) {
          const primary = e.selections[0].active;
          this.model.recordCursor(file, primary.line, primary.character, Date.now());
        }
      })
    );

    // 3. Scroll / Visible ranges changed
    this.disposables.push(
      safeEvent(vscode.window.onDidChangeTextEditorVisibleRanges, 'onDidChangeTextEditorVisibleRanges')((e) => {
        if (this.model.isTrackingPaused()) return;
        const file = this.getRelativePath(e.textEditor.document.uri);
        if (!file) return;

        this.processInteraction(file, e.textEditor.document.uri);

        if (e.visibleRanges.length > 0) {
          const primary = e.visibleRanges[0];
          const now = Date.now();
          this.model.recordVisibleRange(file, primary.start.line, primary.end.line, now);
          if (this.aiTrackingEnabled && this.autoMarkReviewedOnScroll) {
            if (this.model.markRangesReviewed(file, primary.start.line, primary.end.line, now)) {
              this.onFilesChanged?.();
            }
          }
        }
      })
    );

    // 4. Window focus / blur
    this.disposables.push(
      safeEvent(vscode.window.onDidChangeWindowState, 'onDidChangeWindowState')((state) => {
        this.isWindowFocused = state.focused;
        const now = Date.now();
        if (state.focused) {
          const activeDoc = vscode.window.activeTextEditor?.document;
          const file = activeDoc ? this.getRelativePath(activeDoc.uri) : null;
          this.heartbeat.onWindowFocus(file, now);
          if (file) {
            this.model.touchFile(file, now);
          }
        } else {
          const blurResult = this.heartbeat.onWindowBlur(now);
          if (blurResult.file && blurResult.creditedMs > 0) {
            this.model.addActiveTime(blurResult.file, blurResult.creditedMs, now);
          }
          if (this.onFlushRequest && this.model.isDirty()) {
            this.onFlushRequest();
          }
        }
      })
    );

    // 5. Track format-on-save window & document text edits
    this.disposables.push(
      safeEvent(vscode.workspace.onWillSaveTextDocument, 'onWillSaveTextDocument')((e) => {
        this.savingUris.set(e.document.uri.toString(), Date.now());
      }),
      safeEvent(vscode.workspace.onDidChangeTextDocument, 'onDidChangeTextDocument')((e) => {
        if (this.model.isTrackingPaused()) return;
        if (e.contentChanges.length === 0) return; // Ignore dirty-flag notifications

        const file = this.getRelativePath(e.document.uri);
        if (!file) return;

        const now = Date.now();
        this.processInteraction(file, e.document.uri);

        let linesAdded = 0;
        let linesRemoved = 0;

        for (const change of e.contentChanges) {
          const newLines = (change.text.match(/\n/g) || []).length;
          const oldLines = change.range.end.line - change.range.start.line;
          linesAdded += newLines;
          linesRemoved += oldLines;
        }

        const aiEnabled = this.aiTrackingEnabled;

        let origin: 'manual' | 'assisted' | 'agent' = 'manual';
        let affectedRanges: Array<{ startLine: number; endLine: number }> = [];

        if (aiEnabled) {
          const uriKey = e.document.uri.toString();
          const savedAt = this.savingUris.get(uriKey) ?? 0;
          const isSaving = now - savedAt < 500;
          const isActiveDocument = vscode.window.activeTextEditor?.document.uri.toString() === uriKey;
          const msSinceGitMove = this.gitTracker
            ? now - this.gitTracker.getLastGitMoveAt()
            : Number.MAX_SAFE_INTEGER;

          const classified = classifyEditOrigin({
            isFocusedWindow: this.isWindowFocused,
            isActiveDocument,
            changeReason: e.reason,
            isSaving,
            msSinceGitMove,
            contentChanges: e.contentChanges,
          });
          if (
            classified.origin === 'agent' ||
            classified.origin === 'assisted' ||
            classified.origin === 'manual'
          ) {
            origin = classified.origin;
            affectedRanges = classified.affectedRanges;
          }
        }

        this.model.recordEdit(file, linesAdded, linesRemoved, now, origin, affectedRanges);
        this.symbolTracker?.onEdit(e.document, e.contentChanges, file);
      })
    );

    // 6. Document saved
    this.disposables.push(
      safeEvent(vscode.workspace.onDidSaveTextDocument, 'onDidSaveTextDocument')((doc) => {
        if (this.model.isTrackingPaused()) return;
        const file = this.getRelativePath(doc.uri);
        if (!file) return;

        const now = Date.now();
        this.processInteraction(file, doc.uri);
        this.model.recordSave(file, now);
      })
    );

    // 7. File renames
    this.disposables.push(
      safeEvent(vscode.workspace.onDidRenameFiles, 'onDidRenameFiles')((e) => {
        for (const { oldUri, newUri } of e.files) {
          const oldRel = vscode.workspace.asRelativePath(oldUri, false);
          const newRel = vscode.workspace.asRelativePath(newUri, false);
          this.model.renameFile(oldRel, newRel);
        }
        this.onFilesChanged?.();
      })
    );

    // 8. File deletions
    this.disposables.push(
      safeEvent(vscode.workspace.onDidDeleteFiles, 'onDidDeleteFiles')((e) => {
        for (const uri of e.files) {
          const rel = vscode.workspace.asRelativePath(uri, false);
          this.model.deleteFile(rel);
        }
        this.onFilesChanged?.();
      })
    );

    // 9. Document closed -> clean up pending symbol timers
    this.disposables.push(
      safeEvent(vscode.workspace.onDidCloseTextDocument, 'onDidCloseTextDocument')((doc) => {
        this.symbolTracker?.onDocumentClosed(doc.uri);
      })
    );

    // 9. Configuration changes
    this.disposables.push(
      safeEvent(vscode.workspace.onDidChangeConfiguration, 'onDidChangeConfiguration')((e) => {
        if (e.affectsConfiguration('devlogstudio')) {
          this.updateConfiguration();
        }
      })
    );
  }

  public updateConfiguration(): void {
    const config = vscode.workspace.getConfiguration('devlogstudio');
    const idleTimeoutMinutes = config.get<number>('idleTimeoutMinutes', 3);
    const sessionGapMinutes = config.get<number>('sessionGapMinutes', 30);
    const ignorePatterns = config.get<string[]>('ignore', []);

    this.heartbeat.updateConfig({
      idleTimeoutMs: idleTimeoutMinutes * 60 * 1000,
      sessionGapMs: sessionGapMinutes * 60 * 1000,
    });

    this.ignoreFilter.updatePatterns(ignorePatterns);

    this.aiTrackingEnabled = config.get<boolean>('aiTracking.enabled', true);
    this.autoMarkReviewedOnScroll = config.get<boolean>('aiTracking.autoMarkReviewedOnScroll', true);
    this.gitTracker?.setRespectGitignore(config.get<boolean>('respectGitignore', true));

    const symbolsEnabled = config.get<boolean>('symbols.enabled', true);
    const symbolsDebounceMs = config.get<number>('symbols.debounceMs', 1500);
    this.symbolTracker?.updateConfig(symbolsEnabled, symbolsDebounceMs);
  }

  public dispose(): void {
    for (const d of this.disposables) {
      d.dispose();
    }
    this.disposables = [];
  }
}
