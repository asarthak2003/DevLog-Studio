import * as path from 'path';
import * as vscode from 'vscode';
import { ActivityModel } from '../core/activityModel';
import { diffRepoState, formatBranchName, RepoSnapshot } from '../core/gitStateDiff';
import { GitAPI, GitExtension, Repository } from '../types/git';
import { logger } from '../util/logger';

const STATE_DEBOUNCE_MS = 300;

export interface UncommittedTouchedFile {
  relativePath: string;
  uri: vscode.Uri;
  originalUri: vscode.Uri;
  branch: string;
  repoName: string;
  lastTouch: number;
}

/**
 * Defensive VS Code Git extension API consumer.
 * Tracks branch switches, fast-forward commits, and uncommitted files touched by the user.
 * Falls back gracefully to "(no git)" if vscode.git is missing or disabled.
 */
export class GitTracker implements vscode.Disposable {
  private gitApi: GitAPI | undefined;
  private gitAvailable = false;
  private readonly repoSnapshots = new Map<string, RepoSnapshot>();
  private readonly repoDisposables = new Map<string, vscode.Disposable>();
  private readonly debounceTimers = new Map<string, NodeJS.Timeout>();
  private readonly disposables: vscode.Disposable[] = [];
  private lastGitMoveAt = 0;

  constructor(
    private readonly model: ActivityModel,
    private readonly onDidChangeGitState?: () => void
  ) {}

  public async init(): Promise<void> {
    try {
      const gitConfig = vscode.workspace.getConfiguration('git');
      if (gitConfig.get<boolean>('enabled', true) === false) {
        this.markUnavailable();
        return;
      }

      const ext = vscode.extensions.getExtension<GitExtension>('vscode.git');
      if (!ext) {
        this.markUnavailable();
        return;
      }

      const exports = ext.isActive ? ext.exports : await ext.activate();
      if (!exports || !exports.enabled) {
        this.markUnavailable();
        return;
      }

      const api = exports.getAPI(1);
      this.gitApi = api;
      this.gitAvailable = true;

      if (api.state === 'uninitialized') {
        this.disposables.push(
          api.onDidChangeState((state) => {
            if (state === 'initialized') {
              this.attachExistingRepositories();
            }
          })
        );
      } else {
        this.attachExistingRepositories();
      }

      this.disposables.push(
        api.onDidOpenRepository((repo) => this.attachRepository(repo)),
        api.onDidCloseRepository((repo) => this.detachRepository(repo))
      );
    } catch (err) {
      logger.warn('GitTracker initialization failed; falling back to (no git)', err);
      this.markUnavailable();
    }
  }

  private markUnavailable(): void {
    this.gitAvailable = false;
    this.model.setGitContext('(no git)', undefined);
    this.onDidChangeGitState?.();
  }

  public isAvailable(): boolean {
    return this.gitAvailable;
  }

  public getLastGitMoveAt(): number {
    return this.lastGitMoveAt;
  }

  public getCurrentBranch(): string {
    if (!this.gitAvailable || !this.gitApi || this.gitApi.repositories.length === 0) {
      return this.model.getCurrentBranch() || '(no git)';
    }
    const primary = this.gitApi.repositories[0];
    const head = primary.state.HEAD;
    return formatBranchName(head?.name, head?.commit);
  }

  public getRepoForUri(uri: vscode.Uri): { branch: string; repoName: string } {
    if (!this.gitAvailable || !this.gitApi) {
      return { branch: '(no git)', repoName: '' };
    }
    const repo = this.gitApi.getRepository(uri) || this.gitApi.repositories[0];
    if (!repo) {
      return { branch: '(no git)', repoName: '' };
    }
    return {
      branch: formatBranchName(repo.state.HEAD?.name, repo.state.HEAD?.commit),
      repoName: path.basename(repo.rootUri.fsPath),
    };
  }

  public getRepoAheadCount(repoName?: string, branch?: string): number {
    if (!this.gitAvailable || !this.gitApi) return 0;
    for (const repo of this.gitApi.repositories) {
      const name = path.basename(repo.rootUri.fsPath);
      const repoBranch = formatBranchName(repo.state.HEAD?.name, repo.state.HEAD?.commit);
      if ((!repoName || name === repoName) && (!branch || repoBranch === branch)) {
        return repo.state.HEAD?.ahead ?? 0;
      }
    }
    return 0;
  }

  public getUncommittedTouchedFiles(includeAll = false): UncommittedTouchedFile[] {
    if (!this.gitAvailable || !this.gitApi || this.gitApi.repositories.length === 0) {
      return [];
    }

    const trackedFiles = this.model.getAllFiles();
    const seen = new Set<string>();
    const results: UncommittedTouchedFile[] = [];

    for (const repo of this.gitApi.repositories) {
      const branch = formatBranchName(repo.state.HEAD?.name, repo.state.HEAD?.commit);
      const repoName = path.basename(repo.rootUri.fsPath);
      const changes = [...repo.state.workingTreeChanges, ...repo.state.indexChanges];

      for (const change of changes) {
        const relPath = vscode.workspace.asRelativePath(change.uri, false);
        if (seen.has(relPath)) continue;

        const stats = trackedFiles.get(relPath);
        if (!includeAll && !stats) continue;

        seen.add(relPath);
        results.push({
          relativePath: relPath,
          uri: change.uri,
          originalUri: change.originalUri || change.uri,
          branch,
          repoName,
          lastTouch: stats?.lastTouch || 0,
        });
      }
    }

    results.sort((a, b) => b.lastTouch - a.lastTouch);
    return results;
  }

  private attachExistingRepositories(): void {
    if (!this.gitApi) return;
    if (this.gitApi.repositories.length === 0) {
      this.model.setGitContext('(no git)', undefined, Date.now(), false);
      this.onDidChangeGitState?.();
      return;
    }
    const primaryFolder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    let primaryIndex = 0;
    if (primaryFolder) {
      const found = this.gitApi.repositories.findIndex(
        (r) => r.rootUri.fsPath.toLowerCase() === primaryFolder.toLowerCase()
      );
      if (found !== -1) primaryIndex = found;
    }
    this.gitApi.repositories.forEach((repo, idx) => {
      this.attachRepository(repo, idx === primaryIndex);
    });
  }

  private attachRepository(repo: Repository, isPrimary = false): void {
    const key = repo.rootUri.toString();
    if (this.repoDisposables.has(key)) return;

    const head = repo.state.HEAD;
    const initialSnapshot: RepoSnapshot = {
      branch: head?.name,
      commit: head?.commit,
      ahead: head?.ahead,
    };
    this.repoSnapshots.set(key, initialSnapshot);

    if (isPrimary || !this.model.getCurrentBranch()) {
      const branch = formatBranchName(head?.name, head?.commit);
      const repoName = path.basename(repo.rootUri.fsPath);
      this.model.setGitContext(branch, repoName, Date.now(), false);
    }
    this.onDidChangeGitState?.();

    const sub = repo.state.onDidChange(() => {
      const existingTimer = this.debounceTimers.get(key);
      if (existingTimer) {
        clearTimeout(existingTimer);
      }
      const timer = setTimeout(() => {
        this.debounceTimers.delete(key);
        this.handleRepoStateChange(repo).catch((err) => {
          logger.warn('Git state diff error', err);
        });
      }, STATE_DEBOUNCE_MS);
      this.debounceTimers.set(key, timer);
    });

    this.repoDisposables.set(key, sub);
  }

  private detachRepository(repo: Repository): void {
    const key = repo.rootUri.toString();
    const timer = this.debounceTimers.get(key);
    if (timer) {
      clearTimeout(timer);
      this.debounceTimers.delete(key);
    }
    this.repoDisposables.get(key)?.dispose();
    this.repoDisposables.delete(key);
    this.repoSnapshots.delete(key);
    this.onDidChangeGitState?.();
  }

  private async handleRepoStateChange(repo: Repository): Promise<void> {
    const key = repo.rootUri.toString();
    const prev = this.repoSnapshots.get(key);
    const head = repo.state.HEAD;
    const next: RepoSnapshot = {
      branch: head?.name,
      commit: head?.commit,
      ahead: head?.ahead,
    };

    let commitDetails;
    if (prev && next.commit && prev.commit && next.commit !== prev.commit && prev.branch === next.branch) {
      try {
        const c = await repo.getCommit(next.commit);
        commitDetails = {
          hash: c.hash,
          message: c.message,
          parents: c.parents,
          authorDate: c.authorDate,
        };
      } catch {
        // Ignore if commit cannot be fetched
      }
    }

    const diff = diffRepoState(prev, next, commitDetails);
    this.repoSnapshots.set(key, next);
    if (diff.branchSwitch || (prev && next.commit !== prev.commit)) {
      this.lastGitMoveAt = Date.now();
    }

    const repoName = path.basename(repo.rootUri.fsPath);
    if (diff.branchSwitch) {
      this.model.setGitContext(diff.branchSwitch.to, repoName, Date.now(), true);
      this.model.recordEvent({
        type: 'branchSwitch',
        time: Date.now(),
        from: diff.branchSwitch.from,
        to: diff.branchSwitch.to,
        repo: repoName,
      });
    } else if (diff.commitEvent) {
      this.model.recordEvent({
        type: 'commit',
        time: diff.commitEvent.time,
        hash: diff.commitEvent.hash,
        subject: diff.commitEvent.subject,
        branch: diff.commitEvent.branch,
        repo: repoName,
      });
    }

    if (diff.pushEvent) {
      this.model.recordEvent({
        type: 'push',
        time: diff.pushEvent.time,
        branch: diff.pushEvent.branch,
        repo: repoName,
      });
    }

    this.onDidChangeGitState?.();
  }

  public dispose(): void {
    for (const timer of this.debounceTimers.values()) {
      clearTimeout(timer);
    }
    this.debounceTimers.clear();
    for (const d of this.repoDisposables.values()) {
      d.dispose();
    }
    this.repoDisposables.clear();
    for (const d of this.disposables) {
      d.dispose();
    }
    this.disposables.length = 0;
  }
}
