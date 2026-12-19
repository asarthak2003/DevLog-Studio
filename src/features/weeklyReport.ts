import * as vscode from 'vscode';
import { ActivityModel } from '../core/activityModel';
import { buildWeeklyReport, renderWeeklyReportMarkdown, weekStartOf } from '../core/weeklyReport';
import { Store } from '../storage/store';
import { getLocalDateString } from '../util/time';
import { loadWorkspaceDays } from './history';

/** "Weekly Report…": this week or last week, opened as a rendered Markdown preview. */
export async function runWeeklyReport(
  store: Store,
  activityModel: ActivityModel,
  workspaceId: string,
  workspaceName: string
): Promise<void> {
  const thisWeek = weekStartOf(getLocalDateString());
  const lastWeekDate = new Date();
  lastWeekDate.setDate(lastWeekDate.getDate() - 7);
  const lastWeek = weekStartOf(getLocalDateString(lastWeekDate));

  const pick = await vscode.window.showQuickPick(
    [
      { label: 'This week', description: `from ${thisWeek}`, start: thisWeek },
      { label: 'Last week', description: `from ${lastWeek}`, start: lastWeek },
    ],
    { title: 'DevLog Studio: Weekly Report', placeHolder: 'Which week?' }
  );
  if (!pick) return;

  // Load the chosen week plus the one before it, for the comparison.
  const prevStartDate = new Date(Number(pick.start.slice(0, 4)), Number(pick.start.slice(5, 7)) - 1, Number(pick.start.slice(8, 10)) - 7);
  const endDate = new Date(prevStartDate);
  endDate.setDate(endDate.getDate() + 13);
  await store.flush();
  const days = await loadWorkspaceDays(
    store,
    activityModel,
    workspaceId,
    getLocalDateString(prevStartDate),
    getLocalDateString(endDate)
  );

  const markdown = renderWeeklyReportMarkdown(buildWeeklyReport(days, pick.start), workspaceName);
  const doc = await vscode.workspace.openTextDocument({ content: markdown, language: 'markdown' });
  await vscode.commands.executeCommand('markdown.showPreview', doc.uri);
}
