import * as path from 'path';
import * as vscode from 'vscode';
import { safeEvent } from '../util/safe';
import { ActivityModel } from '../core/activityModel';
import { diffRepoState, formatBranchName, RepoSnapshot } from '../core/gitStateDiff';
import { GitAPI, GitExtension, Repository } from '../types/git';
import { logger } from '../util/logger';

const STATE_DEBOUNCE_MS = 300;
const IGNORE_CHECK_DEBOUNCE_MS = 500;
const MAX_IGNORE_CACHE = 5000;

/** Cache key for a path; case-insensitive on Windows and macOS default filesystems. */
function ignoreKey(fsPath: string): string {
  return process.platform === 'linux' ? fsPath : fsPath.toLowerCase();
}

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
  private respectGitignore = true;
  private readonly ignoreCache = new Map<string, boolean>();
  private readonly pendingIgnoreChecks = new Map<string, vscode.Uri>();
  private ignoreCheckTimer: NodeJS.Timeout | undefined;
  private onIgnoredDiscovered?: (uri: vscode.Uri) => void;

  constructor(
    private readonly model: ActivityModel,
    private readonly onDidChangeGitState?: () => void
  ) {
    // Editing any .gitignore can change answers, so forget cached results.
    this.disposables.push(
      safeEvent(vscode.workspace.onDidSaveTextDocument, 'onDidSaveTextDocument')((doc) => {
        if (path.basename(doc.uri.fsPath) === '.gitignore') this.ignoreCache.clear();
      })
    );
  }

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
          safeEvent(api.onDidChangeState, 'onDidChangeState')((state) => {
            if (state === 'initialized') {
              this.attachExistingRepositories();
            }
          })
        );
      } else {
        this.attachExistingRepositories();
      }

      this.disposables.push(
        safeEvent(api.onDidOpenRepository, 'onDidOpenRepository')((repo) => this.attachRepository(repo)),
        safeEvent(api.onDidCloseRepository, 'onDidCloseRepository')((repo) => this.detachRepository(repo))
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

    const sub = safeEvent(repo.state.onDidChange, 'onDidChange')(() => {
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

  // ---------------------------------------------------------------------------
  // .gitignore awareness (devlogstudio.respectGitignore)
  // ---------------------------------------------------------------------------

  public setRespectGitignore(enabled: boolean): void {
    if (this.respectGitignore === enabled) return;
    this.respectGitignore = enabled;
    this.ignoreCache.clear();
  }

  /** Called with each file URI that a background check finds to be git-ignored. */
  public setOnIgnoredDiscovered(callback: (uri: vscode.Uri) => void): void {
    this.onIgnoredDiscovered = callback;
  }

  /**
   * Synchronous, cache-only answer, safe for hot event paths.
   * Returns undefined when unknown and queues a batched background check.
   */
  public isGitIgnoredCached(uri: vscode.Uri): boolean | undefined {
    if (!this.respectGitignore || !this.gitAvailable || uri.scheme !== 'file') return false;
    const key = ignoreKey(uri.fsPath);
    const cached = this.ignoreCache.get(key);
    if (cached !== undefined) return cached;
    this.pendingIgnoreChecks.set(key, uri);
    if (!this.ignoreCheckTimer) {
      this.ignoreCheckTimer = setTimeout(() => {
        this.ignoreCheckTimer = undefined;
        void this.flushIgnoreChecks();
      }, IGNORE_CHECK_DEBOUNCE_MS);
    }
    return undefined;
  }

  /** Returns the subset of absolute paths that Git ignores (empty when disabled or Git is unavailable). */
  public async filterGitIgnored(fsPaths: string[]): Promise<Set<string>> {
    const ignored = new Set<string>();
    if (!this.respectGitignore || !this.gitAvailable || !this.gitApi || fsPaths.length === 0) {
      return ignored;
    }

    const unknown: string[] = [];
    for (const p of fsPaths) {
      const cached = this.ignoreCache.get(ignoreKey(p));
      if (cached === true) ignored.add(p);
      else if (cached === undefined) unknown.push(p);
    }
    if (unknown.length === 0) return ignored;

    // Group by repository so each repo is asked once.
    const byRepo = new Map<Repository, string[]>();
    for (const p of unknown) {
      const repo = this.gitApi.getRepository(vscode.Uri.file(p));
      if (!repo || typeof repo.checkIgnore !== 'function') {
        this.cacheIgnore(p, false);
        continue;
      }
      const list = byRepo.get(repo) || [];
      list.push(p);
      byRepo.set(repo, list);
    }

    for (const [repo, paths] of byRepo) {
      try {
        const result = await repo.checkIgnore!(paths);
        const resultKeys = new Set(Array.from(result, (r) => ignoreKey(r)));
        for (const p of paths) {
          const isIgnored = resultKeys.has(ignoreKey(p));
          this.cacheIgnore(p, isIgnored);
          if (isIgnored) ignored.add(p);
        }
      } catch (err) {
        // Don't cache failures; treat as not ignored for now and retry later.
        logger.debug('git checkIgnore failed', err);
      }
    }
    return ignored;
  }

  private async flushIgnoreChecks(): Promise<void> {
    const pending = Array.from(this.pendingIgnoreChecks.values());
    this.pendingIgnoreChecks.clear();
    if (pending.length === 0) return;
    try {
      const ignored = await this.filterGitIgnored(pending.map((u) => u.fsPath));
      for (const uri of pending) {
        if (ignored.has(uri.fsPath)) this.onIgnoredDiscovered?.(uri);
      }
    } catch (err) {
      logger.warn('Background .gitignore check failed', err);
    }
  }

  private cacheIgnore(fsPath: string, ignored: boolean): void {
    if (this.ignoreCache.size >= MAX_IGNORE_CACHE) {
      this.ignoreCache.clear(); // simple bound; entries are cheap to recompute
    }
    this.ignoreCache.set(ignoreKey(fsPath), ignored);
  }

  public dispose(): void {
    if (this.ignoreCheckTimer) {
      clearTimeout(this.ignoreCheckTimer);
      this.ignoreCheckTimer = undefined;
    }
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
