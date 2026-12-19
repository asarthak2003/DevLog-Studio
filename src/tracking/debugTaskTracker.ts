import * as vscode from 'vscode';
import { safeEvent } from '../util/safe';
import { ActivityModel } from '../core/activityModel';
import { classifyCommand } from '../core/classify';

interface ActiveDebug {
  startTime: number;
  name: string;
  debugType: string;
  breakpoints: number;
}

interface ActiveTask {
  startTime: number;
  name: string;
  source: string;
  exitCode?: number;
}

/**
 * Tracks VS Code debug sessions and task executions locally.
 */
export class DebugTaskTracker implements vscode.Disposable {
  private readonly activeDebug = new Map<vscode.DebugSession, ActiveDebug>();
  private readonly activeTasks = new Map<vscode.TaskExecution, ActiveTask>();
  private readonly disposables: vscode.Disposable[] = [];

  constructor(
    private readonly model: ActivityModel,
    private readonly onEventRecorded?: () => void
  ) {
    this.registerListeners();
  }

  private registerListeners(): void {
    this.disposables.push(
      safeEvent(vscode.debug.onDidStartDebugSession, 'onDidStartDebugSession')((session) => {
        if (this.model.isTrackingPaused()) return;
        this.activeDebug.set(session, {
          startTime: Date.now(),
          name: session.name,
          debugType: session.type,
          breakpoints: vscode.debug.breakpoints.length,
        });
      }),

      safeEvent(vscode.debug.onDidTerminateDebugSession, 'onDidTerminateDebugSession')((session) => {
        const entry = this.activeDebug.get(session);
        this.activeDebug.delete(session);
        if (!entry || this.model.isTrackingPaused()) return;

        const endTime = Date.now();
        this.model.recordEvent({
          type: 'debug',
          time: endTime,
          name: entry.name,
          debugType: entry.debugType,
          durationMs: Math.max(0, endTime - entry.startTime),
          breakpoints: entry.breakpoints,
          branch: this.model.getCurrentBranch(),
        });
        this.onEventRecorded?.();
      }),

      safeEvent(vscode.tasks.onDidStartTask, 'onDidStartTask')((e) => {
        if (this.model.isTrackingPaused()) return;
        this.activeTasks.set(e.execution, {
          startTime: Date.now(),
          name: e.execution.task.name,
          source: e.execution.task.source,
        });
      }),

      safeEvent(vscode.tasks.onDidEndTaskProcess, 'onDidEndTaskProcess')((e) => {
        const entry = this.activeTasks.get(e.execution);
        if (entry) {
          entry.exitCode = e.exitCode;
        }
      }),

      safeEvent(vscode.tasks.onDidEndTask, 'onDidEndTask')((e) => {
        const entry = this.activeTasks.get(e.execution);
        this.activeTasks.delete(e.execution);
        if (!entry || this.model.isTrackingPaused()) return;

        const endTime = Date.now();
        this.model.recordEvent({
          type: 'task',
          time: endTime,
          name: entry.name,
          source: entry.source,
          exitCode: entry.exitCode,
          durationMs: Math.max(0, endTime - entry.startTime),
          category: classifyCommand(entry.name),
          branch: this.model.getCurrentBranch(),
        });
        this.onEventRecorded?.();
      })
    );
  }

  public dispose(): void {
    this.activeDebug.clear();
    this.activeTasks.clear();
    for (const d of this.disposables) {
      d.dispose();
    }
    this.disposables.length = 0;
  }
}
