import * as os from 'os';
import * as vscode from 'vscode';

const REPO_ISSUES_URL = 'https://github.com/asarthak2003/DevLog-Studio/issues/new';

/**
 * "Report a Bug or Request a Feature…": asks which, then opens the matching GitHub issue form
 * (.github/ISSUE_TEMPLATE/*.yml). Bug reports get the environment fields prefilled.
 * Nothing leaves the machine unless the user submits the form in their browser.
 */
export async function reportIssue(context: vscode.ExtensionContext): Promise<void> {
  const choice = await vscode.window.showQuickPick(
    [
      { label: '$(bug) Report a Bug', detail: 'Something is broken or behaves unexpectedly', type: 'bug' as const },
      { label: '$(lightbulb) Request a Feature', detail: 'Suggest an idea or improvement', type: 'feature' as const },
    ],
    { title: 'DevLog Studio: Feedback', placeHolder: 'What would you like to do? This opens a GitHub form in your browser.' }
  );
  if (!choice) return;

  // Values only, no "#": openExternal re-encodes the URL and "#" would end up double-encoded.
  let params: URLSearchParams;
  if (choice.type === 'bug') {
    const extVersion = (context.extension.packageJSON as { version?: string })?.version || 'unknown';
    params = new URLSearchParams({
      template: 'bug_report.yml',
      title: '[Bug]: ',
      'extension-version': extVersion,
      'vscode-version': vscode.version,
      os: `${os.platform()} ${os.release()} (${os.arch()})`,
      remote: vscode.env.remoteName || 'local',
    });
  } else {
    params = new URLSearchParams({ template: 'feature_request.yml', title: '[Feature]: ' });
  }
  const url = `${REPO_ISSUES_URL}?${params.toString().replace(/\+/g, '%20')}`;
  await vscode.env.openExternal(vscode.Uri.parse(url));
}
