import * as path from 'path';
import * as vscode from 'vscode';
import { ActivityModel } from '../core/activityModel';
import { UserNote } from '../core/types';

export interface NoteTreeItemNode {
  kind: 'userNote';
  note: UserNote;
  folderPath: string;
}

/**
 * TreeDataProvider for the "Notes & Next Steps" sidebar view.
 * Sorts unfinished next-steps first, then open notes, then completed items.
 */
export class NotesProvider implements vscode.TreeDataProvider<NoteTreeItemNode>, vscode.Disposable {
  private readonly _onDidChangeTreeData = new vscode.EventEmitter<NoteTreeItemNode | undefined>();
  public readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  constructor(
    private readonly model: ActivityModel,
    private readonly folderPath: string
  ) {}

  public refresh(): void {
    this._onDidChangeTreeData.fire(undefined);
  }

  public getTreeItem(element: NoteTreeItemNode): vscode.TreeItem {
    const { note } = element;
    const item = new vscode.TreeItem(note.text, vscode.TreeItemCollapsibleState.None);
    item.id = `note:${note.id}`;
    item.description = `${path.basename(note.file)}:${note.line + 1}`;
    item.contextValue = note.done ? 'noteDone' : 'noteOpen';

    if (note.done) {
      item.iconPath = new vscode.ThemeIcon('pass-filled');
    } else if (note.stale) {
      item.iconPath = new vscode.ThemeIcon('warning');
    } else if (note.kind === 'next') {
      item.iconPath = new vscode.ThemeIcon('arrow-circle-right');
    } else {
      item.iconPath = new vscode.ThemeIcon('note');
    }

    const tooltip = new vscode.MarkdownString();
    tooltip.appendMarkdown(`**${note.kind === 'next' ? 'Next Step' : 'Note'}**${note.done ? ' *(done)*' : ''}\n\n`);
    tooltip.appendMarkdown(`${note.text}\n\n`);
    tooltip.appendMarkdown(`- File: \`${note.file}:${note.line + 1}\`\n`);
    if (note.branch) {
      tooltip.appendMarkdown(`- Branch: \`${note.branch}\`\n`);
    }
    if (note.stale) {
      tooltip.appendMarkdown(`- *Anchor line changed; click to inspect nearby*`);
    }
    item.tooltip = tooltip;

    const fullPath = element.folderPath ? path.join(element.folderPath, note.file) : note.file;
    item.command = {
      command: 'devlogstudio.openNote',
      title: 'Open Note Location',
      arguments: [vscode.Uri.file(fullPath), note.line],
    };

    return item;
  }

  public getChildren(element?: NoteTreeItemNode): NoteTreeItemNode[] {
    if (element) return [];

    const notes = [...this.model.getNotes()];
    notes.sort((a, b) => {
      if (a.done !== b.done) return a.done ? 1 : -1;
      if (a.kind !== b.kind) return a.kind === 'next' ? -1 : 1;
      return b.createdAt - a.createdAt;
    });

    return notes.map((note) => ({
      kind: 'userNote',
      note,
      folderPath: this.folderPath,
    }));
  }

  public dispose(): void {
    this._onDidChangeTreeData.dispose();
  }
}
