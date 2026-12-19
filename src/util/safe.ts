import * as vscode from 'vscode';
import { logger } from './logger';

/**
 * Shared error boundary for every DevLog Studio entry point.
 *
 * - Event handlers: errors are logged (rate-limited) and swallowed, so one bad event never
 *   breaks tracking and the user never sees a popup for background work.
 * - Commands: errors are logged and the user gets one short, non-scary message pointing to the log.
 */

const LOG_INTERVAL_MS = 60_000;
const lastLoggedAt = new Map<string, number>();

/** Logs an error for `name`, at most once per minute per name so a failing hot path can't flood the log. */
export function reportError(name: string, err: unknown): void {
  const now = Date.now();
  const last = lastLoggedAt.get(name) ?? 0;
  if (now - last < LOG_INTERVAL_MS) return;
  lastLoggedAt.set(name, now);
  const detail = err instanceof Error ? err.stack || err.message : String(err);
  logger.error(`[${name}] ${detail}`);
}

/** Wraps a function so sync throws and async rejections are reported instead of escaping. */
export function safeHandler<A extends unknown[]>(
  name: string,
  fn: (...args: A) => unknown
): (...args: A) => void {
  return (...args: A) => {
    try {
      const result = fn(...args);
      if (result && typeof (result as Promise<unknown>).catch === 'function') {
        (result as Promise<unknown>).catch((err) => reportError(name, err));
      }
    } catch (err) {
      reportError(name, err);
    }
  };
}

/**
 * Returns a version of a VS Code event whose listeners are error-safe. Usage:
 *   safeEvent(vscode.workspace.onDidChangeTextDocument, 'onDidChangeTextDocument')((e) => { ... })
 */
export function safeEvent<T>(event: vscode.Event<T>, name: string): vscode.Event<T> {
  return (listener, thisArgs?, disposables?) =>
    event(safeHandler(name, (e: T) => listener.call(thisArgs, e)), undefined, disposables);
}

/** Drop-in replacement for vscode.commands.registerCommand with an error boundary. */
export function registerSafeCommand(
  command: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  callback: (...args: any[]) => unknown
): vscode.Disposable {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return vscode.commands.registerCommand(command, async (...args: any[]) => {
    try {
      return await callback(...args);
    } catch (err) {
      lastLoggedAt.delete(command); // always log user-triggered failures
      reportError(command, err);
      void vscode.window
        .showErrorMessage(`DevLog Studio: "${command.replace('devlogstudio.', '')}" failed. See the log for details.`, 'Show Log')
        .then((choice) => {
          if (choice === 'Show Log') logger.show(false);
        });
      return undefined;
    }
  });
}
