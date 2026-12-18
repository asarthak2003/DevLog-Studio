import * as vscode from 'vscode';
import { ActivityModel } from '../core/activityModel';
import { AnySymbolLike, findContainingSymbol, shiftDirtyLines } from '../core/symbolResolver';
import { logger } from '../util/logger';

const MAX_FILE_LINES = 20_000;
const NO_PROVIDER_TTL_MS = 5 * 60_000;
const MAX_CACHED_DOCS = 10;

interface CachedSymbols {
  version: number;
  symbols: AnySymbolLike[];
}

/**
 * Debounced AST symbol resolution tracker using VS Code's built-in
 * document symbol provider (`vscode.executeDocumentSymbolProvider`).
 */
export class SymbolTracker implements vscode.Disposable {
  private readonly dirtyLinesByUri = new Map<string, number[]>();
  private readonly relativePathByUri = new Map<string, string>();
  private readonly timersByUri = new Map<string, NodeJS.Timeout>();
  private readonly cacheByUri = new Map<string, CachedSymbols>();
  private readonly noProviderUntil = new Map<string, number>();

  private enabled: boolean;
  private debounceMs: number;
  private providerRequestCount = 0;

  constructor(
    private readonly model: ActivityModel,
    options: { enabled?: boolean; debounceMs?: number } = {},
    private readonly onSymbolsUpdated?: () => void
  ) {
    this.enabled = options.enabled ?? true;
    this.debounceMs = Math.max(200, options.debounceMs ?? 1500);
  }

  public updateConfig(enabled: boolean, debounceMs: number): void {
    this.enabled = enabled;
    this.debounceMs = Math.max(200, debounceMs);
  }

  public getProviderRequestCount(): number {
    return this.providerRequestCount;
  }

  public onDocumentClosed(uri: vscode.Uri): void {
    const uriKey = uri.toString();
    const timer = this.timersByUri.get(uriKey);
    if (timer) {
      clearTimeout(timer);
      this.timersByUri.delete(uriKey);
    }
    this.dirtyLinesByUri.delete(uriKey);
    this.cacheByUri.delete(uriKey);
  }

  public onEdit(
    document: vscode.TextDocument,
    changes: readonly vscode.TextDocumentContentChangeEvent[],
    relativePath: string
  ): void {
    if (!this.enabled || this.model.isTrackingPaused() || changes.length === 0) {
      return;
    }

    if (document.lineCount > MAX_FILE_LINES) {
      return;
    }

    const blockedUntil = this.noProviderUntil.get(document.languageId);
    if (blockedUntil && Date.now() < blockedUntil) {
      return;
    }

    const uriKey = document.uri.toString();
    let lines = this.dirtyLinesByUri.get(uriKey) || [];

    for (const change of changes) {
      const newLines = (change.text.match(/\n/g) || []).length;
      const removedLines = change.range.end.line - change.range.start.line;
      const delta = newLines - removedLines;
      lines = shiftDirtyLines(lines, change.range.end.line, delta);
      lines.push(change.range.start.line);
    }

    this.dirtyLinesByUri.set(uriKey, lines);
    this.relativePathByUri.set(uriKey, relativePath);

    const existingTimer = this.timersByUri.get(uriKey);
    if (existingTimer) {
      clearTimeout(existingTimer);
    }

    const timer = setTimeout(() => {
      this.timersByUri.delete(uriKey);
      this.resolveForUri(uriKey, document).catch((err) => {
        logger.warn('Symbol resolution error', err);
      });
    }, this.debounceMs);

    this.timersByUri.set(uriKey, timer);
  }

  private async resolveForUri(uriKey: string, document: vscode.TextDocument): Promise<void> {
    const lines = this.dirtyLinesByUri.get(uriKey);
    const relativePath = this.relativePathByUri.get(uriKey);
    this.dirtyLinesByUri.delete(uriKey);

    if (document.isClosed || !lines || lines.length === 0 || !relativePath || this.model.isTrackingPaused()) {
      return;
    }

    let symbols: AnySymbolLike[] | undefined;
    const cached = this.cacheByUri.get(uriKey);
    if (cached && cached.version === document.version) {
      // Refresh LRU position
      this.cacheByUri.delete(uriKey);
      this.cacheByUri.set(uriKey, cached);
      symbols = cached.symbols;
    } else {
      try {
        this.providerRequestCount += 1;
        const result = await vscode.commands.executeCommand<AnySymbolLike[] | undefined>(
          'vscode.executeDocumentSymbolProvider',
          document.uri
        );
        if (!result || result.length === 0) {
          this.noProviderUntil.set(document.languageId, Date.now() + NO_PROVIDER_TTL_MS);
          return;
        }
        symbols = result;
        this.cacheByUri.delete(uriKey);
        this.cacheByUri.set(uriKey, { version: document.version, symbols });
        if (this.cacheByUri.size > MAX_CACHED_DOCS) {
          const oldestKey = this.cacheByUri.keys().next().value;
          if (oldestKey) {
            this.cacheByUri.delete(oldestKey);
          }
        }
      } catch {
        // Language server not ready or crashed; fail silently
        return;
      }
    }

    const counts = new Map<string, { kind: string; count: number; line: number }>();
    for (const line of lines) {
      const resolved = findContainingSymbol(symbols, line);
      if (!resolved) {
        continue;
      }
      const existing = counts.get(resolved.namePath);
      if (!existing) {
        counts.set(resolved.namePath, { kind: resolved.kind, count: 1, line: resolved.line });
      } else {
        existing.count += 1;
        existing.line = resolved.line;
      }
    }

    if (counts.size === 0) {
      return;
    }

    const now = Date.now();
    for (const [namePath, info] of counts.entries()) {
      this.model.recordSymbolEdit(relativePath, namePath, info.kind, info.count, info.line, now);
    }

    this.onSymbolsUpdated?.();
  }

  public dispose(): void {
    for (const timer of this.timersByUri.values()) {
      clearTimeout(timer);
    }
    this.timersByUri.clear();
    this.dirtyLinesByUri.clear();
    this.relativePathByUri.clear();
    this.cacheByUri.clear();
    this.noProviderUntil.clear();
  }
}
