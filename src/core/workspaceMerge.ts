import { WorkspaceInfo } from './types';

/**
 * Pure helpers for "this folder moved, bring its history along" (no vscode import).
 * A workspace's id is a hash of its folder URI, so moving or renaming the folder starts
 * an empty history under a new id. The old history stays under the old id until merged.
 */

function baseName(p: string): string {
  const parts = p.replace(/\\/g, '/').replace(/\/+$/, '').split('/');
  return (parts[parts.length - 1] || '').toLowerCase();
}

/**
 * Old workspaces that look like earlier locations of `current`: same folder name, a different
 * id, history on disk, and a recorded folder that no longer exists. Most recent first.
 * `folderExists` and `hasHistory` are answered by the caller (file system access).
 */
export function findMovedWorkspaceCandidates(
  current: { id: string; name: string },
  all: WorkspaceInfo[],
  folderExists: (folderPath: string) => boolean,
  hasHistory: (id: string) => boolean,
  dismissed: ReadonlySet<string> = new Set()
): WorkspaceInfo[] {
  const wanted = current.name.toLowerCase();
  return all
    .filter(
      (w) =>
        w.id !== current.id &&
        w.id !== 'no-workspace' &&
        !dismissed.has(w.id) &&
        !!w.folderPath &&
        (baseName(w.folderPath) === wanted || w.name.toLowerCase() === wanted) &&
        !folderExists(w.folderPath) &&
        hasHistory(w.id)
    )
    .sort((a, b) => b.lastSeen - a.lastSeen);
}

/**
 * Target file name for a day file being merged in. Keeps the original name unless it is
 * taken, then adds a "-mN" suffix to the session part ("2026-01-02.abc.json" → "2026-01-02.abc-m1.json"),
 * which still matches the store's "<date>.<session>.json[.gz]" pattern.
 */
export function mergedDayFileName(name: string, taken: ReadonlySet<string>): string {
  if (!taken.has(name)) return name;
  const m = name.match(/^(\d{4}-\d{2}-\d{2})\.(.+?)(\.json(?:\.gz)?)$/);
  if (!m) return name;
  for (let n = 1; n < 1000; n++) {
    const candidate = `${m[1]}.${m[2]}-m${n}${m[3]}`;
    if (!taken.has(candidate)) return candidate;
  }
  return name;
}
