import * as vscode from 'vscode';
import { ActivityModel } from '../core/activityModel';
import { CURRENT_SCHEMA_VERSION } from '../storage/schema';
import { Store } from '../storage/store';
import { getLocalDateString } from '../util/time';

export function isWorkspaceIgnored(
  workspaceId: string,
  folderPath: string,
  ignoredWorkspaces: string[]
): boolean {
  if (!ignoredWorkspaces || ignoredWorkspaces.length === 0) return false;
  const normFolder = folderPath.toLowerCase();
  return ignoredWorkspaces.some((entry) => {
    const trimmed = entry.trim();
    if (!trimmed) return false;
    return trimmed === workspaceId || (normFolder && trimmed.toLowerCase() === normFolder);
  });
}

/**
 * Opens an untitled Markdown report detailing exactly what DevLog Studio stores and where.
 */
export async function showWhatDoesDevLogStore(
  store: Store,
  workspaceId: string,
  workspaceName: string
): Promise<void> {
  const config = vscode.workspace.getConfiguration('devlogstudio');
  const terminalMode = config.get<string>('terminal.mode', 'off');
  const storeAnchorText = config.get<boolean>('notes.storeAnchorText', true);
  const retentionDays = config.get<number>('retentionDays', 90);
  const ignoredWorkspaces = config.get<string[]>('ignoreWorkspaces', []);

  const storagePath = store.getStorageUri().fsPath;
  const today = getLocalDateString();

  const content = [
    `# What Does DevLog Studio Store?`,
    ``,
    `**100% Local-Only Guarantee:** DevLog Studio makes **zero network requests**, collects **zero telemetry**, and never uploads or shares your data.`,
    ``,
    `## 1. Where Data Lives`,
    `- **Storage Folder:** \`${storagePath}\``,
    `- **Current Workspace:** \`${workspaceName}\` (\`${workspaceId}\`)`,
    `- **Daily Log File Pattern:** \`data/${workspaceId}/${today}.<sessionId>.json\``,
    `- **Monthly Summaries (>${retentionDays} days):** \`summaries/${workspaceId}/YYYY-MM.json\``,
    ``,
    `## 2. Exact Fields Stored (Schema v${CURRENT_SCHEMA_VERSION})`,
    `- **Sessions:** \`id\`, \`start\`, \`end\`, \`activeMs\`, \`branch\`, \`repo\`, \`files[]\``,
    `- **File Metrics:** relative path, \`activeMs\`, \`editCount\`, \`linesAdded\`, \`linesRemoved\`, \`firstTouch\`, \`lastTouch\`, \`lastCursor\` (line/col), \`lastVisibleRange\``,
    `- **Symbols (when enabled):** symbol name path (e.g. \`TokenStore.refresh\`), \`kind\`, \`edits\`, \`lastTouch\`, \`lastKnownLine\``,
    `- **Events:** Git \`commit\` (short hash + first-line subject) / \`push\` / \`branchSwitch\`, \`debug\` session duration, \`task\` name/exit code, and redacted \`terminal\` commands (only if opted in)`,
    `- **Notes:** note text, line number, \`kind\` (\`note\` / \`next\`), \`done\`, and an optional \`anchorHash\` (a one-way SHA-256 fingerprint of the anchored line; the code itself is never stored)`,
    ``,
    `## 3. Active Privacy Settings`,
    `- \`devlogstudio.terminal.mode\`: \`${terminalMode}\` *(off by default)*`,
    `- \`devlogstudio.notes.storeAnchorText\`: \`${storeAnchorText}\``,
    `- \`devlogstudio.ignoreWorkspaces\`: \`${ignoredWorkspaces.length}\` excluded workspace(s)`,
    ``,
    `## 4. What Is NEVER Stored`,
    `- Full source file contents or diffs`,
    `- Terminal output / stdout / stderr`,
    `- Passwords, tokens, or credentials (automatically redacted before storage)`,
  ].join('\n');

  const doc = await vscode.workspace.openTextDocument({ content, language: 'markdown' });
  await vscode.window.showTextDocument(doc, { preview: false });
}

export async function stopTrackingCurrentWorkspace(
  workspaceId: string,
  workspaceName: string,
  folderPath: string,
  activityModel: ActivityModel,
  onStopped: () => void
): Promise<void> {
  const confirmation = await vscode.window.showWarningMessage(
    `Stop tracking "${workspaceName}" (${workspaceId}) in DevLog Studio?`,
    { modal: true },
    'Stop Tracking Workspace'
  );
  if (confirmation !== 'Stop Tracking Workspace') return;

  const config = vscode.workspace.getConfiguration('devlogstudio');
  const current = config.get<string[]>('ignoreWorkspaces', []);
  const entry = folderPath || workspaceId;
  if (!current.includes(workspaceId) && !current.includes(entry)) {
    await config.update('ignoreWorkspaces', [...current, entry], vscode.ConfigurationTarget.Global);
  }

  activityModel.setPaused(true);
  onStopped();
  vscode.window.showInformationMessage(
    `DevLog Studio: Tracking stopped for "${workspaceName}". You can re-enable it in Settings (devlogstudio.ignoreWorkspaces).`
  );
}
