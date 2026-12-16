import * as vscode from 'vscode';
import { DayLog, MonthlySummary, UserNote, WorkspaceIndex, WorkspaceInfo } from '../core/types';
import { logger } from '../util/logger';
import { getLocalDateString } from '../util/time';
import { mergeDayLogs } from './merge';
import { migrateDayLog } from './migrate';

export class Store implements vscode.Disposable {
  private baseStorageUri: vscode.Uri;
  private sessionId: string;
  private flushTimer: NodeJS.Timeout | null = null;
  private flushPromise: Promise<void> | null = null;
  private isDirty = false;
  private pendingLogProvider: (() => DayLog | null) | null = null;
  private activeWorkspaceId = 'default';

  constructor(baseStorageUri: vscode.Uri, sessionId: string) {
    this.baseStorageUri = baseStorageUri;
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
    const bytes = Buffer.from(JSON.stringify(data, null, 2), 'utf-8');

    await this.atomicWrite(targetUri, bytes);
    this.isDirty = false;
  }

  /**
   * Loads and merges all session logs for a given date and workspace.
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
        name.endsWith('.json') &&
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
        const parsed = JSON.parse(Buffer.from(bytes).toString('utf-8'));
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
      if (type === vscode.FileType.File && name.endsWith('.json')) {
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
        if (type === vscode.FileType.File && name.endsWith('.json')) {
          const bytes = await vscode.workspace.fs.readFile(vscode.Uri.joinPath(summaryDir, name));
          summaries.push(JSON.parse(Buffer.from(bytes).toString('utf-8')) as MonthlySummary);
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
