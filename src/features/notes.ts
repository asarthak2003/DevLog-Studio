import * as vscode from 'vscode';
import { ActivityModel } from '../core/activityModel';
import { hashAnchorLine } from '../core/noteAnchor';
import { UserNote } from '../core/types';
import { GitTracker } from '../tracking/gitTracker';

/**
 * Prompts the user to add a line-anchored note or next step at the active editor cursor.
 */
export async function addNoteAtCursor(
  model: ActivityModel,
  gitTracker: GitTracker | undefined,
  defaultKind: 'note' | 'next',
  onChanged: () => void
): Promise<UserNote | undefined> {
  const editor = vscode.window.activeTextEditor;
  if (!editor || editor.document.uri.scheme !== 'file') {
    vscode.window.showInformationMessage('DevLog Studio: Open a workspace file to attach a note.');
    return undefined;
  }

  const prompt =
    defaultKind === 'next'
      ? 'Next step for this line'
      : 'Note for this line (prefix with ! to mark as a Next Step)';

  const rawInput = await vscode.window.showInputBox({
    prompt,
    placeHolder: defaultKind === 'next' ? 'e.g., Wire refresh token retry here' : 'e.g., !Finish validation',
  });

  if (!rawInput || !rawInput.trim()) {
    return undefined;
  }

  let text = rawInput.trim();
  let kind: 'note' | 'next' = defaultKind;
  if (kind === 'note' && text.startsWith('!')) {
    kind = 'next';
    text = text.slice(1).trim();
    if (!text) return undefined;
  }

  const line = editor.selection.active.line;
  const storeAnchorText = vscode.workspace
    .getConfiguration('devlogstudio')
    .get<boolean>('notes.storeAnchorText', true);

  // Only a one-way hash of the line is stored, never the code text.
  const lineText = editor.document.lineAt(line).text.trim();
  const anchorHash = storeAnchorText && lineText ? hashAnchorLine(lineText) : undefined;

  const relativePath = vscode.workspace.asRelativePath(editor.document.uri, false);
  const branch = gitTracker ? gitTracker.getRepoForUri(editor.document.uri).branch : model.getCurrentBranch();

  const note: UserNote = {
    id: `note_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    createdAt: Date.now(),
    file: relativePath,
    line,
    anchorText: '',
    anchorHash,
    text,
    kind,
    done: false,
    branch: branch && branch !== '(no git)' ? branch : undefined,
    stale: false,
  };

  model.addNote(note);
  onChanged();
  return note;
}
