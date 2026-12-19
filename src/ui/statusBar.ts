import * as vscode from 'vscode';
import { ActivityModel } from '../core/activityModel';
import { GitTracker } from '../tracking/gitTracker';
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
  private lastPausedContext: boolean | undefined;

  constructor(
    private readonly activityModel: ActivityModel,
    private readonly gitTracker?: GitTracker
  ) {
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
    if (paused !== this.lastPausedContext) {
      // Drives which Pause/Resume icon the Timeline title bar shows.
      this.lastPausedContext = paused;
      void vscode.commands.executeCommand('setContext', 'devlogstudio.paused', paused);
    }
    const snapshot = this.activityModel.getSnapshot();
    const activeMs = getDayActiveMs(snapshot);
    const filesCount = Object.keys(snapshot.files).length;
    const branch = this.gitTracker ? this.gitTracker.getCurrentBranch() : this.activityModel.getCurrentBranch();
    const uncommittedCount = this.gitTracker ? this.gitTracker.getUncommittedTouchedFiles().length : 0;
    const openNextSteps = this.activityModel.getOpenNextStepsCount();
    const needsReviewCount = this.activityModel.getFilesNeedingReview().length;

    let totalEdits = 0;
    for (const stats of Object.values(snapshot.files)) {
      totalEdits += stats.editCount;
    }

    if (paused) {
      this.item.text = '$(debug-pause) Paused';
      this.item.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
    } else {
      const dirtyDot = uncommittedCount > 0 ? ' $(circle-filled)' : '';
      this.item.text = `$(history) ${formatDuration(activeMs)}${dirtyDot}`;
      this.item.backgroundColor = undefined;
    }

    const tooltip = new vscode.MarkdownString();
    tooltip.appendMarkdown(`**DevLog Studio**\n\n`);
    tooltip.appendMarkdown(`- Status: **${paused ? 'Paused' : 'Tracking'}**\n`);
    if (branch) {
      tooltip.appendMarkdown(`- Branch: \`${branch}\`\n`);
    }
    tooltip.appendMarkdown(`- Active today: \`${formatDuration(activeMs)}\`\n`);
    tooltip.appendMarkdown(`- Files touched: \`${filesCount}\` · Edits: \`${totalEdits}\`\n`);
    tooltip.appendMarkdown(`- Sessions: \`${snapshot.sessions.length}\`\n`);
    if (uncommittedCount > 0) {
      tooltip.appendMarkdown(`- Uncommitted touched files: \`${uncommittedCount}\`\n`);
    }
    if (openNextSteps > 0) {
      tooltip.appendMarkdown(`- Open next steps: \`${openNextSteps}\`\n`);
    }
    if (needsReviewCount > 0) {
      tooltip.appendMarkdown(`- Files needing review (AI/Assisted): \`${needsReviewCount}\`\n`);
    }
    tooltip.appendMarkdown(`\n*Click to open Timeline*`);
    this.item.tooltip = tooltip;
  }

  public dispose(): void {
    clearInterval(this.timer);
    this.item.dispose();
  }
}
