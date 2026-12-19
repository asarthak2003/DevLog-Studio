import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { safeEvent } from '../util/safe';
import { ActivityModel } from '../core/activityModel';
import { formatCommitSubjectWithPR } from '../core/gitStateDiff';
import { formatSymbolDisplayLabel } from '../core/symbolResolver';
import { DayLog, FileStats, Session, TimelineEvent } from '../core/types';
import { Store } from '../storage/store';
import { GitTracker } from '../tracking/gitTracker';
import { formatDayLabel, formatDuration, formatRange, getLocalDateString } from '../util/time';
import {
  ActivityEventNode,
  ActivityGroupNode,
  BranchNode,
  CommitNode,
  DayNode,
  FileNode,
  ProjectNode,
  RepoNode,
  SessionNode,
  SymbolNode,
  TimelineNode,
} from './timelineNodes';

const MAX_RECENT_DAYS = 7;
const MAX_FILES_PER_SESSION = 50;
const REFRESH_THROTTLE_MS = 5_000;

export function getDayActiveMs(log: DayLog): number {
  let total = 0;
  for (const stats of Object.values(log.files)) {
    total += stats.activeMs;
  }
  return total;
}

export function getSessionActiveMs(session: Session, _log: DayLog): number {
  return session.activeMs > 0 ? session.activeMs : Math.max(0, session.end - session.start);
}

export function sortSessionFiles(
  session: Session,
  log: DayLog
): Array<{ relativePath: string; stats: FileStats }> {
  const items: Array<{ relativePath: string; stats: FileStats }> = [];
  const seen = new Set<string>();
  if (session.files && session.files.length > 0) {
    for (const relativePath of session.files) {
      if (seen.has(relativePath)) continue;
      const stats = log.files[relativePath];
      if (stats) {
        seen.add(relativePath);
        items.push({ relativePath, stats });
      }
    }
  } else {
    for (const [relativePath, stats] of Object.entries(log.files)) {
      if (stats.lastTouch >= session.start && stats.firstTouch <= session.end) {
        items.push({ relativePath, stats });
      }
    }
  }
  items.sort((a, b) => b.stats.activeMs - a.stats.activeMs);
  return items;
}

export class TimelineProvider implements vscode.TreeDataProvider<TimelineNode>, vscode.Disposable {
  private readonly _onDidChangeTreeData = new vscode.EventEmitter<TimelineNode | undefined>();
  public readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  private treeView: vscode.TreeView<TimelineNode> | undefined;
  private throttleTimer: NodeJS.Timeout | undefined;
  private lastRefreshAt = 0;
  private pendingRefresh = false;
  private showAllProjects = false;
  private groupBy: 'branch' | 'session' = 'branch';

  constructor(
    private readonly store: Store,
    private readonly activeWorkspaceId: string,
    private readonly activeWorkspaceFolder: string,
    private readonly activeModel: ActivityModel,
    private readonly gitTracker?: GitTracker
  ) {}

  public attachTreeView(treeView: vscode.TreeView<TimelineNode>): vscode.Disposable {
    this.treeView = treeView;
    this.updateViewHeader();

    return safeEvent(treeView.onDidChangeVisibility, 'onDidChangeVisibility')((e) => {
      if (e.visible && this.pendingRefresh) {
        this.pendingRefresh = false;
        this.fireRefresh();
      }
    });
  }

  public setShowAllProjects(showAll: boolean): void {
    this.showAllProjects = showAll;
    this.refreshNow();
  }

  public isShowingAllProjects(): boolean {
    return this.showAllProjects;
  }

  public setGroupBy(groupBy: 'branch' | 'session'): void {
    this.groupBy = groupBy;
    this.refreshNow();
  }

  public scheduleRefresh(): void {
    this.updateViewHeader();

    if (this.treeView && !this.treeView.visible) {
      this.pendingRefresh = true;
      return;
    }

    const now = Date.now();
    const elapsed = now - this.lastRefreshAt;
    if (elapsed >= REFRESH_THROTTLE_MS) {
      this.fireRefresh();
      return;
    }

    if (!this.throttleTimer) {
      this.throttleTimer = setTimeout(() => {
        this.throttleTimer = undefined;
        if (this.treeView && !this.treeView.visible) {
          this.pendingRefresh = true;
          return;
        }
        this.fireRefresh();
      }, REFRESH_THROTTLE_MS - elapsed);
    }
  }

  public refreshNow(): void {
    if (this.throttleTimer) {
      clearTimeout(this.throttleTimer);
      this.throttleTimer = undefined;
    }
    this.pendingRefresh = false;
    this.updateViewHeader();
    this.fireRefresh();
  }

  private fireRefresh(): void {
    this.lastRefreshAt = Date.now();
    this._onDidChangeTreeData.fire(undefined);
  }

  public updateViewHeader(): void {
    if (!this.treeView) {
      return;
    }
    const snapshot = this.activeModel.getSnapshot();
    const todayMs = getDayActiveMs(snapshot);
    this.treeView.description = todayMs > 0 ? `${formatDuration(todayMs)} today` : undefined;
    this.treeView.message = this.activeModel.isTrackingPaused() ? 'Tracking paused' : undefined;
  }

  public getTreeItem(element: TimelineNode): vscode.TreeItem {
    switch (element.kind) {
      case 'project': {
        const item = new vscode.TreeItem(
          element.workspaceName,
          vscode.TreeItemCollapsibleState.Collapsed
        );
        item.id = `project:${element.workspaceId}`;
        item.iconPath = new vscode.ThemeIcon('folder');
        item.description = element.folderPath;
        item.contextValue = 'project';
        return item;
      }

      case 'day': {
        const label = formatDayLabel(element.date);
        const isToday = element.date === getLocalDateString();
        const item = new vscode.TreeItem(
          label,
          isToday ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed
        );
        item.id = `day:${element.workspaceId}:${element.date}`;
        const totalMs = getDayActiveMs(element.log);
        const fileCount = Object.keys(element.log.files).length;
        item.description = `${formatDuration(totalMs)} · ${fileCount} ${fileCount === 1 ? 'file' : 'files'}`;
        item.iconPath = new vscode.ThemeIcon('calendar');
        item.contextValue = 'day';
        return item;
      }

      case 'repo': {
        const totalMs = element.sessions.reduce((acc, s) => acc + getSessionActiveMs(s, element.log), 0);
        const label = element.branchLabel ? `${element.repoName} (${element.branchLabel})` : element.repoName;
        const item = new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.Expanded);
        item.id = `day:${element.workspaceId}:${element.date}/repo:${element.repoName}`;
        const ahead = this.gitTracker ? this.gitTracker.getRepoAheadCount(element.repoName) : 0;
        const parts = [formatDuration(totalMs)];
        if (ahead > 0) parts.push(`↑ ${ahead} unpushed`);
        if (element.commitCount > 0) {
          parts.push(`${element.commitCount} ${element.commitCount === 1 ? 'commit' : 'commits'}`);
        }
        item.description = parts.join(' · ');
        item.iconPath = new vscode.ThemeIcon('repo');
        item.contextValue = 'repo';
        return item;
      }

      case 'branch': {
        const totalMs = element.sessions.reduce((acc, s) => acc + getSessionActiveMs(s, element.log), 0);
        const item = new vscode.TreeItem(
          element.branch,
          vscode.TreeItemCollapsibleState.Expanded
        );
        item.id = `day:${element.workspaceId}:${element.date}/repo:${element.repoName || '_'}/branch:${element.branch}`;
        const ahead = this.gitTracker ? this.gitTracker.getRepoAheadCount(element.repoName, element.branch) : 0;
        const parts = [formatDuration(totalMs)];
        if (ahead > 0) parts.push(`↑ ${ahead} unpushed`);
        if (element.commitCount > 0) {
          parts.push(`${element.commitCount} ${element.commitCount === 1 ? 'commit' : 'commits'}`);
        }
        item.description = parts.join(' · ');
        item.iconPath = new vscode.ThemeIcon('git-branch');
        item.contextValue = 'branch';
        return item;
      }

      case 'commit': {
        const displaySubject = formatCommitSubjectWithPR(element.subject);
        const item = new vscode.TreeItem(displaySubject, vscode.TreeItemCollapsibleState.None);
        item.id = `day:${element.workspaceId}:${element.date}/branch:${element.branch}/commit:${element.hash}:${element.time}`;
        item.description = element.hash;
        item.iconPath = new vscode.ThemeIcon('git-commit');
        item.contextValue = 'commit';
        item.tooltip = `${element.subject} (${element.hash}) at ${new Date(element.time).toLocaleTimeString()}`;
        return item;
      }

      case 'session': {
        const range = formatRange(element.session.start, element.session.end);
        const activeMs = getSessionActiveMs(element.session, element.log);
        const item = new vscode.TreeItem(
          range,
          vscode.TreeItemCollapsibleState.Expanded
        );
        item.id = `day:${element.workspaceId}:${element.date}/session:${element.session.id}`;
        const branchHint = this.groupBy === 'session' && element.session.branch ? ` · ${element.session.branch}` : '';
        item.description = `(${formatDuration(activeMs)})${branchHint}`;
        item.iconPath = new vscode.ThemeIcon('clock');
        item.contextValue = 'session';
        return item;
      }

      case 'file': {
        const fileName = path.basename(element.relativePath);
        const symbolCount = element.stats.symbols ? Object.keys(element.stats.symbols).length : 0;
        const hasSymbols = symbolCount > 0;
        const item = new vscode.TreeItem(
          fileName,
          hasSymbols ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None
        );
        item.id = `day:${element.workspaceId}:${element.date}/session:${element.sessionId}/file:${element.relativePath}`;

        const parts = [formatDuration(element.stats.activeMs)];
        const aiLines = (element.stats.assistedLines || 0) + (element.stats.agentLines || 0);
        if (aiLines > 0) {
          parts.push(`+${element.stats.manualLines || 0} manual, +${aiLines} AI`);
        } else if (element.stats.linesAdded > 0 || element.stats.linesRemoved > 0) {
          parts.push(`+${element.stats.linesAdded} −${element.stats.linesRemoved}`);
        }
        if (hasSymbols) {
          parts.push(`${symbolCount} sym`);
        }
        if (element.stats.needsReview) {
          parts.push('Needs Review');
        }
        if (element.deleted) {
          parts.unshift('(deleted)');
        }
        item.description = parts.join(' · ');

        const fullPath = element.folderPath
          ? path.join(element.folderPath, element.relativePath)
          : element.relativePath;
        const fileUri = vscode.Uri.file(fullPath);
        item.resourceUri = fileUri;
        if (hasSymbols) {
          // Prevent VS Code from rendering a folder icon on collapsible file nodes
          item.iconPath = vscode.ThemeIcon.File;
        }
        item.contextValue = 'file';

        const tooltip = new vscode.MarkdownString();
        tooltip.appendMarkdown(`**${element.relativePath}**\n\n`);
        tooltip.appendMarkdown(`- Active time: \`${formatDuration(element.stats.activeMs)}\`\n`);
        tooltip.appendMarkdown(`- Edits: \`${element.stats.editCount}\`\n`);
        tooltip.appendMarkdown(`- Lines: \`+${element.stats.linesAdded}\` / \`−${element.stats.linesRemoved}\``);
        if (aiLines > 0) {
          tooltip.appendMarkdown(
            `\n- Origin split: \`+${element.stats.manualLines || 0}\` manual · \`+${element.stats.assistedLines || 0}\` assisted · \`+${element.stats.agentLines || 0}\` agent`
          );
        }
        if (element.stats.needsReview) {
          tooltip.appendMarkdown(`\n- **Status:** Needs Review *(scroll or edit to mark reviewed)*`);
        }
        if (element.deleted) {
          tooltip.appendMarkdown(`\n\n*(File no longer exists on disk)*`);
        }
        item.tooltip = tooltip;

        if (element.deleted) {
          item.command = {
            command: 'devlogstudio.openDeletedFileNotice',
            title: 'File Deleted',
            arguments: [element.relativePath],
          };
        } else if (
          element.stats.needsReview &&
          element.stats.unreviewedRanges &&
          element.stats.unreviewedRanges.length > 0
        ) {
          const firstLine = element.stats.unreviewedRanges[0].startLine;
          item.command = {
            command: 'vscode.open',
            title: 'Review AI Changes',
            arguments: [fileUri, { selection: new vscode.Range(firstLine, 0, firstLine, 0) }],
          };
        } else {
          item.command = {
            command: 'vscode.open',
            title: 'Open File',
            arguments: [fileUri],
          };
        }
        return item;
      }

      case 'symbol': {
        const fileBaseNoExt = path.basename(
          element.relativePath,
          path.extname(element.relativePath)
        );
        const displayLabel = formatSymbolDisplayLabel(element.symbolPath, fileBaseNoExt);
        const item = new vscode.TreeItem(displayLabel, vscode.TreeItemCollapsibleState.None);
        item.id = `day:${element.workspaceId}:${element.date}/session:${element.sessionId}/file:${element.relativePath}/symbol:${element.symbolPath}`;
        item.description = `${element.stats.edits} ${element.stats.edits === 1 ? 'edit' : 'edits'}`;
        item.iconPath = new vscode.ThemeIcon(symbolIconId(element.stats.kind));
        item.contextValue = 'symbol';
        const symTooltip = new vscode.MarkdownString();
        symTooltip.appendMarkdown(`**${element.symbolPath}**\n\n`);
        symTooltip.appendMarkdown(`- Kind: \`${element.stats.kind}\`\n`);
        symTooltip.appendMarkdown(`- Edits: \`${element.stats.edits}\``);
        item.tooltip = symTooltip;

        if (element.deleted) {
          item.command = {
            command: 'devlogstudio.openDeletedFileNotice',
            title: 'File Deleted',
            arguments: [element.relativePath],
          };
        } else {
          const fullPath = element.folderPath
            ? path.join(element.folderPath, element.relativePath)
            : element.relativePath;
          item.command = {
            command: 'devlogstudio.openSymbol',
            title: 'Open Symbol',
            arguments: [vscode.Uri.file(fullPath), element.symbolPath, element.stats.lastKnownLine],
          };
        }
        return item;
      }

      case 'activityGroup': {
        const item = new vscode.TreeItem(
          'Activity',
          vscode.TreeItemCollapsibleState.Collapsed
        );
        item.id = `day:${element.workspaceId}:${element.date}/session:${element.sessionId}/activity`;
        item.description = `${element.events.length} ${element.events.length === 1 ? 'event' : 'events'}`;
        item.iconPath = new vscode.ThemeIcon('pulse');
        item.contextValue = 'activityGroup';
        return item;
      }

      case 'activityEvent': {
        const ev = element.event;
        let label = ev.type.toUpperCase();
        let icon = 'terminal';
        const descParts: string[] = [];

        if (ev.type === 'terminal') {
          const cmd = typeof ev.command === 'string' ? ev.command : 'terminal';
          const count = typeof ev.count === 'number' && ev.count > 1 ? ` ×${ev.count}` : '';
          label = `${cmd}${count}`;
          icon = 'terminal';
          if (typeof ev.category === 'string') descParts.push(ev.category);
          if (typeof ev.exitCode === 'number' && ev.exitCode !== 0) descParts.push(`exit ${ev.exitCode}`);
        } else if (ev.type === 'debug') {
          label = typeof ev.name === 'string' ? ev.name : 'Debug session';
          icon = 'debug-alt';
          if (typeof ev.durationMs === 'number') descParts.push(formatDuration(ev.durationMs));
        } else if (ev.type === 'task') {
          label = typeof ev.name === 'string' ? ev.name : 'Task';
          icon = 'tools';
          if (typeof ev.category === 'string') descParts.push(ev.category);
          if (typeof ev.exitCode === 'number' && ev.exitCode !== 0) descParts.push(`exit ${ev.exitCode}`);
        }

        const item = new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.None);
        item.id = `day:${element.workspaceId}:${element.date}/session:${element.sessionId}/activity/${element.index}:${ev.time}`;
        item.description = descParts.join(' · ');
        item.iconPath = new vscode.ThemeIcon(icon);
        item.contextValue = 'activityEvent';
        return item;
      }

      case 'moreFiles': {
        const item = new vscode.TreeItem(
          `…and ${element.remainingCount} more`,
          vscode.TreeItemCollapsibleState.None
        );
        item.id = `day:${element.workspaceId}:${element.date}/session:${element.sessionId}/more`;
        item.iconPath = new vscode.ThemeIcon('ellipsis');
        item.contextValue = 'moreFiles';
        return item;
      }
    }
  }

  public async getChildren(element?: TimelineNode): Promise<TimelineNode[]> {
    if (!element) {
      if (this.showAllProjects) {
        const workspaces = await this.store.listWorkspaces();
        return workspaces.map<ProjectNode>((ws) => ({
          kind: 'project',
          workspaceId: ws.id,
          workspaceName: ws.name,
          folderPath: ws.folderPath,
        }));
      }
      return this.getDayNodes(this.activeWorkspaceId, this.activeWorkspaceFolder);
    }

    if (element.kind === 'project') {
      return this.getDayNodes(element.workspaceId, element.folderPath);
    }

    if (element.kind === 'day') {
      const sessions = [...element.log.sessions].sort((a, b) => b.start - a.start);
      if (sessions.length === 0) return [];

      // Check if multiple distinct repos were active on this day (e.g., i2e -> backend, frontend)
      const byRepo = new Map<string, Session[]>();
      for (const s of sessions) {
        const repoKey = s.repo || '(local)';
        const list = byRepo.get(repoKey) || [];
        list.push(s);
        byRepo.set(repoKey, list);
      }

      if (this.groupBy === 'branch' && byRepo.size > 1) {
        return Array.from(byRepo.entries()).map<RepoNode>(([repoName, repoSessions]) => {
          const branches = new Set(repoSessions.map((s) => s.branch || '(no git)'));
          const branchLabel = branches.size === 1 ? Array.from(branches)[0] : `${branches.size} branches`;
          const commitCount = (element.log.events || []).filter(
            (e) => e.type === 'commit' && (e.repo || '(local)') === repoName
          ).length;
          return {
            kind: 'repo',
            workspaceId: element.workspaceId,
            folderPath: element.folderPath,
            date: element.date,
            repoName,
            branchLabel,
            sessions: repoSessions,
            commitCount,
            log: element.log,
          };
        });
      }

      const allNoGit = sessions.every((s) => !s.branch || s.branch === '(no git)');
      if (this.groupBy === 'branch' && !allNoGit) {
        const byBranch = new Map<string, Session[]>();
        for (const s of sessions) {
          const branch = s.branch || '(no git)';
          const list = byBranch.get(branch) || [];
          list.push(s);
          byBranch.set(branch, list);
        }
        return Array.from(byBranch.entries()).map<BranchNode>(([branch, branchSessions]) => {
          const commitCount = (element.log.events || []).filter(
            (e) => e.type === 'commit' && (e.branch || '(no git)') === branch
          ).length;
          return {
            kind: 'branch',
            workspaceId: element.workspaceId,
            folderPath: element.folderPath,
            date: element.date,
            repoName: branchSessions[0]?.repo,
            branch,
            sessions: branchSessions,
            commitCount,
            log: element.log,
          };
        });
      }

      return sessions.map<SessionNode>((session) => ({
        kind: 'session',
        workspaceId: element.workspaceId,
        folderPath: element.folderPath,
        date: element.date,
        session,
        log: element.log,
      }));
    }

    if (element.kind === 'repo') {
      const byBranch = new Map<string, Session[]>();
      for (const s of element.sessions) {
        const branch = s.branch || '(no git)';
        const list = byBranch.get(branch) || [];
        list.push(s);
        byBranch.set(branch, list);
      }

      // Only nest a BranchNode inside RepoNode if multiple branches were used in that repo
      if (byBranch.size > 1) {
        return Array.from(byBranch.entries()).map<BranchNode>(([branch, branchSessions]) => {
          const commitCount = (element.log.events || []).filter(
            (e) =>
              e.type === 'commit' &&
              (e.repo || '(local)') === element.repoName &&
              (e.branch || '(no git)') === branch
          ).length;
          return {
            kind: 'branch',
            workspaceId: element.workspaceId,
            folderPath: element.folderPath,
            date: element.date,
            repoName: element.repoName,
            branch,
            sessions: branchSessions,
            commitCount,
            log: element.log,
          };
        });
      }

      const nodes: TimelineNode[] = element.sessions.map<SessionNode>((session) => ({
        kind: 'session',
        workspaceId: element.workspaceId,
        folderPath: element.folderPath,
        date: element.date,
        session,
        log: element.log,
      }));
      const commits = (element.log.events || [])
        .filter((e) => e.type === 'commit' && (e.repo || '(local)') === element.repoName)
        .sort((a, b) => b.time - a.time);
      for (const c of commits) {
        nodes.push({
          kind: 'commit',
          workspaceId: element.workspaceId,
          date: element.date,
          branch: typeof c.branch === 'string' ? c.branch : element.branchLabel,
          hash: typeof c.hash === 'string' ? c.hash : '',
          subject: typeof c.subject === 'string' ? c.subject : String(c.message || 'Commit'),
          time: c.time,
        } as CommitNode);
      }
      return nodes;
    }

    if (element.kind === 'branch') {
      const nodes: TimelineNode[] = element.sessions.map<SessionNode>((session) => ({
        kind: 'session',
        workspaceId: element.workspaceId,
        folderPath: element.folderPath,
        date: element.date,
        session,
        log: element.log,
      }));
      const commits = (element.log.events || [])
        .filter((e) => e.type === 'commit' && (e.branch || '(no git)') === element.branch)
        .sort((a, b) => b.time - a.time);
      for (const c of commits) {
        nodes.push({
          kind: 'commit',
          workspaceId: element.workspaceId,
          date: element.date,
          branch: element.branch,
          hash: typeof c.hash === 'string' ? c.hash : '',
          subject: typeof c.subject === 'string' ? c.subject : String(c.message || 'Commit'),
          time: c.time,
        } as CommitNode);
      }
      return nodes;
    }

    if (element.kind === 'session') {
      let sorted = sortSessionFiles(element.session, element.log);
      // Hide git-ignored files (e.g. local notes folders) recorded on earlier days too.
      if (this.gitTracker && element.folderPath && sorted.length > 0) {
        const folder = element.folderPath;
        const ignored = await this.gitTracker.filterGitIgnored(
          sorted.map((f) => path.join(folder, f.relativePath))
        );
        if (ignored.size > 0) {
          sorted = sorted.filter((f) => !ignored.has(path.join(folder, f.relativePath)));
        }
      }
      const visible = sorted.slice(0, MAX_FILES_PER_SESSION);
      const nodes: TimelineNode[] = await Promise.all(
        visible.map<Promise<FileNode>>(async ({ relativePath, stats }) => {
          const fullPath = element.folderPath
            ? path.join(element.folderPath, relativePath)
            : relativePath;
          let deleted = false;
          if (element.folderPath) {
            try {
              await fs.promises.access(fullPath);
            } catch {
              deleted = true;
            }
          }
          return {
            kind: 'file',
            workspaceId: element.workspaceId,
            folderPath: element.folderPath,
            date: element.date,
            sessionId: element.session.id,
            relativePath,
            stats,
            deleted,
          };
        })
      );

      if (sorted.length > MAX_FILES_PER_SESSION) {
        nodes.push({
          kind: 'moreFiles',
          workspaceId: element.workspaceId,
          date: element.date,
          sessionId: element.session.id,
          remainingCount: sorted.length - MAX_FILES_PER_SESSION,
        });
      }

      const sessionActivity = (element.log.events || []).filter(
        (ev: TimelineEvent) =>
          (ev.type === 'terminal' || ev.type === 'debug' || ev.type === 'task') &&
          ev.time >= element.session.start &&
          ev.time <= element.session.end + 5_000
      );
      if (sessionActivity.length > 0) {
        nodes.push({
          kind: 'activityGroup',
          workspaceId: element.workspaceId,
          date: element.date,
          sessionId: element.session.id,
          events: sessionActivity,
        } as ActivityGroupNode);
      }

      return nodes;
    }

    if (element.kind === 'activityGroup') {
      return element.events.map<ActivityEventNode>((ev, index) => ({
        kind: 'activityEvent',
        workspaceId: element.workspaceId,
        date: element.date,
        sessionId: element.sessionId,
        event: ev,
        index,
      }));
    }

    if (element.kind === 'file') {
      const symbolEntries = Object.entries(element.stats.symbols || {}).sort(
        (a, b) => b[1].edits - a[1].edits
      );
      return symbolEntries.map<SymbolNode>(([symbolPath, stats]) => ({
        kind: 'symbol',
        workspaceId: element.workspaceId,
        folderPath: element.folderPath,
        date: element.date,
        sessionId: element.sessionId,
        relativePath: element.relativePath,
        symbolPath,
        stats,
        deleted: element.deleted,
      }));
    }

    return [];
  }

  private async getDayNodes(workspaceId: string, folderPath: string): Promise<DayNode[]> {
    const todayStr = getLocalDateString();
    const days = await this.store.listDays(workspaceId);
    const recentDays = days.slice(0, MAX_RECENT_DAYS);

    const loaded = await Promise.all(
      recentDays.map(async (date) => {
        if (workspaceId === this.activeWorkspaceId && date === todayStr) {
          const snap = this.activeModel.getSnapshot();
          if (snap.sessions.length > 0 || Object.keys(snap.files).length > 0) {
            return { date, log: snap };
          }
        }
        const log = await this.store.loadDay(workspaceId, date);
        return { date, log };
      })
    );

    const nodes: DayNode[] = [];
    for (const { date, log } of loaded) {
      if (log && (log.sessions.length > 0 || Object.keys(log.files).length > 0)) {
        nodes.push({
          kind: 'day',
          workspaceId,
          folderPath,
          date,
          log,
        });
      }
    }

    // Ensure today's live in-memory activity appears even before first disk flush
    if (
      workspaceId === this.activeWorkspaceId &&
      !nodes.some((n) => n.date === todayStr)
    ) {
      const snap = this.activeModel.getSnapshot();
      if (snap.sessions.length > 0 || Object.keys(snap.files).length > 0) {
        nodes.unshift({
          kind: 'day',
          workspaceId,
          folderPath,
          date: todayStr,
          log: snap,
        });
      }
    }

    return nodes;
  }

  public dispose(): void {
    if (this.throttleTimer) {
      clearTimeout(this.throttleTimer);
      this.throttleTimer = undefined;
    }
    this._onDidChangeTreeData.dispose();
  }
}

function symbolIconId(kind: string): string {
  switch (kind) {
    case 'method':
      return 'symbol-method';
    case 'function':
      return 'symbol-function';
    case 'class':
      return 'symbol-class';
    case 'interface':
      return 'symbol-interface';
    case 'enum':
      return 'symbol-enum';
    case 'constructor':
      return 'symbol-constructor';
    case 'module':
    case 'namespace':
      return 'symbol-namespace';
    case 'struct':
      return 'symbol-struct';
    case 'variable':
    case 'constant':
      return 'symbol-variable';
    default:
      return 'symbol-misc';
  }
}
