import * as assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DocumentSymbolLike,
  findContainingSymbol,
  findSymbolLineByPath,
  formatSymbolDisplayLabel,
  shiftDirtyLines,
  SYMBOL_KIND,
  SymbolInformationLike,
} from '../../src/core/symbolResolver';

function makeRange(startLine: number, endLine: number) {
  return {
    start: { line: startLine, character: 0 },
    end: { line: endLine, character: 0 },
  };
}

describe('symbolResolver', () => {
  it('resolves deepest allowed DocumentSymbol path and skips local variables', () => {
    const tree: DocumentSymbolLike[] = [
      {
        name: 'TokenStore',
        kind: SYMBOL_KIND.Class,
        range: makeRange(5, 40),
        children: [
          {
            name: 'apiKey',
            kind: 7, // Property - should be ignored
            range: makeRange(6, 6),
          },
          {
            name: 'refresh',
            kind: SYMBOL_KIND.Method,
            range: makeRange(10, 25),
            children: [
              {
                name: 'tempToken',
                kind: SYMBOL_KIND.Variable, // Nested variable - should be ignored
                range: makeRange(12, 12),
              },
            ],
          },
        ],
      },
      {
        name: 'validateToken',
        kind: SYMBOL_KIND.Function,
        range: makeRange(45, 55),
      },
    ];

    // Inside nested variable inside TokenStore.refresh -> attributes to TokenStore.refresh
    const inMethod = findContainingSymbol(tree, 12);
    assert.deepEqual(inMethod, {
      namePath: 'TokenStore.refresh',
      kind: 'method',
      line: 10,
    });

    // Inside class body on property line -> attributes to TokenStore
    const inClass = findContainingSymbol(tree, 6);
    assert.deepEqual(inClass, {
      namePath: 'TokenStore',
      kind: 'class',
      line: 5,
    });

    // Outside any symbol (e.g. blank line / comment between class and function) -> null
    const between = findContainingSymbol(tree, 42);
    assert.equal(between, null);

    // Top-level function
    const inFn = findContainingSymbol(tree, 50);
    assert.deepEqual(inFn, {
      namePath: 'validateToken',
      kind: 'function',
      line: 45,
    });
  });

  it('allows top-level constants (e.g. arrow functions) as symbols', () => {
    const tree: DocumentSymbolLike[] = [
      {
        name: 'buildHandler',
        kind: SYMBOL_KIND.Constant,
        range: makeRange(1, 8),
      },
    ];

    const match = findContainingSymbol(tree, 4);
    assert.deepEqual(match, {
      namePath: 'buildHandler',
      kind: 'constant',
      line: 1,
    });
  });

  it('resolves flat SymbolInformation[] by smallest containing range', () => {
    const flat: SymbolInformationLike[] = [
      {
        name: 'AuthService',
        kind: SYMBOL_KIND.Class,
        location: { range: makeRange(1, 50) },
      },
      {
        name: 'login',
        kind: SYMBOL_KIND.Method,
        containerName: 'AuthService',
        location: { range: makeRange(10, 20) },
      },
    ];

    const match = findContainingSymbol(flat, 15);
    assert.deepEqual(match, {
      namePath: 'AuthService.login',
      kind: 'method',
      line: 10,
    });
  });

  it('finds current line by symbol namePath for click-to-jump', () => {
    const tree: DocumentSymbolLike[] = [
      {
        name: 'Store',
        kind: SYMBOL_KIND.Class,
        range: makeRange(10, 80),
        children: [
          {
            name: 'flush',
            kind: SYMBOL_KIND.Method,
            range: makeRange(40, 60),
            selectionRange: makeRange(41, 41),
          },
        ],
      },
    ];

    assert.equal(findSymbolLineByPath(tree, 'Store.flush'), 41);
    assert.equal(findSymbolLineByPath(tree, 'Store.missing'), null);
  });

  it('shifts dirty line positions when lines are inserted or deleted above them', () => {
    const initial = [10, 25, 40];
    // Insert 50 lines at line 15 -> 10 stays 10; 25 -> 75; 40 -> 90
    const shifted = shiftDirtyLines(initial, 15, 50);
    assert.deepEqual(shifted, [10, 75, 90]);

    // Delete 10 lines at line 20 -> 10 stays 10; 75 -> 65; 90 -> 80
    const deleted = shiftDirtyLines(shifted, 20, -10);
    assert.deepEqual(deleted, [10, 65, 80]);
  });

  it('resolves depth-1 multi-line arrow handlers inside React components but ignores single-line locals', () => {
    const tree: DocumentSymbolLike[] = [
      {
        name: 'ComplaintActionDialog',
        kind: SYMBOL_KIND.Constant,
        range: makeRange(5, 60),
        children: [
          {
            name: 'isOpen',
            kind: SYMBOL_KIND.Constant, // single-line local -> ignored
            range: makeRange(8, 8),
          },
          {
            name: 'handleSubmit',
            kind: SYMBOL_KIND.Constant, // multi-line inner handler -> resolved
            range: makeRange(12, 24),
          },
        ],
      },
    ];

    const inHandler = findContainingSymbol(tree, 16);
    assert.deepEqual(inHandler, {
      namePath: 'ComplaintActionDialog.handleSubmit',
      kind: 'constant',
      line: 12,
    });

    const onLocal = findContainingSymbol(tree, 8);
    assert.deepEqual(onLocal, {
      namePath: 'ComplaintActionDialog',
      kind: 'constant',
      line: 5,
    });
  });

  it('strips redundant filename prefix from symbol display labels', () => {
    assert.equal(
      formatSymbolDisplayLabel('ComplaintActionDialog.handleSubmit', 'ComplaintActionDialog'),
      'handleSubmit'
    );
    assert.equal(
      formatSymbolDisplayLabel('TokenStore.refresh', 'token'),
      'TokenStore.refresh'
    );
  });
});
