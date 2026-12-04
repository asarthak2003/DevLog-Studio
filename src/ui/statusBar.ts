import * as vscode from 'vscode';
import { ActivityModel } from '../core/activityModel';
import { formatDuration } from '../util/time';
import { getDayActiveMs } from './timelineProvider';

const REFRESH_INTERVAL_MS = 60_000;
const MIN_UPDATE_THROTTLE_MS = 15_000;

/**
 * Manages the DevLog Studio status bar item showing today's tracked active time
 * and paused state indicator.
 */
export class StatusBarController implements vscode.Disposable {
  private readonly item: vscode.StatusBarItem;
  private readonly timer: NodeJS.Timeout;
  private lastUpdatedAt = 0;

  constructor(private readonly activityModel: ActivityModel) {
    this.item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 10);
    this.item.command = 'devlogstudio.openTimeline';
    this.update(true);
    this.item.show();

    this.timer = setInterval(() => {
      this.update(true);
    }, REFRESH_INTERVAL_MS);
  }

  public update(force = false): void {
    const now = Date.now();
    if (!force && now - this.lastUpdatedAt < MIN_UPDATE_THROTTLE_MS) {
      return;
    }
    this.lastUpdatedAt = now;

    const paused = this.activityModel.isTrackingPaused();
    const snapshot = this.activityModel.getSnapshot();
    const activeMs = getDayActiveMs(snapshot);
    const filesCount = Object.keys(snapshot.files).length;

    let totalEdits = 0;
    for (const stats of Object.values(snapshot.files)) {
      totalEdits += stats.editCount;
    }

    if (paused) {
      this.item.text = '$(debug-pause) Paused';
      this.item.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
    } else {
      this.item.text = `$(history) ${formatDuration(activeMs)}`;
      this.item.backgroundColor = undefined;
    }

    const tooltip = new vscode.MarkdownString();
    tooltip.appendMarkdown(`**DevLog Studio**\n\n`);
    tooltip.appendMarkdown(`- Status: **${paused ? 'Paused' : 'Tracking'}**\n`);
    tooltip.appendMarkdown(`- Active today: \`${formatDuration(activeMs)}\`\n`);
    tooltip.appendMarkdown(`- Files touched: \`${filesCount}\` · Edits: \`${totalEdits}\`\n`);
    tooltip.appendMarkdown(`- Sessions: \`${snapshot.sessions.length}\`\n\n`);
    tooltip.appendMarkdown(`*Click to open Timeline*`);
    this.item.tooltip = tooltip;
  }

  public dispose(): void {
    clearInterval(this.timer);
    this.item.dispose();
  }
}
