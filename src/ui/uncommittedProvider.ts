import * as path from 'path';
import * as vscode from 'vscode';
import { GitTracker, UncommittedTouchedFile } from '../tracking/gitTracker';
import { formatDuration } from '../util/time';

export interface UncommittedGroupNode {
  kind: 'uncommittedGroup';
  key: string;
  repoName: string;
  branch: string;
  collapsedByDefault: boolean;
  files: UncommittedTouchedFile[];
}

export interface UncommittedFileNode {
  kind: 'uncommittedFile';
  file: UncommittedTouchedFile;
}

export type UncommittedNode = UncommittedGroupNode | UncommittedFileNode;

/**
 * TreeDataProvider for the "Uncommitted Work" view showing uncommitted Git changes
 * grouped by repo (branch) so multi-repo workspaces stay clean.
 */
export class UncommittedProvider implements vscode.TreeDataProvider<UncommittedNode>, vscode.Disposable {
  private readonly _onDidChangeTreeData = new vscode.EventEmitter<UncommittedNode | undefined>();
  public readonly onDidChangeTreeData = this._onDidChangeTreeData.event;
  private showAll = false;

  constructor(private readonly gitTracker: GitTracker) {}

  public setShowAll(showAll: boolean): void {
    this.showAll = showAll;
    this.refresh();
  }

  public isShowingAll(): boolean {
    return this.showAll;
  }

  public refresh(): void {
    this._onDidChangeTreeData.fire(undefined);
  }

  public getTreeItem(element: UncommittedNode): vscode.TreeItem {
    if (element.kind === 'uncommittedGroup') {
      const prefix = element.repoName ? `${element.repoName} (${element.branch})` : element.branch;
      const item = new vscode.TreeItem(
        `${prefix} · ${element.files.length} ${element.files.length === 1 ? 'file' : 'files'}`,
        element.collapsedByDefault
          ? vscode.TreeItemCollapsibleState.Collapsed
          : vscode.TreeItemCollapsibleState.Expanded
      );
      item.id = `uncommitted-group:${element.key}`;
      item.iconPath = new vscode.ThemeIcon(element.repoName ? 'repo' : 'git-branch');
      return item;
    }

    const fileName = path.basename(element.file.relativePath);
    const item = new vscode.TreeItem(fileName, vscode.TreeItemCollapsibleState.None);
    item.id = `uncommitted-file:${element.file.relativePath}`;
    item.resourceUri = element.file.uri;
    item.iconPath = vscode.ThemeIcon.File;
    const where = element.file.repoName || element.file.branch;
    if (element.file.lastTouch > 0) {
      const agoMs = Math.max(0, Date.now() - element.file.lastTouch);
      item.description = `you edited ${formatDuration(agoMs)} ago`;
      item.tooltip = `${element.file.relativePath} (${where})\nLast touched by you ${formatDuration(agoMs)} ago`;
    } else {
      // Changed in Git, but with no tracked activity today.
      item.description = 'not touched today';
      item.tooltip = `${element.file.relativePath} (${where})\nChanged in Git, but not touched during today's tracked activity`;
    }
    item.command = {
      command: 'git.openChange',
      title: 'Open Changes',
      arguments: [element.file.uri],
    };
    return item;
  }

  public getChildren(element?: UncommittedNode): UncommittedNode[] {
    if (!element) {
      const files = this.gitTracker.getUncommittedTouchedFiles(this.showAll);
      if (files.length === 0) return [];

      const groups = new Map<string, { repoName: string; branch: string; files: UncommittedTouchedFile[] }>();
      for (const f of files) {
        const key = `${f.repoName}::${f.branch}`;
        const existing = groups.get(key) || { repoName: f.repoName, branch: f.branch, files: [] };
        existing.files.push(f);
        groups.set(key, existing);
      }

      const collapsedByDefault = groups.size > 1;
      return Array.from(groups.entries()).map<UncommittedGroupNode>(([key, g]) => ({
        kind: 'uncommittedGroup',
        key,
        repoName: g.repoName,
        branch: g.branch,
        collapsedByDefault,
        files: g.files,
      }));
    }

    if (element.kind === 'uncommittedGroup') {
      return element.files.map<UncommittedFileNode>((file) => ({
        kind: 'uncommittedFile',
        file,
      }));
    }

    return [];
  }

  public dispose(): void {
    this._onDidChangeTreeData.dispose();
  }
}
