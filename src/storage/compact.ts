import { promisify } from 'util';
import * as zlib from 'zlib';
import { DayLog, FileStats } from '../core/types';

const gzipAsync = promisify(zlib.gzip);
const gunzipAsync = promisify(zlib.gunzip);

const MAX_COMPACT_EVENTS = 200;

/**
 * Pure helper: prunes transient zero-edit noise files under minTouchSeconds
 * and strips stale cursor/range metadata on logs older than 7 days.
 */
export function compactDayLog(
  log: DayLog,
  minTouchSeconds: number,
  ageDays: number
): DayLog {
  const minTouchMs = Math.max(0, minTouchSeconds) * 1000;
  const compactedFiles: Record<string, FileStats> = {};

  for (const [relPath, stats] of Object.entries(log.files || {})) {
    // Drop transient tab-switches with zero edits unless flagged for review
    if (stats.editCount === 0 && stats.activeMs < minTouchMs && !stats.needsReview) {
      continue;
    }

    if (ageDays > 7) {
      const cloned: FileStats = {
        activeMs: stats.activeMs,
        editCount: stats.editCount,
        linesAdded: stats.linesAdded,
        linesRemoved: stats.linesRemoved,
        firstTouch: stats.firstTouch,
        lastTouch: stats.lastTouch,
        symbols: stats.symbols,
        manualLines: stats.manualLines,
        assistedLines: stats.assistedLines,
        agentLines: stats.agentLines,
        reviewMs: stats.reviewMs,
      };
      compactedFiles[relPath] = cloned;
    } else {
      compactedFiles[relPath] = { ...stats };
    }
  }

  const events =
    ageDays > 7 && log.events.length > MAX_COMPACT_EVENTS
      ? log.events.slice(-MAX_COMPACT_EVENTS)
      : log.events;

  return {
    ...log,
    files: compactedFiles,
    events,
  };
}

/**
 * Serializes data as minified JSON and compresses it with gzip.
 */
export async function gzipJson(data: unknown): Promise<Buffer> {
  const jsonBytes = Buffer.from(JSON.stringify(data), 'utf-8');
  return gzipAsync(jsonBytes);
}

/**
 * Decompresses a gzipped JSON buffer and parses it.
 */
export async function gunzipJson<T = unknown>(bytes: Uint8Array): Promise<T> {
  const decompressed = await gunzipAsync(bytes);
  return JSON.parse(decompressed.toString('utf-8')) as T;
}
