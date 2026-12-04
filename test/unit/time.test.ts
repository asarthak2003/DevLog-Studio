import * as assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatDayLabel, formatDuration, formatRange, getLocalDateString } from '../../src/util/time';

describe('time formatting utilities', () => {
  it('formats durations across zero, sub-minute, minutes, and hours', () => {
    assert.equal(formatDuration(0), '0m');
    assert.equal(formatDuration(-500), '0m');
    assert.equal(formatDuration(45_000), '<1m');
    assert.equal(formatDuration(60_000), '1m');
    assert.equal(formatDuration(3 * 60_000), '3m');
    assert.equal(formatDuration(65 * 60_000), '1h 05m');
    assert.equal(formatDuration(192 * 60_000), '3h 12m');
  });

  it('formats day labels for Today, Yesterday, and older dates', () => {
    const now = new Date(2026, 10, 24, 12, 0, 0); // 2026-11-24
    assert.equal(formatDayLabel('2026-11-24', now), 'Today');
    assert.equal(formatDayLabel('2026-11-23', now), 'Yesterday');

    const older = formatDayLabel('2026-11-20', now);
    assert.ok(older.length > 0 && older !== 'Today' && older !== 'Yesterday');
  });

  it('formats local date strings as YYYY-MM-DD', () => {
    const d = new Date(2026, 0, 5, 9, 30, 0);
    assert.equal(getLocalDateString(d), '2026-01-05');
  });

  it('formats time ranges with an en-dash separator', () => {
    const start = new Date(2026, 10, 24, 9, 10).getTime();
    const end = new Date(2026, 10, 24, 11, 40).getTime();
    const range = formatRange(start, end);
    assert.ok(range.includes('–'));
  });
});
