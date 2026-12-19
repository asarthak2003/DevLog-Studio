import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ActivityModel, EVENT_CAPS, MAX_SYMBOLS_PER_FILE } from '../../src/core/activityModel';
import { TimelineEvent } from '../../src/core/types';

describe('ActivityModel caps', () => {
  it('caps noisy terminal events but never drops commits', () => {
    const t0 = 1_000_000;
    const model = new ActivityModel('ws', t0);
    const cap = EVENT_CAPS.terminal!;

    for (let i = 0; i < cap + 50; i++) {
      // distinct commands so they are not collapsed together
      model.recordEvent({ type: 'terminal', time: t0 + i, command: `cmd-${i}` } as TimelineEvent);
    }
    model.recordEvent({ type: 'commit', time: t0 + 10_000 } as TimelineEvent);

    const events = model.getEvents();
    assert.equal(events.filter((e) => e.type === 'terminal').length, cap);
    assert.equal(events.filter((e) => e.type === 'commit').length, 1);
    assert.equal(model.getDroppedEventCount(), 50);
  });

  it('bounds symbols per file by evicting the least-edited symbol', () => {
    const t0 = 1_000_000;
    const model = new ActivityModel('ws', t0);
    model.recordSymbolEdit('a.ts', 'hot', 'Function', 50, 1, t0);
    for (let i = 0; i < MAX_SYMBOLS_PER_FILE + 10; i++) {
      model.recordSymbolEdit('a.ts', `fn${i}`, 'Function', 1, i, t0 + i + 1);
    }

    const symbols = model.getFileStats('a.ts')!.symbols!;
    assert.equal(Object.keys(symbols).length, MAX_SYMBOLS_PER_FILE);
    assert.ok(symbols['hot'], 'frequently edited symbol is kept');
  });
});
