import * as fs from 'fs';
import * as vscode from 'vscode';
import { findMovedWorkspaceCandidates } from '../core/workspaceMerge';
import { WorkspaceInfo } from '../core/types';
import { Store } from '../storage/store';
import { logger } from '../util/logger';
import { getLocalDateString } from '../util/time';

const DISMISSED_KEY = 'devlogstudio.dismissedMoveCandidates';

function describe(w: WorkspaceInfo): string {
  const seen = w.lastSeen ? `last opened ${new Date(w.lastSeen).toLocaleDateString()}` : 'unknown last use';
  return `${w.folderPath || w.name} (${seen})`;
}

/**
 * Startup check: if this folder has no past history but an old workspace with the same folder
 * name points to a folder that no longer exists, offer to bring that history here.
 */
export async function checkForMovedWorkspace(
  context: vscode.ExtensionContext,
  store: Store,
  current: { id: string; name: string },
  onMerged: () => void
): Promise<void> {
  if (current.id === 'no-workspace') return;
  const today = getLocalDateString();
  const ownDays = await store.listDays(current.id);
  if (ownDays.some((d) => d !== today)) return; // already has its own history

  const all = await store.listWorkspaces();
  const withHistory = new Set<string>();
  for (const w of all) {
    if ((await store.listDays(w.id)).length > 0) withHistory.add(w.id);
  }
  const dismissed = new Set(context.globalState.get<string[]>(DISMISSED_KEY, []));
  const [candidate] = findMovedWorkspaceCandidates(
    current,
    all,
    (p) => {
      try {
        return fs.existsSync(p);
      } catch {
        return true; // when unsure, don't suggest
      }
    },
    (id) => withHistory.has(id),
    dismissed
  );
  if (!candidate) return;

  const choice = await vscode.window.showInformationMessage(
    `DevLog Studio: "${current.name}" looks like it moved from ${candidate.folderPath}. Bring its history here?`,
    'Bring History',
    'Not Now',
    "Don't Ask Again"
  );
  if (choice === "Don't Ask Again") {
    dismissed.add(candidate.id);
    await context.globalState.update(DISMISSED_KEY, Array.from(dismissed));
    return;
  }
  if (choice !== 'Bring History') return;
  await doMerge(store, candidate, current, onMerged);
}

/** Manual command: pick any other recorded workspace and merge its history into this one. */
export async function runMergeWorkspaceHistory(
  store: Store,
  current: { id: string; name: string },
  onMerged: () => void
): Promise<void> {
  if (current.id === 'no-workspace') {
    vscode.window.showWarningMessage('DevLog Studio: Open a folder first; history is merged into the open folder.');
    return;
  }
  const others = (await store.listWorkspaces()).filter((w) => w.id !== current.id);
  if (others.length === 0) {
    vscode.window.showInformationMessage('DevLog Studio: No other workspaces have recorded history.');
    return;
  }
  const items = await Promise.all(
    others.map(async (w) => {
      const days = await store.listDays(w.id);
      const missing = w.folderPath && !fs.existsSync(w.folderPath);
      return {
        label: `${missing ? '$(warning) ' : '$(folder) '}${w.name}`,
        description: missing ? 'folder no longer exists' : '',
        detail: `${days.length} recorded day${days.length === 1 ? '' : 's'} · ${describe(w)}`,
        ws: w,
      };
    })
  );
  const picked = await vscode.window.showQuickPick(items, {
    title: `DevLog Studio: Merge History into "${current.name}"`,
    placeHolder: 'Pick the workspace whose history should move here (e.g. the folder before it was moved)',
    matchOnDetail: true,
  });
  if (!picked) return;

  const confirm = await vscode.window.showWarningMessage(
    `Move all DevLog history of "${picked.ws.name}" into "${current.name}"?`,
    { modal: true, detail: `${describe(picked.ws)}\n\nThe old workspace entry is removed afterwards. This can't be undone.` },
    'Merge History'
  );
  if (confirm !== 'Merge History') return;
  await doMerge(store, picked.ws, current, onMerged);
}

async function doMerge(
  store: Store,
  from: WorkspaceInfo,
  to: { id: string; name: string },
  onMerged: () => void
): Promise<void> {
  try {
    await store.flush();
    const result = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: 'DevLog Studio: Merging history…' },
      () => store.mergeWorkspaceHistory(from.id, to.id)
    );
    onMerged();
    vscode.window.showInformationMessage(
      `DevLog Studio: Brought ${result.files} day file${result.files === 1 ? '' : 's'}${result.months ? ` and ${result.months} monthly summar${result.months === 1 ? 'y' : 'ies'}` : ''} from "${from.name}" into "${to.name}".`
    );
  } catch (err) {
    logger.error('Workspace history merge failed', err);
    vscode.window.showErrorMessage('DevLog Studio: Merging history failed. Nothing was deleted; see the log for details.');
  }
}
