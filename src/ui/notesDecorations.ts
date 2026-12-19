import * as vscode from 'vscode';
import { safeEvent } from '../util/safe';
import { ActivityModel } from '../core/activityModel';
import { reanchorNote, shiftNoteLines } from '../core/noteAnchor';
import { UserNote } from '../core/types';

/**
 * Renders gutter icons, optional inline hints, and interactive hover tooltips for line-anchored
 * user notes, shifts anchors on edits, and re-anchors notes when files are opened.
 */
export class NotesDecorations implements vscode.Disposable {
  private readonly noteDecoration: vscode.TextEditorDecorationType;
  private readonly nextDecoration: vscode.TextEditorDecorationType;
  private readonly staleDecoration: vscode.TextEditorDecorationType;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(
    context: vscode.ExtensionContext,
    private readonly model: ActivityModel,
    private readonly onNotesUpdated?: () => void
  ) {
    this.noteDecoration = vscode.window.createTextEditorDecorationType({
      isWholeLine: true,
      gutterIconPath: context.asAbsolutePath('media/note-icon.svg'),
      gutterIconSize: 'contain',
      overviewRulerColor: '#4FC1FF',
      overviewRulerLane: vscode.OverviewRulerLane.Right,
    });

    this.nextDecoration = vscode.window.createTextEditorDecorationType({
      isWholeLine: true,
      gutterIconPath: context.asAbsolutePath('media/next-icon.svg'),
      gutterIconSize: 'contain',
      overviewRulerColor: '#73C991',
      overviewRulerLane: vscode.OverviewRulerLane.Right,
    });

    this.staleDecoration = vscode.window.createTextEditorDecorationType({
      isWholeLine: true,
      gutterIconPath: context.asAbsolutePath('media/stale-icon.svg'),
      gutterIconSize: 'contain',
      overviewRulerColor: '#CCA700',
      overviewRulerLane: vscode.OverviewRulerLane.Right,
    });

    this.registerListeners();
    this.refreshAllVisibleEditors();
  }

  private registerListeners(): void {
    this.disposables.push(
      safeEvent(vscode.window.onDidChangeVisibleTextEditors, 'onDidChangeVisibleTextEditors')(() => {
        this.refreshAllVisibleEditors();
      }),
      safeEvent(vscode.workspace.onDidOpenTextDocument, 'onDidOpenTextDocument')((doc) => {
        this.reanchorDocumentNotes(doc);
      }),
      safeEvent(vscode.workspace.onDidChangeTextDocument, 'onDidChangeTextDocument')((e) => {
        if (e.document.uri.scheme !== 'file' || e.contentChanges.length === 0) return;
        const rel = vscode.workspace.asRelativePath(e.document.uri, false);
        const notes = this.model.getNotes();
        let anyShifted = false;

        for (const change of e.contentChanges) {
          const newLines = (change.text.match(/\n/g) || []).length;
          const removedLines = change.range.end.line - change.range.start.line;
          const delta = newLines - removedLines;
          if (shiftNoteLines(notes, rel, change.range.end.line, delta)) {
            anyShifted = true;
          }
        }

        if (anyShifted) {
          this.refreshEditorForUri(e.document.uri);
          this.onNotesUpdated?.();
        }
      })
    );
  }

  public reanchorDocumentNotes(doc: vscode.TextDocument): void {
    if (doc.uri.scheme !== 'file') return;
    const rel = vscode.workspace.asRelativePath(doc.uri, false);
    const notes = this.model.getNotes().filter((n) => n.file === rel);
    if (notes.length === 0) return;

    let changed = false;
    for (const note of notes) {
      const res = reanchorNote(
        note,
        (line) => (line >= 0 && line < doc.lineCount ? doc.lineAt(line).text : undefined),
        doc.lineCount
      );
      if (res.moved || res.stale !== Boolean(note.stale)) {
        this.model.updateNote(note.id, { line: res.line, stale: res.stale });
        changed = true;
      }
    }

    if (changed) {
      this.refreshEditorForUri(doc.uri);
      this.onNotesUpdated?.();
    }
  }

  public refreshAllVisibleEditors(): void {
    for (const editor of vscode.window.visibleTextEditors) {
      this.applyToEditor(editor);
    }
  }

  private refreshEditorForUri(uri: vscode.Uri): void {
    const key = uri.toString();
    for (const editor of vscode.window.visibleTextEditors) {
      if (editor.document.uri.toString() === key) {
        this.applyToEditor(editor);
      }
    }
  }

  private applyToEditor(editor: vscode.TextEditor): void {
    if (editor.document.uri.scheme !== 'file') return;
    const rel = vscode.workspace.asRelativePath(editor.document.uri, false);
    const notes = this.model.getNotes().filter((n) => n.file === rel && !n.done);

    if (notes.length === 0) {
      editor.setDecorations(this.noteDecoration, []);
      editor.setDecorations(this.nextDecoration, []);
      editor.setDecorations(this.staleDecoration, []);
      return;
    }

    const showInlineHint = vscode.workspace
      .getConfiguration('devlogstudio')
      .get<boolean>('notes.showInlineHint', true);

    // Group multiple notes on the same line into one decoration with combined hoverMessage
    const byLine = new Map<number, UserNote[]>();
    for (const n of notes) {
      const clamped = Math.max(0, Math.min(n.line, Math.max(0, editor.document.lineCount - 1)));
      const list = byLine.get(clamped) || [];
      list.push(n);
      byLine.set(clamped, list);
    }

    const noteRanges: vscode.DecorationOptions[] = [];
    const nextRanges: vscode.DecorationOptions[] = [];
    const staleRanges: vscode.DecorationOptions[] = [];

    for (const [line, group] of byLine.entries()) {
      const range = editor.document.lineAt(line).range;
      const hover = new vscode.MarkdownString();
      hover.isTrusted = true;

      for (let i = 0; i < group.length; i++) {
        const n = group[i];
        const badge = n.stale ? '⚠ Stale' : n.kind === 'next' ? 'Next Step' : 'Note';
        const args = encodeURIComponent(JSON.stringify([n.id]));
        hover.appendMarkdown(`**${badge}:** ${n.text}\n\n`);
        hover.appendMarkdown(
          `[✓ Mark Done](command:devlogstudio.toggleNoteDoneById?${args}) · ` +
            `[✎ Edit](command:devlogstudio.editNoteById?${args}) · ` +
            `[🗑 Delete](command:devlogstudio.deleteNoteById?${args})`
        );
        if (i < group.length - 1) hover.appendMarkdown('\n\n---\n\n');
      }

      const first = group[0];
      const prefix = first.stale ? '⚠' : first.kind === 'next' ? '▸ Next:' : '📝 Note:';
      const extraCount = group.length > 1 ? ` (+${group.length - 1})` : '';
      const snippet = first.text.length > 48 ? `${first.text.slice(0, 45)}...` : first.text;

      const option: vscode.DecorationOptions = {
        range,
        hoverMessage: hover,
        renderOptions: showInlineHint
          ? {
              after: {
                contentText: `  // ${prefix} ${snippet}${extraCount}`,
                color: new vscode.ThemeColor('editorCodeLens.foreground'),
                margin: '0 0 0 1.5em',
                fontStyle: 'italic',
              },
            }
          : undefined,
      };

      if (group.some((n) => n.stale)) {
        staleRanges.push(option);
      } else if (group.some((n) => n.kind === 'next')) {
        nextRanges.push(option);
      } else {
        noteRanges.push(option);
      }
    }

    editor.setDecorations(this.noteDecoration, noteRanges);
    editor.setDecorations(this.nextDecoration, nextRanges);
    editor.setDecorations(this.staleDecoration, staleRanges);
  }

  public dispose(): void {
    this.noteDecoration.dispose();
    this.nextDecoration.dispose();
    this.staleDecoration.dispose();
    for (const d of this.disposables) {
      d.dispose();
    }
    this.disposables.length = 0;
  }
}
