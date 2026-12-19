import { getLocalDateString } from '../util/time';
import { LineRange, mergeLineRanges, subtractLineRange } from './editOrigin';
import { DayLog, FileStats, Session, TimelineEvent, UserNote } from './types';

/** Per-day caps for noisy event types. Types not listed (commit, push, branchSwitch) are never capped. */
export const EVENT_CAPS: Partial<Record<TimelineEvent['type'], number>> = {
  terminal: 300,
  task: 100,
  debug: 100,
};

/** Maximum distinct symbols remembered per file; least-edited ones are evicted first. */
export const MAX_SYMBOLS_PER_FILE = 200;

export class ActivityModel {
  private files: Map<string, FileStats> = new Map();
  private sessions: Session[] = [];
  private events: TimelineEvent[] = [];
  private notes: UserNote[] = [];
  private currentSession: Session | null = null;
  private currentBranch?: string;
  private currentRepo?: string;
  private lastBranchByRepo: Map<string, string> = new Map();
  private isPaused = false;
  private dirty = false;
  private droppedEvents = 0;
  private workspaceId: string;
  private dateString: string;

  constructor(workspaceId = 'default', now = Date.now()) {
    this.workspaceId = workspaceId;
    this.dateString = getLocalDateString(new Date(now));
    this.startNewSession(now);
  }

  public setPaused(paused: boolean): boolean {
    this.isPaused = paused;
    return this.isPaused;
  }

  public isTrackingPaused(): boolean {
    return this.isPaused;
  }

  public isDirty(): boolean {
    return this.dirty;
  }

  public markClean(): void {
    this.dirty = false;
  }

  public getDate(): string {
    return this.dateString;
  }

  public getWorkspaceId(): string {
    return this.workspaceId;
  }

  public startNewSession(now: number, branch?: string, repo?: string): Session {
    if (this.currentSession) {
      this.currentSession.end = now;
    }

    const effectiveBranch = branch ?? this.currentBranch;
    const effectiveRepo = repo ?? this.currentRepo;

    const session: Session = {
      id: `session_${now}_${Math.random().toString(36).substring(2, 8)}`,
      start: now,
      end: now,
      activeMs: 0,
      branch: effectiveBranch,
      repo: effectiveRepo,
      files: [],
    };

    this.sessions.push(session);
    this.currentSession = session;
    this.dirty = true;
    return session;
  }

  public setGitContext(
    branch?: string,
    repo?: string,
    now = Date.now(),
    allowSessionSplit = false
  ): boolean {
    const repoKey = repo || '__default__';
    const prevBranchForRepo = this.lastBranchByRepo.get(repoKey);

    this.currentBranch = branch;
    this.currentRepo = repo;
    if (branch) {
      this.lastBranchByRepo.set(repoKey, branch);
    }

    if (!this.currentSession) {
      return false;
    }

    // First discovery: tag the existing session without splitting
    if (!this.currentSession.branch && branch) {
      this.currentSession.branch = branch;
      if (repo) this.currentSession.repo = repo;
      this.dirty = true;
      return false;
    }

    // Actual same-repo branch switch: split into a new session only when explicitly triggered
    if (allowSessionSplit && branch && prevBranchForRepo && prevBranchForRepo !== branch) {
      this.startNewSession(now, branch, repo);
      return true;
    }

    return false;
  }

  public getCurrentBranch(): string | undefined {
    return this.currentBranch;
  }

  public recordEvent(event: TimelineEvent): void {
    if (this.isPaused) return;

    // Collapse consecutive identical terminal commands within 60 seconds
    if (event.type === 'terminal' && this.events.length > 0) {
      const last = this.events[this.events.length - 1];
      if (
        last.type === 'terminal' &&
        last.command === event.command &&
        Math.abs(event.time - last.time) <= 60_000
      ) {
        const prevCount = typeof last.count === 'number' ? last.count : 1;
        last.count = prevCount + 1;
        last.time = event.time;
        last.exitCode = event.exitCode;
        if (typeof event.exitCode === 'number' && event.exitCode !== 0) {
          last.lastFailed = true;
        }
        this.dirty = true;
        return;
      }
    }

    // Cap noisy event types per day (watcher loops, task spam) without ever dropping
    // commits, pushes or branch switches, which standups depend on.
    const cap = EVENT_CAPS[event.type];
    if (cap !== undefined) {
      let count = 0;
      for (const e of this.events) {
        if (e.type === event.type) count++;
      }
      if (count >= cap) {
        this.droppedEvents++;
        return;
      }
    }

    this.events.push(event);
    this.dirty = true;
  }

  /** Number of noisy events dropped today because their per-type cap was reached. */
  public getDroppedEventCount(): number {
    return this.droppedEvents;
  }

  public getEvents(): TimelineEvent[] {
    return this.events;
  }

  private addFileToCurrentSession(file: string): void {
    if (!this.currentSession || !file) return;
    if (!this.currentSession.files) {
      this.currentSession.files = [];
    }
    if (!this.currentSession.files.includes(file)) {
      this.currentSession.files.push(file);
    }
  }

  public getCurrentSession(): Session | null {
    return this.currentSession;
  }

  private getOrCreateFileStats(file: string, now: number): FileStats {
    let stats = this.files.get(file);
    if (!stats) {
      stats = {
        activeMs: 0,
        editCount: 0,
        linesAdded: 0,
        linesRemoved: 0,
        firstTouch: now,
        lastTouch: now,
      };
      this.files.set(file, stats);
      this.dirty = true;
    }
    return stats;
  }

  public touchFile(file: string, now: number): void {
    if (this.isPaused || !file) return;
    const stats = this.getOrCreateFileStats(file, now);
    stats.lastTouch = now;
    this.addFileToCurrentSession(file);
    if (this.currentSession) {
      this.currentSession.end = now;
    }
    this.dirty = true;
  }

  public addActiveTime(file: string, ms: number, now: number): void {
    if (this.isPaused || ms <= 0 || !file) return;
    const stats = this.getOrCreateFileStats(file, now);
    stats.activeMs += ms;
    if (stats.needsReview) {
      stats.reviewMs = (stats.reviewMs || 0) + ms;
    }
    stats.lastTouch = now;
    this.addFileToCurrentSession(file);

    if (this.currentSession) {
      this.currentSession.activeMs += ms;
      this.currentSession.end = now;
    }
    this.dirty = true;
  }

  public recordEdit(
    file: string,
    added: number,
    removed: number,
    now: number,
    origin: 'manual' | 'assisted' | 'agent' = 'manual',
    affectedRanges: LineRange[] = []
  ): void {
    if (this.isPaused || !file) return;
    const stats = this.getOrCreateFileStats(file, now);
    stats.editCount += 1;
    stats.linesAdded += added;
    stats.linesRemoved += removed;
    stats.lastTouch = now;
    this.addFileToCurrentSession(file);

    const effectiveAdded = added > 0 ? added : 1;
    if (origin === 'agent') {
      stats.agentLines = (stats.agentLines || 0) + effectiveAdded;
      stats.needsReview = true;
      stats.unreviewedRanges = mergeLineRanges(stats.unreviewedRanges, affectedRanges);
    } else if (origin === 'assisted') {
      stats.assistedLines = (stats.assistedLines || 0) + effectiveAdded;
      stats.needsReview = true;
      stats.unreviewedRanges = mergeLineRanges(stats.unreviewedRanges, affectedRanges);
    } else {
      stats.manualLines = (stats.manualLines || 0) + added;
      if (stats.needsReview && stats.unreviewedRanges && affectedRanges.length > 0) {
        let remaining = stats.unreviewedRanges;
        for (const r of affectedRanges) {
          remaining = subtractLineRange(remaining, r.startLine, r.endLine);
        }
        stats.unreviewedRanges = remaining;
        if (remaining.length === 0) {
          stats.needsReview = false;
        }
      }
    }

    if (this.currentSession) {
      this.currentSession.end = now;
    }
    this.dirty = true;
  }

  public markRangesReviewed(file: string, startLine: number, endLine: number, now: number): boolean {
    if (this.isPaused || !file) return false;
    const stats = this.files.get(file);
    if (!stats || !stats.needsReview) return false;

    if (!stats.unreviewedRanges || stats.unreviewedRanges.length === 0) {
      stats.needsReview = false;
      this.dirty = true;
      return true;
    }

    const remaining = subtractLineRange(stats.unreviewedRanges, startLine, endLine);
    if (remaining.length !== stats.unreviewedRanges.length ||
        JSON.stringify(remaining) !== JSON.stringify(stats.unreviewedRanges)) {
      stats.unreviewedRanges = remaining;
      if (remaining.length === 0) {
        stats.needsReview = false;
      }
      stats.lastTouch = Math.max(stats.lastTouch, now);
      this.dirty = true;
      return true;
    }
    return false;
  }

  public getFilesNeedingReview(): Array<{ relativePath: string; stats: FileStats }> {
    const result: Array<{ relativePath: string; stats: FileStats }> = [];
    for (const [relativePath, stats] of this.files.entries()) {
      if (stats.needsReview) {
        result.push({ relativePath, stats });
      }
    }
    return result;
  }

  public recordSave(file: string, now: number): void {
    if (this.isPaused || !file) return;
    const stats = this.getOrCreateFileStats(file, now);
    stats.lastTouch = now;
    this.addFileToCurrentSession(file);
    if (this.currentSession) {
      this.currentSession.end = now;
    }
    this.dirty = true;
  }

  public recordSymbolEdit(
    file: string,
    symbolPath: string,
    kind: string,
    count: number,
    line: number,
    now: number
  ): void {
    if (this.isPaused || !file || !symbolPath || count <= 0) return;
    const stats = this.getOrCreateFileStats(file, now);
    if (!stats.symbols) {
      stats.symbols = {};
    }
    const existing = stats.symbols[symbolPath];
    if (!existing) {
      const keys = Object.keys(stats.symbols);
      if (keys.length >= MAX_SYMBOLS_PER_FILE) {
        // Evict the least-edited (then oldest) symbol so per-file memory stays bounded.
        let victim = keys[0];
        for (const k of keys) {
          const a = stats.symbols[k];
          const v = stats.symbols[victim];
          if (a.edits < v.edits || (a.edits === v.edits && a.lastTouch < v.lastTouch)) {
            victim = k;
          }
        }
        delete stats.symbols[victim];
      }
      stats.symbols[symbolPath] = {
        kind,
        edits: count,
        lastTouch: now,
        lastKnownLine: line,
      };
    } else {
      existing.edits += count;
      existing.lastTouch = Math.max(existing.lastTouch, now);
      existing.lastKnownLine = line;
    }
    this.dirty = true;
  }

  public recordCursor(file: string, line: number, character: number, now: number): void {
    if (this.isPaused || !file) return;
    const stats = this.getOrCreateFileStats(file, now);
    stats.lastCursor = { line, character };
    stats.lastTouch = now;
    this.dirty = true;
  }

  public recordVisibleRange(file: string, startLine: number, endLine: number, now: number): void {
    if (this.isPaused || !file) return;
    const stats = this.getOrCreateFileStats(file, now);
    stats.lastVisibleRange = { startLine, endLine };
    stats.lastTouch = now;
    this.dirty = true;
  }

  public renameFile(oldPath: string, newPath: string): void {
    const existing = this.files.get(oldPath);
    if (existing) {
      this.files.delete(oldPath);
      this.files.set(newPath, existing);
      this.dirty = true;
    }
    for (const session of this.sessions) {
      if (session.files && session.files.includes(oldPath)) {
        session.files = Array.from(new Set(session.files.map((f) => (f === oldPath ? newPath : f))));
        this.dirty = true;
      }
    }
    for (const note of this.notes) {
      if (note.file === oldPath) {
        note.file = newPath;
        this.dirty = true;
      }
    }
  }

  public mergeCarriedNotes(carriedNotes: UserNote[]): void {
    if (carriedNotes.length === 0) return;
    const existingIds = new Set(this.notes.map((n) => n.id));
    for (const note of carriedNotes) {
      if (!existingIds.has(note.id)) {
        this.notes.push({ ...note });
        existingIds.add(note.id);
      }
    }
  }

  public addNote(note: UserNote): void {
    this.notes.push({ ...note });
    this.dirty = true;
  }

  public getNotes(): UserNote[] {
    return this.notes;
  }

  public updateNote(
    id: string,
    patch: Partial<Pick<UserNote, 'text' | 'done' | 'kind' | 'line' | 'stale' | 'file'>>
  ): boolean {
    const found = this.notes.find((n) => n.id === id);
    if (!found) return false;
    Object.assign(found, patch);
    this.dirty = true;
    return true;
  }

  public deleteNote(id: string): boolean {
    const idx = this.notes.findIndex((n) => n.id === id);
    if (idx === -1) return false;
    this.notes.splice(idx, 1);
    this.dirty = true;
    return true;
  }

  public getOpenNextStepsCount(): number {
    return this.notes.filter((n) => n.kind === 'next' && !n.done).length;
  }

  public deleteFile(file: string): void {
    if (this.files.delete(file)) {
      this.dirty = true;
    }
  }

  public getFileStats(file: string): FileStats | undefined {
    return this.files.get(file);
  }

  public getAllFiles(): Map<string, FileStats> {
    return new Map(this.files);
  }

  public getSessions(): Session[] {
    return [...this.sessions];
  }

  /**
   * Restores in-memory model from a persistent DayLog record.
   */
  public restoreFromSnapshot(log: DayLog): void {
    this.workspaceId = log.workspaceId;
    this.dateString = log.date;
    this.files.clear();
    for (const [path, stats] of Object.entries(log.files || {})) {
      this.files.set(path, { ...stats });
    }
    this.sessions = log.sessions ? log.sessions.map((s) => ({ ...s, files: s.files ? [...s.files] : undefined })) : [];
    this.events = log.events ? log.events.map((e) => ({ ...e })) : [];
    this.notes = log.notes ? log.notes.map((n) => ({ ...n })) : [];
    this.currentSession = this.sessions.length > 0 ? this.sessions[this.sessions.length - 1] : null;
    this.dirty = false;
  }

  /**
   * Clears all in-memory activity data for the current day/workspace in-place,
   * preserving object references held by trackers and UI providers.
   */
  public reset(now = Date.now()): void {
    this.dateString = getLocalDateString(new Date(now));
    this.files.clear();
    this.sessions = [];
    this.events = [];
    this.notes = [];
    this.currentSession = null;
    this.droppedEvents = 0;
    this.dirty = false;
  }

  /**
   * Midnight rollover: checks if current timestamp has crossed into a new local date.
   * Captures previousSnapshot BEFORE clearing so callers can flush yesterday's tail safely.
   */
  public checkMidnightRollover(now = Date.now()): {
    rolledOver: boolean;
    oldDate: string;
    newDate: string;
    previousSnapshot?: DayLog;
  } {
    const currentDate = getLocalDateString(new Date(now));
    if (currentDate !== this.dateString) {
      const oldDate = this.dateString;
      const previousSnapshot = this.getSnapshot();
      this.dateString = currentDate;
      // End current session at midnight and start fresh in the new day
      this.files.clear();
      this.sessions = [];
      this.events = [];
      this.droppedEvents = 0;
      // Carry forward unfinished notes into the new day so next steps stay visible
      this.notes = this.notes.filter((n) => !n.done).map((n) => ({ ...n }));
      this.currentSession = null;
      this.startNewSession(now);
      this.dirty = true;
      return { rolledOver: true, oldDate, newDate: currentDate, previousSnapshot };
    }
    return { rolledOver: false, oldDate: this.dateString, newDate: this.dateString };
  }

  public getSnapshot(): DayLog {
    const filesRecord: Record<string, FileStats> = {};
    for (const [path, stats] of this.files.entries()) {
      filesRecord[path] = { ...stats };
    }

    return {
      schemaVersion: 1,
      workspaceId: this.workspaceId,
      date: this.dateString,
      sessions: this.sessions.map((s) => ({ ...s, files: s.files ? [...s.files] : undefined })),
      files: filesRecord,
      events: this.events.map((e) => ({ ...e })),
      notes: this.notes.length > 0 ? this.notes.map((n) => ({ ...n })) : undefined,
    };
  }

  /**
   * Generates a readable ASCII summary table for the debug dump command.
   */
  public formatDump(minTouchSeconds = 5): string {
    const minTouchMs = minTouchSeconds * 1000;
    const rows: string[] = [];
    rows.push('========================================================================');
    rows.push(`DevLog Studio Activity Dump | Date: ${this.dateString} | Paused: ${this.isPaused}`);
    rows.push(`Sessions (${this.sessions.length}):`);
    for (const s of this.sessions) {
      const durationSec = Math.round((s.end - s.start) / 1000);
      const activeSec = Math.round(s.activeMs / 1000);
      rows.push(`  - Session ${s.id.slice(-6)}: ${activeSec}s active / ${durationSec}s span (Branch: ${s.branch || 'none'})`);
    }
    rows.push('------------------------------------------------------------------------');
    rows.push('Tracked Files:');
    rows.push(
      `${'File'.padEnd(36)} | ${'Active'.padEnd(10)} | ${'Edits'.padEnd(7)} | ${'+Lines'.padEnd(7)} | ${'-Lines'.padEnd(7)}`
    );
    rows.push('------------------------------------------------------------------------');

    let totalActiveMs = 0;
    let totalEdits = 0;

    for (const [file, stats] of this.files.entries()) {
      if (stats.activeMs < minTouchMs && stats.editCount === 0) {
        continue;
      }

      totalActiveMs += stats.activeMs;
      totalEdits += stats.editCount;

      const activeStr = `${Math.round(stats.activeMs / 1000)}s`;
      const shortFile = file.length > 34 ? `...${file.slice(-31)}` : file;
      rows.push(
        `${shortFile.padEnd(36)} | ${activeStr.padEnd(10)} | ${String(stats.editCount).padEnd(7)} | ${String(stats.linesAdded).padEnd(7)} | ${String(stats.linesRemoved).padEnd(7)}`
      );
    }

    rows.push('========================================================================');
    rows.push(`Total Active: ${Math.round(totalActiveMs / 1000)}s | Total Edits: ${totalEdits}`);
    rows.push('========================================================================');

    return rows.join('\n');
  }
}
