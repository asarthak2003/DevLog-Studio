import * as vscode from 'vscode';
import { hasLegacyAnchorText } from '../core/noteAnchor';
import { mergedDayFileName } from '../core/workspaceMerge';
import { DayLog, MonthlySummary, UserNote, WorkspaceIndex, WorkspaceInfo } from '../core/types';
import { logger } from '../util/logger';
import { getLocalDateString } from '../util/time';
import { compactDayLog, gunzipJson, gzipJson } from './compact';
import { combineMonthlySummaries, mergeDayLogs } from './merge';
import { migrateDayLog } from './migrate';

/** Marker written once the legacy note-anchor cleanup has finished for a storage folder. */
export const ANCHOR_SCRUB_MARKER = 'anchor-scrub-v1.done';

export class Store implements vscode.Disposable {
  private baseStorageUri: vscode.Uri;
  private readonly fallbackStorageUri: vscode.Uri;
  private sessionId: string;
  private flushTimer: NodeJS.Timeout | null = null;
  private flushPromise: Promise<void> | null = null;
  private isDirty = false;
  private pendingLogProvider: (() => DayLog | null) | null = null;
  private activeWorkspaceId = 'default';

  constructor(fallbackStorageUri: vscode.Uri, sessionId: string, customStoragePath?: string) {
    this.fallbackStorageUri = fallbackStorageUri;
    const trimmed = customStoragePath?.trim();
    this.baseStorageUri = trimmed ? vscode.Uri.file(trimmed) : fallbackStorageUri;
    this.sessionId = sessionId;
    this.startWriteBehindTimer();
  }

  public getStorageUri(): vscode.Uri {
    return this.baseStorageUri;
  }

  public setPendingLogProvider(workspaceId: string, provider: () => DayLog | null): void {
    this.activeWorkspaceId = workspaceId;
    this.pendingLogProvider = provider;
  }

  public markDirty(): void {
    this.isDirty = true;
  }

  private startWriteBehindTimer(): void {
    this.flushTimer = setInterval(() => {
      if (this.isDirty) {
        this.flush().catch((err) => {
          logger.warn('Background store flush failed', err);
        });
      }
    }, 30000);
  }

  public async init(workspaceInfo?: WorkspaceInfo): Promise<void> {
    try {
      await vscode.workspace.fs.createDirectory(this.baseStorageUri);
      const dataUri = vscode.Uri.joinPath(this.baseStorageUri, 'data');
      const summariesUri = vscode.Uri.joinPath(this.baseStorageUri, 'summaries');
      await vscode.workspace.fs.createDirectory(dataUri);
      await vscode.workspace.fs.createDirectory(summariesUri);

      if (workspaceInfo) {
        await this.updateWorkspaceIndex(workspaceInfo);
      }
    } catch (err) {
      if (this.baseStorageUri.toString() !== this.fallbackStorageUri.toString()) {
        logger.warn(
          `Custom storagePath "${this.baseStorageUri.fsPath}" is invalid or unwritable; falling back to globalStorage.`,
          err
        );
        this.baseStorageUri = this.fallbackStorageUri;
        vscode.window.showWarningMessage(
          'DevLog Studio: Custom storagePath could not be accessed; using default VS Code storage.'
        );
        await this.init(workspaceInfo);
        return;
      }
      logger.error('Failed to initialize DevLog Studio storage directories', err);
    }
  }

  public async updateWorkspaceIndex(info: WorkspaceInfo): Promise<void> {
    const indexUri = vscode.Uri.joinPath(this.baseStorageUri, 'index.json');
    let index: WorkspaceIndex = { workspaces: {} };

    try {
      const bytes = await vscode.workspace.fs.readFile(indexUri);
      index = JSON.parse(Buffer.from(bytes).toString('utf-8'));
    } catch {
      // index.json does not exist yet; default empty
    }

    index.workspaces[info.id] = { ...info, lastSeen: Date.now() };

    const payload = Buffer.from(JSON.stringify(index, null, 2), 'utf-8');
    await this.atomicWrite(indexUri, payload);
  }

  public async listWorkspaces(): Promise<WorkspaceInfo[]> {
    const map = new Map<string, WorkspaceInfo>();
    const indexUri = vscode.Uri.joinPath(this.baseStorageUri, 'index.json');
    try {
      const bytes = await vscode.workspace.fs.readFile(indexUri);
      const index = JSON.parse(Buffer.from(bytes).toString('utf-8')) as WorkspaceIndex;
      for (const info of Object.values(index.workspaces || {})) {
        map.set(info.id, info);
      }
    } catch {
      // index.json may not exist yet
    }

    // Also discover any workspace folders on disk in data/ not present in index.json
    try {
      const dataRoot = vscode.Uri.joinPath(this.baseStorageUri, 'data');
      const entries = await vscode.workspace.fs.readDirectory(dataRoot);
      for (const [name, type] of entries) {
        if (type === vscode.FileType.Directory && !map.has(name)) {
          map.set(name, {
            id: name,
            name: name === 'no-workspace' ? '(No Workspace)' : `Workspace (${name})`,
            folderPath: '',
            lastSeen: 0,
          });
        }
      }
    } catch {
      // data/ may not exist yet
    }

    return Array.from(map.values()).sort((a, b) => b.lastSeen - a.lastSeen);
  }

  private async atomicWrite(targetUri: vscode.Uri, bytes: Uint8Array): Promise<void> {
    const tmpUri = vscode.Uri.parse(`${targetUri.toString()}.tmp`);
    await vscode.workspace.fs.writeFile(tmpUri, bytes);
    await vscode.workspace.fs.rename(tmpUri, targetUri, { overwrite: true });
  }

  /**
   * Saves the current window's log atomically to disk.
   */
  public async save(workspaceId: string, date: string, data: DayLog): Promise<void> {
    const folderUri = vscode.Uri.joinPath(this.baseStorageUri, 'data', workspaceId);
    await vscode.workspace.fs.createDirectory(folderUri);

    const fileName = `${date}.${this.sessionId}.json`;
    const targetUri = vscode.Uri.joinPath(folderUri, fileName);
    const bytes = Buffer.from(JSON.stringify(data), 'utf-8');

    await this.atomicWrite(targetUri, bytes);
    this.isDirty = false;
  }

  /**
   * Loads and merges all session logs for a given date and workspace.
   * Transparently reads both .json and .json.gz files.
   */
  public async loadDay(workspaceId: string, date: string): Promise<DayLog | null> {
    const folderUri = vscode.Uri.joinPath(this.baseStorageUri, 'data', workspaceId);
    let entries: [string, vscode.FileType][] = [];

    try {
      entries = await vscode.workspace.fs.readDirectory(folderUri);
    } catch {
      return null;
    }

    const dayFiles = entries.filter(
      ([name, type]) =>
        type === vscode.FileType.File &&
        name.startsWith(`${date}.`) &&
        (name.endsWith('.json') || name.endsWith('.json.gz')) &&
        !name.includes('.tmp') &&
        !name.includes('.corrupt')
    );

    if (dayFiles.length === 0) {
      return null;
    }

    const loadedLogs: DayLog[] = [];

    for (const [name] of dayFiles) {
      const fileUri = vscode.Uri.joinPath(folderUri, name);
      try {
        const bytes = await vscode.workspace.fs.readFile(fileUri);
        const parsed = name.endsWith('.json.gz')
          ? await gunzipJson(bytes)
          : JSON.parse(Buffer.from(bytes).toString('utf-8'));
        const validated = migrateDayLog(parsed);
        loadedLogs.push(validated);
      } catch (err) {
        logger.warn(`Corrupt file detected at ${fileUri.fsPath}. Quarantining...`, err);
        const corruptUri = vscode.Uri.parse(`${fileUri.toString()}.corrupt-${Date.now()}`);
        try {
          await vscode.workspace.fs.rename(fileUri, corruptUri, { overwrite: true });
        } catch {
          // ignore rename failure
        }
      }
    }

    if (loadedLogs.length === 0) {
      return null;
    }

    return mergeDayLogs(loadedLogs);
  }

  public async loadToday(workspaceId: string): Promise<DayLog | null> {
    const today = getLocalDateString();
    return this.loadDay(workspaceId, today);
  }

  /**
   * Loads unfinished notes from recent prior days so next steps and open notes
   * persist across weekends and restarts.
   */
  public async loadOpenNotesFromRecentDays(workspaceId: string, maxDays = 14): Promise<UserNote[]> {
    const today = getLocalDateString();
    const days = await this.listDays(workspaceId);
    const priorDays = days.filter((d) => d < today).slice(0, maxDays);
    const openNotes = new Map<string, UserNote>();

    for (const date of priorDays) {
      const log = await this.loadDay(workspaceId, date);
      if (!log?.notes) continue;
      for (const note of log.notes) {
        if (!note.done && !openNotes.has(note.id)) {
          openNotes.set(note.id, { ...note });
        }
      }
    }

    return Array.from(openNotes.values());
  }

  public async listDays(workspaceId: string): Promise<string[]> {
    const folderUri = vscode.Uri.joinPath(this.baseStorageUri, 'data', workspaceId);
    let entries: [string, vscode.FileType][] = [];

    try {
      entries = await vscode.workspace.fs.readDirectory(folderUri);
    } catch {
      return [];
    }

    const dates = new Set<string>();
    for (const [name, type] of entries) {
      if (type === vscode.FileType.File && (name.endsWith('.json') || name.endsWith('.json.gz'))) {
        const match = name.match(/^(\d{4}-\d{2}-\d{2})\./);
        if (match) {
          dates.add(match[1]);
        }
      }
    }

    return Array.from(dates).sort().reverse();
  }

  public async flush(): Promise<void> {
    if (!this.pendingLogProvider) {
      return;
    }

    if (this.flushPromise) {
      return this.flushPromise;
    }

    this.flushPromise = (async () => {
      try {
        const currentLog = this.pendingLogProvider?.();
        if (currentLog) {
          await this.save(this.activeWorkspaceId, currentLog.date, currentLog);
          logger.debug(`Flushed DevLog Studio data to disk for ${currentLog.date}`);
        }
      } finally {
        this.flushPromise = null;
      }
    })();

    return this.flushPromise;
  }

  public async exportAll(workspaceId: string): Promise<Record<string, unknown>> {
    await this.flush();

    const days = await this.listDays(workspaceId);
    const dayRecords: Record<string, DayLog> = {};

    for (const d of days) {
      const merged = await this.loadDay(workspaceId, d);
      if (merged) {
        dayRecords[d] = merged;
      }
    }

    const summaries: MonthlySummary[] = [];
    try {
      const summaryDir = vscode.Uri.joinPath(this.baseStorageUri, 'summaries', workspaceId);
      const entries = await vscode.workspace.fs.readDirectory(summaryDir);
      for (const [name, type] of entries) {
        if (type === vscode.FileType.File && (name.endsWith('.json') || name.endsWith('.json.gz'))) {
          const bytes = await vscode.workspace.fs.readFile(vscode.Uri.joinPath(summaryDir, name));
          const parsed = name.endsWith('.json.gz')
            ? await gunzipJson<MonthlySummary>(bytes)
            : (JSON.parse(Buffer.from(bytes).toString('utf-8')) as MonthlySummary);
          summaries.push(parsed);
        }
      }
    } catch {
      // No monthly summaries yet
    }

    return {
      exportedAt: new Date().toISOString(),
      workspaceId,
      daysCount: days.length,
      days: dayRecords,
      summariesCount: summaries.length,
      summaries,
    };
  }

  /**
   * Compacts and gzips closed daily .json logs older than compressAfterDays into .json.gz.
   * Never touches today's active date so multi-window writes remain safe.
   */
  public async compressClosedDays(
    workspaceId: string,
    compressAfterDays = 1,
    minTouchSeconds = 5
  ): Promise<number> {
    const folderUri = vscode.Uri.joinPath(this.baseStorageUri, 'data', workspaceId);
    let entries: [string, vscode.FileType][] = [];
    try {
      entries = await vscode.workspace.fs.readDirectory(folderUri);
    } catch {
      return 0;
    }

    const todayStr = getLocalDateString();
    const todayMs = Date.parse(`${todayStr}T00:00:00Z`);
    const minDays = Math.max(1, compressAfterDays);
    let compressedCount = 0;

    for (const [name, type] of entries) {
      if (
        type !== vscode.FileType.File ||
        !name.endsWith('.json') ||
        name.includes('.tmp') ||
        name.includes('.corrupt')
      ) {
        continue;
      }

      const match = name.match(/^(\d{4}-\d{2}-\d{2})\./);
      if (!match) continue;
      const dateStr = match[1];
      if (dateStr >= todayStr) continue;

      const fileMs = Date.parse(`${dateStr}T00:00:00Z`);
      const ageDays = Math.floor((todayMs - fileMs) / (24 * 60 * 60 * 1000));
      if (ageDays < minDays) continue;

      const rawUri = vscode.Uri.joinPath(folderUri, name);
      const gzUri = vscode.Uri.joinPath(folderUri, `${name}.gz`);
      try {
        const bytes = await vscode.workspace.fs.readFile(rawUri);
        const parsed = migrateDayLog(JSON.parse(Buffer.from(bytes).toString('utf-8')));
        const compacted = compactDayLog(parsed, minTouchSeconds, ageDays);
        const gzBytes = await gzipJson(compacted);
        await this.atomicWrite(gzUri, gzBytes);
        await vscode.workspace.fs.delete(rawUri, { useTrash: false });
        compressedCount += 1;
      } catch (err) {
        logger.warn(`Failed to compress ${name}`, err);
      }
    }

    return compressedCount;
  }

  /**
   * One-time privacy cleanup: rewrites past day files (.json and .json.gz, every workspace)
   * whose notes still carry legacy raw `anchorText`, replacing it with a one-way hash.
   * Today's files are skipped (they are rewritten by their own window on the next flush).
   * Writes a marker file only when every file was handled, so failures are retried next startup.
   */
  public async scrubLegacyNoteAnchors(): Promise<number> {
    const markerUri = vscode.Uri.joinPath(this.baseStorageUri, ANCHOR_SCRUB_MARKER);
    try {
      await vscode.workspace.fs.stat(markerUri);
      return 0; // already done
    } catch {
      // marker missing: run the cleanup
    }

    const dataRoot = vscode.Uri.joinPath(this.baseStorageUri, 'data');
    let workspaces: [string, vscode.FileType][] = [];
    try {
      workspaces = await vscode.workspace.fs.readDirectory(dataRoot);
    } catch {
      workspaces = []; // no data yet
    }

    const todayStr = getLocalDateString();
    let rewritten = 0;
    let failures = 0;

    for (const [wsName, wsType] of workspaces) {
      if (wsType !== vscode.FileType.Directory) continue;
      const folderUri = vscode.Uri.joinPath(dataRoot, wsName);
      let entries: [string, vscode.FileType][] = [];
      try {
        entries = await vscode.workspace.fs.readDirectory(folderUri);
      } catch {
        failures++;
        continue;
      }

      for (const [name, type] of entries) {
        const isGz = name.endsWith('.json.gz');
        if (
          type !== vscode.FileType.File ||
          !(isGz || name.endsWith('.json')) ||
          name.includes('.tmp') ||
          name.includes('.corrupt')
        ) {
          continue;
        }
        const match = name.match(/^(\d{4}-\d{2}-\d{2})\./);
        if (!match || match[1] >= todayStr) continue;

        const fileUri = vscode.Uri.joinPath(folderUri, name);
        try {
          const bytes = await vscode.workspace.fs.readFile(fileUri);
          const raw = isGz ? await gunzipJson(bytes) : JSON.parse(Buffer.from(bytes).toString('utf-8'));
          if (!hasLegacyAnchorText(raw)) continue;

          const cleaned = migrateDayLog(raw); // replaces anchorText with anchorHash
          const out = isGz ? await gzipJson(cleaned) : Buffer.from(JSON.stringify(cleaned), 'utf-8');
          await this.atomicWrite(fileUri, out);
          rewritten++;
        } catch (err) {
          // Unreadable files are left for loadDay() to quarantine; retry the rest next startup.
          logger.warn(`Note anchor cleanup skipped ${fileUri.fsPath}`, err);
          failures++;
        }
      }
    }

    if (failures === 0) {
      await this.atomicWrite(markerUri, Buffer.from(new Date().toISOString(), 'utf-8'));
    }
    return rewritten;
  }

  /**
   * Copies existing index.json, data/, and summaries/ to a new storage folder.
   */
  public async migrateToFolder(targetFolderUri: vscode.Uri, deleteOld: boolean): Promise<void> {
    await this.flush();
    await vscode.workspace.fs.createDirectory(targetFolderUri);

    const copyIfExists = async (rel: string) => {
      const src = vscode.Uri.joinPath(this.baseStorageUri, rel);
      const dest = vscode.Uri.joinPath(targetFolderUri, rel);
      try {
        await vscode.workspace.fs.stat(src);
        await vscode.workspace.fs.copy(src, dest, { overwrite: true });
      } catch {
        // Not present; skip
      }
    };

    await copyIfExists('index.json');
    await copyIfExists('data');
    await copyIfExists('summaries');

    const oldBase = this.baseStorageUri;
    this.baseStorageUri = targetFolderUri;

    if (deleteOld && oldBase.toString() !== targetFolderUri.toString()) {
      await this.deleteDirectorySafely(vscode.Uri.joinPath(oldBase, 'data'));
      await this.deleteDirectorySafely(vscode.Uri.joinPath(oldBase, 'summaries'));
      try {
        await vscode.workspace.fs.delete(vscode.Uri.joinPath(oldBase, 'index.json'), { useTrash: false });
      } catch {
        // ignore
      }
    }
  }

  public async clearToday(workspaceId: string): Promise<void> {
    const today = getLocalDateString();
    const folderUri = vscode.Uri.joinPath(this.baseStorageUri, 'data', workspaceId);
    try {
      const entries = await vscode.workspace.fs.readDirectory(folderUri);
      for (const [name, type] of entries) {
        if (type === vscode.FileType.File && name.startsWith(`${today}.`)) {
          await vscode.workspace.fs.delete(vscode.Uri.joinPath(folderUri, name), { useTrash: false });
        }
      }
    } catch {
      // folder may not exist
    }
    this.isDirty = false;
  }

  /**
   * Moves all history of `fromId` into `toId` (used after a project folder was moved or renamed).
   * Day files are copied under non-clashing names (multiple files per date are merged on load),
   * monthly summaries for the same month are combined, then the old workspace is removed.
   * Copy-before-delete: an interruption leaves history duplicated in both places, never lost.
   */
  public async mergeWorkspaceHistory(fromId: string, toId: string): Promise<{ files: number; months: number }> {
    if (fromId === toId) return { files: 0, months: 0 };
    const fs = vscode.workspace.fs;
    let files = 0;
    let months = 0;

    const srcData = vscode.Uri.joinPath(this.baseStorageUri, 'data', fromId);
    const dstData = vscode.Uri.joinPath(this.baseStorageUri, 'data', toId);
    await fs.createDirectory(dstData);
    const taken = new Set((await this.readDirSafe(dstData)).map(([n]) => n));
    for (const [name, type] of await this.readDirSafe(srcData)) {
      if (type !== vscode.FileType.File || !/^\d{4}-\d{2}-\d{2}\..+\.json(\.gz)?$/.test(name)) continue;
      const target = mergedDayFileName(name, taken);
      taken.add(target);
      await fs.copy(vscode.Uri.joinPath(srcData, name), vscode.Uri.joinPath(dstData, target), { overwrite: true });
      files++;
    }

    const srcSum = vscode.Uri.joinPath(this.baseStorageUri, 'summaries', fromId);
    const dstSum = vscode.Uri.joinPath(this.baseStorageUri, 'summaries', toId);
    const srcSummaries = (await this.readDirSafe(srcSum)).filter(([n, t]) => t === vscode.FileType.File && n.endsWith('.json.gz'));
    if (srcSummaries.length > 0) await fs.createDirectory(dstSum);
    for (const [name] of srcSummaries) {
      const incoming = await this.readSummaryFile(vscode.Uri.joinPath(srcSum, name));
      if (!incoming) continue;
      const dstUri = vscode.Uri.joinPath(dstSum, name);
      const existing = await this.readSummaryFile(dstUri);
      const merged = existing
        ? combineMonthlySummaries(existing, incoming, toId)
        : { ...incoming, workspaceId: toId };
      await this.atomicWrite(dstUri, await gzipJson(merged));
      months++;
    }

    const wasDirty = this.isDirty; // clearData resets the flag; keep pending saves of the open workspace
    await this.clearData(fromId);
    this.isDirty = wasDirty;
    logger.info(`Merged workspace history ${fromId} -> ${toId}: ${files} day files, ${months} monthly summaries`);
    return { files, months };
  }

  private async readDirSafe(uri: vscode.Uri): Promise<[string, vscode.FileType][]> {
    try {
      return await vscode.workspace.fs.readDirectory(uri);
    } catch {
      return [];
    }
  }

  private async readSummaryFile(uri: vscode.Uri): Promise<MonthlySummary | null> {
    try {
      return await gunzipJson<MonthlySummary>(await vscode.workspace.fs.readFile(uri));
    } catch {
      return null;
    }
  }

  public async clearData(workspaceId?: string): Promise<void> {
    const indexUri = vscode.Uri.joinPath(this.baseStorageUri, 'index.json');

    if (workspaceId) {
      const dataUri = vscode.Uri.joinPath(this.baseStorageUri, 'data', workspaceId);
      const summariesUri = vscode.Uri.joinPath(this.baseStorageUri, 'summaries', workspaceId);
      await this.deleteDirectorySafely(dataUri);
      await this.deleteDirectorySafely(summariesUri);

      try {
        const bytes = await vscode.workspace.fs.readFile(indexUri);
        const index = JSON.parse(Buffer.from(bytes).toString('utf-8')) as WorkspaceIndex;
        if (index.workspaces && index.workspaces[workspaceId]) {
          delete index.workspaces[workspaceId];
          await this.atomicWrite(indexUri, Buffer.from(JSON.stringify(index, null, 2), 'utf-8'));
        }
      } catch {
        // index.json did not exist
      }
    } else {
      const dataUri = vscode.Uri.joinPath(this.baseStorageUri, 'data');
      const summariesUri = vscode.Uri.joinPath(this.baseStorageUri, 'summaries');
      await this.deleteDirectorySafely(dataUri);
      await this.deleteDirectorySafely(summariesUri);
      await vscode.workspace.fs.createDirectory(dataUri);
      await vscode.workspace.fs.createDirectory(summariesUri);
      await this.atomicWrite(indexUri, Buffer.from(JSON.stringify({ workspaces: {} }, null, 2), 'utf-8'));
    }
    this.isDirty = false;
  }

  private async deleteDirectorySafely(uri: vscode.Uri): Promise<void> {
    try {
      await vscode.workspace.fs.delete(uri, { recursive: true, useTrash: false });
    } catch {
      // directory did not exist
    }
  }

  public dispose(): void {
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }
  }
}
