import * as vscode from 'vscode';
import { Store } from '../storage/store';
import { logger } from '../util/logger';

export const WELCOME_SHOWN_KEY = 'devlogstudio.welcomeShown';

/**
 * Opens the Get Started walkthrough once, on the first activation after install.
 * VS Code already opens it after a Marketplace install from the Extensions view; this also covers
 * installs from the command line, a .vsix or Settings Sync. People upgrading from an earlier
 * version (they already have recorded history) are marked as welcomed without being interrupted.
 */
export async function maybeShowWelcome(context: vscode.ExtensionContext, store: Store): Promise<void> {
  // Synced, so a user who has seen it once doesn't get it again on every new machine.
  context.globalState.setKeysForSync([WELCOME_SHOWN_KEY]);
  if (context.globalState.get<boolean>(WELCOME_SHOWN_KEY)) return;
  await context.globalState.update(WELCOME_SHOWN_KEY, true);

  try {
    for (const ws of await store.listWorkspaces()) {
      if ((await store.listDays(ws.id)).length > 0) return; // existing user
    }
    await vscode.commands.executeCommand(
      'workbench.action.openWalkthrough',
      `${context.extension.id}#devlogstudio.gettingStarted`,
      false
    );
  } catch (err) {
    logger.warn('Could not open the Get Started walkthrough', err);
  }
}
