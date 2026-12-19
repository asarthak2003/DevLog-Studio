import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';

/**
 * VS Code Extension Host integration smoke tests.
 * Run with @vscode/test-cli once installed, verifying real VS Code activation and commands.
 */
export async function runIntegrationSmokeChecks(): Promise<void> {
  const ext = vscode.extensions.getExtension('asarthak2003.devlogstudio');
  assert.ok(ext, 'DevLog Studio extension should be discoverable');

  await ext.activate();
  assert.equal(ext.isActive, true, 'DevLog Studio should activate cleanly');

  const commands = await vscode.commands.getCommands(true);
  assert.ok(commands.includes('devlogstudio.generateStandup'));
  assert.ok(commands.includes('devlogstudio.togglePause'));
  assert.ok(commands.includes('devlogstudio.whatDoesDevLogStore'));
  assert.ok(commands.includes('devlogstudio.reportIssue'));
}
