export interface PositionLike {
  line: number;
  character: number;
}

export interface RangeLike {
  start: PositionLike;
  end: PositionLike;
}

export interface DocumentSymbolLike {
  name: string;
  kind: number;
  range: RangeLike;
  selectionRange?: RangeLike;
  children?: DocumentSymbolLike[];
}

export interface SymbolInformationLike {
  name: string;
  kind: number;
  containerName?: string;
  location: {
    range: RangeLike;
  };
}

export type AnySymbolLike = DocumentSymbolLike | SymbolInformationLike;

export interface ResolvedSymbol {
  namePath: string;
  kind: string;
  line: number;
}

// Numeric values matching vscode.SymbolKind
export const SYMBOL_KIND = {
  Module: 1,
  Namespace: 2,
  Class: 4,
  Method: 5,
  Constructor: 8,
  Enum: 9,
  Interface: 10,
  Function: 11,
  Variable: 12,
  Constant: 13,
  Struct: 22,
} as const;

const ALWAYS_ALLOWED_KINDS = new Set<number>([
  SYMBOL_KIND.Module,
  SYMBOL_KIND.Namespace,
  SYMBOL_KIND.Class,
  SYMBOL_KIND.Method,
  SYMBOL_KIND.Constructor,
  SYMBOL_KIND.Enum,
  SYMBOL_KIND.Interface,
  SYMBOL_KIND.Function,
  SYMBOL_KIND.Struct,
]);

const TOP_LEVEL_ONLY_KINDS = new Set<number>([
  SYMBOL_KIND.Variable,
  SYMBOL_KIND.Constant,
]);

export function symbolKindToString(kind: number): string {
  switch (kind) {
    case SYMBOL_KIND.Module:
      return 'module';
    case SYMBOL_KIND.Namespace:
      return 'namespace';
    case SYMBOL_KIND.Class:
      return 'class';
    case SYMBOL_KIND.Method:
      return 'method';
    case SYMBOL_KIND.Constructor:
      return 'constructor';
    case SYMBOL_KIND.Enum:
      return 'enum';
    case SYMBOL_KIND.Interface:
      return 'interface';
    case SYMBOL_KIND.Function:
      return 'function';
    case SYMBOL_KIND.Variable:
      return 'variable';
    case SYMBOL_KIND.Constant:
      return 'constant';
    case SYMBOL_KIND.Struct:
      return 'struct';
    default:
      return 'symbol';
  }
}

function isAllowedKind(
  kind: number,
  depth: number,
  sym?: DocumentSymbolLike
): boolean {
  if (ALWAYS_ALLOWED_KINDS.has(kind)) {
    return true;
  }
  if (!TOP_LEVEL_ONLY_KINDS.has(kind)) {
    return false;
  }
  if (depth === 0) {
    return true;
  }
  // Allow depth-1 multi-line arrow functions / inner handlers (e.g. inside React functional components)
  if (depth === 1 && sym && sym.range.end.line > sym.range.start.line) {
    return true;
  }
  return false;
}

function isDocumentSymbol(sym: AnySymbolLike): sym is DocumentSymbolLike {
  return 'range' in sym && !('location' in sym);
}

function rangeContainsLine(range: RangeLike, line: number): boolean {
  return line >= range.start.line && line <= range.end.line;
}

/**
 * Pure resolver: maps a 0-based line number to the deepest containing allowed symbol path.
 * Supports both hierarchical DocumentSymbol[] and flat SymbolInformation[].
 */
export function findContainingSymbol(
  symbols: AnySymbolLike[] | undefined | null,
  line: number
): ResolvedSymbol | null {
  if (!symbols || symbols.length === 0 || line < 0) {
    return null;
  }

  if (isDocumentSymbol(symbols[0])) {
    return findInDocumentSymbols(symbols as DocumentSymbolLike[], line, [], 0);
  }

  return findInSymbolInformation(symbols as SymbolInformationLike[], line);
}

function findInDocumentSymbols(
  symbols: DocumentSymbolLike[],
  line: number,
  ancestors: string[],
  depth: number
): ResolvedSymbol | null {
  let deepestAllowed: ResolvedSymbol | null = null;

  for (const sym of symbols) {
    if (!rangeContainsLine(sym.range, line)) {
      continue;
    }

    const nextAncestors = [...ancestors, sym.name];

    if (isAllowedKind(sym.kind, depth, sym)) {
      deepestAllowed = {
        namePath: nextAncestors.join('.'),
        kind: symbolKindToString(sym.kind),
        line: sym.selectionRange ? sym.selectionRange.start.line : sym.range.start.line,
      };
    }

    if (sym.children && sym.children.length > 0) {
      const childMatch = findInDocumentSymbols(sym.children, line, nextAncestors, depth + 1);
      if (childMatch) {
        return childMatch;
      }
    }

    if (deepestAllowed) {
      return deepestAllowed;
    }
  }

  return null;
}

function findInSymbolInformation(
  symbols: SymbolInformationLike[],
  line: number
): ResolvedSymbol | null {
  let best: SymbolInformationLike | null = null;
  let bestSpan = Infinity;

  for (const sym of symbols) {
    const range = sym.location?.range;
    if (!range || !rangeContainsLine(range, line)) {
      continue;
    }
    const isTopLevel = !sym.containerName;
    if (!isAllowedKind(sym.kind, isTopLevel ? 0 : 1)) {
      continue;
    }

    const span = range.end.line - range.start.line;
    if (span < bestSpan) {
      bestSpan = span;
      best = sym;
    }
  }

  if (!best) {
    return null;
  }

  return {
    namePath: best.containerName ? `${best.containerName}.${best.name}` : best.name,
    kind: symbolKindToString(best.kind),
    line: best.location.range.start.line,
  };
}

/**
 * Finds the current 0-based start line of a symbol by its full namePath.
 * Used when clicking a SymbolNode in the sidebar to jump accurately even after edits.
 */
export function findSymbolLineByPath(
  symbols: AnySymbolLike[] | undefined | null,
  targetNamePath: string
): number | null {
  if (!symbols || symbols.length === 0 || !targetNamePath) {
    return null;
  }

  if (isDocumentSymbol(symbols[0])) {
    return findLineInTree(symbols as DocumentSymbolLike[], targetNamePath, []);
  }

  for (const sym of symbols as SymbolInformationLike[]) {
    const fullPath = sym.containerName ? `${sym.containerName}.${sym.name}` : sym.name;
    if (fullPath === targetNamePath) {
      return sym.location.range.start.line;
    }
  }
  return null;
}

function findLineInTree(
  symbols: DocumentSymbolLike[],
  targetNamePath: string,
  ancestors: string[]
): number | null {
  for (const sym of symbols) {
    const nextAncestors = [...ancestors, sym.name];
    const currentPath = nextAncestors.join('.');
    if (currentPath === targetNamePath) {
      return sym.selectionRange ? sym.selectionRange.start.line : sym.range.start.line;
    }
    if (sym.children && sym.children.length > 0 && targetNamePath.startsWith(`${currentPath}.`)) {
      const found = findLineInTree(sym.children, targetNamePath, nextAncestors);
      if (found !== null) {
        return found;
      }
    }
  }
  return null;
}

/**
 * Shifts previously recorded dirty line numbers when a subsequent edit inserts or removes lines above them.
 */
export function shiftDirtyLines(
  dirtyLines: number[],
  changeEndLine: number,
  delta: number
): number[] {
  if (delta === 0) {
    return dirtyLines;
  }
  return dirtyLines.map((line) => (line > changeEndLine ? Math.max(0, line + delta) : line));
}

/**
 * Formats a symbol's full namePath for compact sidebar display by stripping a redundant
 * leading segment that matches the file's basename (e.g. "ComplaintActionDialog.handleSubmit" -> "handleSubmit").
 */
export function formatSymbolDisplayLabel(symbolPath: string, fileBaseNameNoExt: string): string {
  const dotIdx = symbolPath.indexOf('.');
  if (dotIdx === -1 || !fileBaseNameNoExt) {
    return symbolPath;
  }
  const prefix = symbolPath.slice(0, dotIdx);
  if (prefix.toLowerCase() === fileBaseNameNoExt.toLowerCase()) {
    return symbolPath.slice(dotIdx + 1);
  }
  return symbolPath;
}
