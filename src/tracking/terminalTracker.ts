import * as vscode from 'vscode';
import { safeEvent } from '../util/safe';
import { ActivityModel } from '../core/activityModel';
import { classifyCommand } from '../core/classify';
import { DEFAULT_EXCLUDED_COMMANDS, redactCommand, TerminalTrackingMode } from '../core/redact';
import { logger } from '../util/logger';

const TERMINAL_CONSENT_KEY = 'devlogstudio.terminalConsentPrompted';

interface PendingExecution {
  startTime: number;
  rawCommand: string;
  isLowConfidence: boolean;
  cwd?: string;
}

/**
 * Shell-integration terminal command listener with layered secret redaction.
 * Off by default; requires explicit opt-in.
 */
export class TerminalTracker implements vscode.Disposable {
  private readonly pending = new Map<vscode.TerminalShellExecution, PendingExecution>();
  private readonly disposables: vscode.Disposable[] = [];
  private readonly warnedPatterns = new Set<string>();

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly model: ActivityModel,
    private readonly onEventRecorded?: () => void
  ) {
    this.registerListeners();
  }

  private getConfig(): {
    mode: TerminalTrackingMode;
    extraPatterns: string[];
    excludeCommands: string[];
  } {
    const config = vscode.workspace.getConfiguration('devlogstudio');
    const mode = config.get<TerminalTrackingMode>('terminal.mode', 'off');
    const extraPatterns = config.get<string[]>('terminal.redactPatterns', []);
    const excludeCommands = config.get<string[]>('terminal.excludeCommands', DEFAULT_EXCLUDED_COMMANDS);
    return { mode, extraPatterns, excludeCommands };
  }

  private registerListeners(): void {
    this.disposables.push(
      safeEvent(vscode.window.onDidStartTerminalShellExecution, 'onDidStartTerminalShellExecution')((e) => {
        if (this.model.isTrackingPaused()) return;
        const { mode } = this.getConfig();
        if (mode === 'off') return;

        const isLowConfidence =
          e.execution.commandLine.confidence === vscode.TerminalShellExecutionCommandLineConfidence.Low;
        const cwd = e.execution.cwd
          ? vscode.workspace.asRelativePath(e.execution.cwd, false)
          : undefined;

        this.pending.set(e.execution, {
          startTime: Date.now(),
          rawCommand: e.execution.commandLine.value,
          isLowConfidence,
          cwd,
        });
      }),

      safeEvent(vscode.window.onDidEndTerminalShellExecution, 'onDidEndTerminalShellExecution')((e) => {
        const entry = this.pending.get(e.execution);
        this.pending.delete(e.execution);
        if (!entry || this.model.isTrackingPaused()) return;

        const { mode, extraPatterns, excludeCommands } = this.getConfig();
        if (mode === 'off') return;

        const effectiveMode: TerminalTrackingMode =
          entry.isLowConfidence && mode === 'full' ? 'namesOnly' : mode;

        const redacted = redactCommand(entry.rawCommand, {
          mode: effectiveMode,
          extraPatterns,
          excludeCommands,
          onInvalidPattern: (pat) => {
            if (!this.warnedPatterns.has(pat)) {
              this.warnedPatterns.add(pat);
              logger.warn(`Invalid terminal.redactPatterns regex ignored: "${pat}"`);
            }
          },
        });

        if (!redacted) return;

        const endTime = Date.now();
        this.model.recordEvent({
          type: 'terminal',
          time: endTime,
          command: redacted,
          cwd: entry.cwd,
          exitCode: e.exitCode,
          durationMs: Math.max(0, endTime - entry.startTime),
          category: classifyCommand(redacted),
          branch: this.model.getCurrentBranch(),
        });

        this.onEventRecorded?.();
      }),

      safeEvent(vscode.window.onDidOpenTerminal, 'onDidOpenTerminal')(() => {
        this.maybePromptConsent().catch((err) => logger.warn('Terminal consent prompt error', err));
      })
    );
  }

  public async maybePromptConsent(): Promise<void> {
    const alreadyPrompted = this.context.globalState.get<boolean>(TERMINAL_CONSENT_KEY, false);
    if (alreadyPrompted) return;

    const { mode } = this.getConfig();
    if (mode !== 'off') {
      await this.context.globalState.update(TERMINAL_CONSENT_KEY, true);
      return;
    }

    await this.context.globalState.update(TERMINAL_CONSENT_KEY, true);
    const choice = await vscode.window.showInformationMessage(
      'DevLog Studio: Track terminal command activity locally? (Secrets are redacted; off by default)',
      'Keep Off (Default)',
      'Command Names Only',
      'Full (Redacted)'
    );

    if (choice === 'Command Names Only') {
      await vscode.workspace
        .getConfiguration('devlogstudio')
        .update('terminal.mode', 'namesOnly', vscode.ConfigurationTarget.Global);
    } else if (choice === 'Full (Redacted)') {
      await vscode.workspace
        .getConfiguration('devlogstudio')
        .update('terminal.mode', 'full', vscode.ConfigurationTarget.Global);
    }
  }

  public dispose(): void {
    this.pending.clear();
    for (const d of this.disposables) {
      d.dispose();
    }
    this.disposables.length = 0;
  }
}
