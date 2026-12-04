import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { ActivityModel } from '../core/activityModel';
import { DayLog, FileStats, Session } from '../core/types';
import { Store } from '../storage/store';
import { formatDayLabel, formatDuration, formatRange, getLocalDateString } from '../util/time';
import { DayNode, FileNode, ProjectNode, SessionNode, TimelineNode } from './timelineNodes';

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
  for (const [relativePath, stats] of Object.entries(log.files)) {
    if (stats.lastTouch >= session.start && stats.firstTouch <= session.end) {
      items.push({ relativePath, stats });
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

  constructor(
    private readonly store: Store,
    private readonly activeWorkspaceId: string,
    private readonly activeWorkspaceFolder: string,
    private readonly activeModel: ActivityModel
  ) {}

  public attachTreeView(treeView: vscode.TreeView<TimelineNode>): vscode.Disposable {
    this.treeView = treeView;
    this.updateViewHeader();

    return treeView.onDidChangeVisibility((e) => {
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

      case 'session': {
        const range = formatRange(element.session.start, element.session.end);
        const activeMs = getSessionActiveMs(element.session, element.log);
        const item = new vscode.TreeItem(
          range,
          vscode.TreeItemCollapsibleState.Expanded
        );
        item.id = `day:${element.workspaceId}:${element.date}/session:${element.session.id}`;
        item.description = `(${formatDuration(activeMs)})`;
        item.iconPath = new vscode.ThemeIcon('clock');
        item.contextValue = 'session';
        return item;
      }

      case 'file': {
        const fileName = path.basename(element.relativePath);
        const item = new vscode.TreeItem(fileName, vscode.TreeItemCollapsibleState.None);
        item.id = `day:${element.workspaceId}:${element.date}/session:${element.sessionId}/file:${element.relativePath}`;

        const parts = [formatDuration(element.stats.activeMs)];
        if (element.stats.linesAdded > 0 || element.stats.linesRemoved > 0) {
          parts.push(`+${element.stats.linesAdded} −${element.stats.linesRemoved}`);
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
        item.contextValue = 'file';

        const tooltip = new vscode.MarkdownString();
        tooltip.appendMarkdown(`**${element.relativePath}**\n\n`);
        tooltip.appendMarkdown(`- Active time: \`${formatDuration(element.stats.activeMs)}\`\n`);
        tooltip.appendMarkdown(`- Edits: \`${element.stats.editCount}\`\n`);
        tooltip.appendMarkdown(`- Lines: \`+${element.stats.linesAdded}\` / \`−${element.stats.linesRemoved}\``);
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
        } else {
          item.command = {
            command: 'vscode.open',
            title: 'Open File',
            arguments: [fileUri],
          };
        }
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
      return sessions.map<SessionNode>((session) => ({
        kind: 'session',
        workspaceId: element.workspaceId,
        folderPath: element.folderPath,
        date: element.date,
        session,
        log: element.log,
      }));
    }

    if (element.kind === 'session') {
      const sorted = sortSessionFiles(element.session, element.log);
      const visible = sorted.slice(0, MAX_FILES_PER_SESSION);
      const nodes: TimelineNode[] = visible.map<FileNode>(({ relativePath, stats }) => {
        const fullPath = element.folderPath
          ? path.join(element.folderPath, relativePath)
          : relativePath;
        const deleted = element.folderPath ? !fs.existsSync(fullPath) : false;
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
      });

      if (sorted.length > MAX_FILES_PER_SESSION) {
        nodes.push({
          kind: 'moreFiles',
          workspaceId: element.workspaceId,
          date: element.date,
          sessionId: element.session.id,
          remainingCount: sorted.length - MAX_FILES_PER_SESSION,
        });
      }
      return nodes;
    }

    return [];
  }

  private async getDayNodes(workspaceId: string, folderPath: string): Promise<DayNode[]> {
    const todayStr = getLocalDateString();
    const days = await this.store.listDays(workspaceId);
    const recentDays = days.slice(0, MAX_RECENT_DAYS);
    const nodes: DayNode[] = [];

    for (const date of recentDays) {
      let log: DayLog | null = null;
      if (workspaceId === this.activeWorkspaceId && date === todayStr) {
        const snap = this.activeModel.getSnapshot();
        if (snap.sessions.length > 0 || Object.keys(snap.files).length > 0) {
          log = snap;
        }
      }
      if (!log) {
        log = await this.store.loadDay(workspaceId, date);
      }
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
