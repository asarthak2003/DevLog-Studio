import * as vscode from 'vscode';
import { ActivityModel } from '../core/activityModel';
import { listBranches, renderBranchSummaryMarkdown, summarizeBranch } from '../core/branchSummary';
import { Store } from '../storage/store';
import { GitTracker } from '../tracking/gitTracker';
import { formatDuration } from '../util/time';
import { loadWorkspaceDays } from './history';

/**
 * "Summarize Branch…": everything recorded on one branch, as a paste-ready PR description.
 * `branchArg` skips the picker (used by History Search and the Timeline branch menu).
 */
export async function runSummarizeBranch(
  store: Store,
  activityModel: ActivityModel,
  workspaceId: string,
  workspaceName: string,
  gitTracker: GitTracker | undefined,
  branchArg?: unknown
): Promise<void> {
  const days = await loadWorkspaceDays(store, activityModel, workspaceId);
  const branches = listBranches(days);
  if (branches.length === 0) {
    vscode.window.showInformationMessage('DevLog Studio: No branch activity recorded yet.');
    return;
  }

  let branch = typeof branchArg === 'string' ? branchArg : branchFromNode(branchArg);
  if (!branch) {
    const current = gitTracker?.getCurrentBranch();
    const items = branches.map((b) => ({
      label: `$(git-branch) ${b.name}`,
      description: b.name === current ? 'current' : '',
      detail: `${formatDuration(b.activeMs)} active · last worked ${new Date(b.lastActive).toLocaleDateString()}`,
      name: b.name,
    }));
    items.sort((a, b) => (a.name === current ? -1 : b.name === current ? 1 : 0));
    const picked = await vscode.window.showQuickPick(items, {
      title: 'DevLog Studio: Summarize Branch',
      placeHolder: 'Pick a branch to summarize (e.g. for a pull request description)',
      matchOnDetail: true,
    });
    if (!picked) return;
    branch = picked.name;
  }

  const summary = summarizeBranch(days, branch);
  if (!summary) {
    vscode.window.showInformationMessage(`DevLog Studio: No activity recorded on "${branch}".`);
    return;
  }

  const markdown = renderBranchSummaryMarkdown(summary, workspaceName);
  await vscode.env.clipboard.writeText(markdown);
  const doc = await vscode.workspace.openTextDocument({ content: markdown, language: 'markdown' });
  await vscode.window.showTextDocument(doc, { preview: false });
  vscode.window.showInformationMessage(`DevLog Studio: Summary of "${branch}" copied to clipboard.`);
}

/** Accepts a Timeline branch node passed from a context menu. */
function branchFromNode(node: unknown): string | undefined {
  if (node && typeof node === 'object' && (node as { kind?: string }).kind === 'branch') {
    const b = (node as { branch?: unknown }).branch;
    return typeof b === 'string' ? b : undefined;
  }
  return undefined;
}
