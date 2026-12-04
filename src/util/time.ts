/**
 * Formats a duration in milliseconds into a compact human-readable string.
 * Examples: 0 -> "0m", 45000 -> "<1m", 180000 -> "3m", 3900000 -> "1h 05m".
 */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) {
    return '0m';
  }
  if (ms < 60_000) {
    return '<1m';
  }
  const totalMinutes = Math.floor(ms / 60_000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) {
    return `${minutes}m`;
  }
  return `${hours}h ${String(minutes).padStart(2, '0')}m`;
}

/**
 * Formats a start–end timestamp range in the user's locale (HH:MM – HH:MM).
 */
export function formatRange(startMs: number, endMs: number): string {
  const formatter = new Intl.DateTimeFormat(undefined, {
    hour: '2-digit',
    minute: '2-digit',
  });
  return `${formatter.format(new Date(startMs))} – ${formatter.format(new Date(endMs))}`;
}

/**
 * Returns local YYYY-MM-DD string for a given Date.
 */
export function getLocalDateString(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Formats a YYYY-MM-DD date string into "Today", "Yesterday", or a short locale date.
 */
export function formatDayLabel(dateStr: string, now: Date = new Date()): string {
  const todayStr = getLocalDateString(now);
  if (dateStr === todayStr) {
    return 'Today';
  }

  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (dateStr === getLocalDateString(yesterday)) {
    return 'Yesterday';
  }

  const [y, m, d] = dateStr.split('-').map(Number);
  if (!y || !m || !d) {
    return dateStr;
  }
  const parsed = new Date(y, m - 1, d);
  return new Intl.DateTimeFormat(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  }).format(parsed);
}
