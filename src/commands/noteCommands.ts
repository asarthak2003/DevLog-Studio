import * as path from 'path';
import * as vscode from 'vscode';
import { ActivityModel } from '../core/activityModel';
import { addNoteAtCursor } from '../features/notes';
import { GitTracker } from '../tracking/gitTracker';
import { NotesDecorations } from '../ui/notesDecorations';
import { NotesProvider, NoteTreeItemNode } from '../ui/notesProvider';
import { StatusBarController } from '../ui/statusBar';
import { logger } from '../util/logger';

export interface NoteCommandDeps {
  activityModel: ActivityModel;
  gitTracker: GitTracker;
  notesProvider: NotesProvider;
  notesDecorations: NotesDecorations;
  statusBar: StatusBarController;
  folderPath: string;
  markDirty: () => void;
}

export function registerNoteCommands(deps: NoteCommandDeps): vscode.Disposable[] {
  const {
    activityModel,
    gitTracker,
    notesProvider,
    notesDecorations,
    statusBar,
    folderPath,
    markDirty,
  } = deps;

  const refreshAll = () => {
    markDirty();
    notesProvider.refresh();
    notesDecorations.refreshAllVisibleEditors();
    statusBar.update(true);
  };

  return [
    vscode.commands.registerCommand('devlogstudio.addNote', async () => {
      const added = await addNoteAtCursor(activityModel, gitTracker, 'note', refreshAll);
      if (added) {
        vscode.window.showInformationMessage(
          `DevLog Studio: ${added.kind === 'next' ? 'Next step' : 'Note'} saved.`
        );
      }
    }),

    vscode.commands.registerCommand('devlogstudio.addNextStep', async () => {
      const added = await addNoteAtCursor(activityModel, gitTracker, 'next', refreshAll);
      if (added) {
        vscode.window.showInformationMessage('DevLog Studio: Next step saved.');
      }
    }),

    vscode.commands.registerCommand('devlogstudio.toggleNoteDone', (node?: NoteTreeItemNode) => {
      if (!node || node.kind !== 'userNote') return;
      activityModel.updateNote(node.note.id, { done: !node.note.done });
      refreshAll();
    }),

    vscode.commands.registerCommand('devlogstudio.editNote', async (node?: NoteTreeItemNode) => {
      if (!node || node.kind !== 'userNote') return;
      const updatedText = await vscode.window.showInputBox({
        prompt: 'Edit note text',
        value: node.note.text,
      });
      if (!updatedText || !updatedText.trim()) return;
      activityModel.updateNote(node.note.id, { text: updatedText.trim() });
      markDirty();
      notesProvider.refresh();
      notesDecorations.refreshAllVisibleEditors();
    }),

    vscode.commands.registerCommand('devlogstudio.deleteNote', (node?: NoteTreeItemNode) => {
      if (!node || node.kind !== 'userNote') return;
      activityModel.deleteNote(node.note.id);
      refreshAll();
    }),

    vscode.commands.registerCommand('devlogstudio.openNote', async (uri?: vscode.Uri, line = 0) => {
      if (!uri) return;
      try {
        const doc = await vscode.workspace.openTextDocument(uri);
        const clamped = Math.max(0, Math.min(line, Math.max(0, doc.lineCount - 1)));
        const pos = new vscode.Position(clamped, 0);
        const range = new vscode.Range(pos, pos);
        const editor = await vscode.window.showTextDocument(doc, { selection: range, preview: false });
        editor.revealRange(range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
      } catch (err) {
        logger.warn('Failed to open note location', err);
      }
    }),

    vscode.commands.registerCommand('devlogstudio.toggleNoteDoneById', (noteId?: string) => {
      if (!noteId) return;
      const existing = activityModel.getNotes().find((n) => n.id === noteId);
      if (!existing) return;
      activityModel.updateNote(noteId, { done: !existing.done });
      refreshAll();
    }),

    vscode.commands.registerCommand('devlogstudio.editNoteById', async (noteId?: string) => {
      if (!noteId) return;
      const existing = activityModel.getNotes().find((n) => n.id === noteId);
      if (!existing) return;
      const updatedText = await vscode.window.showInputBox({
        prompt: 'Edit note text',
        value: existing.text,
      });
      if (!updatedText || !updatedText.trim()) return;
      activityModel.updateNote(noteId, { text: updatedText.trim() });
      markDirty();
      notesProvider.refresh();
      notesDecorations.refreshAllVisibleEditors();
    }),

    vscode.commands.registerCommand('devlogstudio.deleteNoteById', (noteId?: string) => {
      if (!noteId) return;
      if (activityModel.deleteNote(noteId)) {
        refreshAll();
      }
    }),

    vscode.commands.registerCommand('devlogstudio.deleteNoteAtCursor', () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor || editor.document.uri.scheme !== 'file') return;
      const rel = vscode.workspace.asRelativePath(editor.document.uri, false);
      const line = editor.selection.active.line;
      const matching = activityModel.getNotes().filter((n) => n.file === rel && n.line === line && !n.done);
      if (matching.length === 0) {
        vscode.window.showInformationMessage('DevLog Studio: No active note on the current line.');
        return;
      }
      for (const n of matching) {
        activityModel.deleteNote(n.id);
      }
      refreshAll();
      vscode.window.showInformationMessage(`DevLog Studio: Removed ${matching.length} note(s) from line ${line + 1}.`);
    }),

    vscode.commands.registerCommand('devlogstudio.toggleNoteDoneAtCursor', () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor || editor.document.uri.scheme !== 'file') return;
      const rel = vscode.workspace.asRelativePath(editor.document.uri, false);
      const line = editor.selection.active.line;
      const matching = activityModel.getNotes().filter((n) => n.file === rel && n.line === line && !n.done);
      if (matching.length === 0) {
        vscode.window.showInformationMessage('DevLog Studio: No active note on the current line.');
        return;
      }
      for (const n of matching) {
        activityModel.updateNote(n.id, { done: true });
      }
      refreshAll();
    }),

    vscode.commands.registerCommand('devlogstudio.manageNotes', async () => {
      const notes = activityModel.getNotes();
      if (notes.length === 0) {
        vscode.window.showInformationMessage('DevLog Studio: No saved notes yet.');
        return;
      }
      const picks = notes.map((n) => ({
        label: `${n.done ? '$(pass-filled)' : n.kind === 'next' ? '$(arrow-circle-right)' : '$(note)'} ${n.text}`,
        description: `${n.file}:${n.line + 1}${n.stale ? ' (stale)' : ''}`,
        note: n,
      }));
      const picked = await vscode.window.showQuickPick(picks, {
        placeHolder: 'Select a note to jump to its line',
        matchOnDescription: true,
      });
      if (!picked) return;
      const fullPath = folderPath ? path.join(folderPath, picked.note.file) : picked.note.file;
      await vscode.commands.executeCommand('devlogstudio.openNote', vscode.Uri.file(fullPath), picked.note.line);
    }),
  ];
}
