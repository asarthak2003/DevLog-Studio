export type TerminalTrackingMode = 'off' | 'namesOnly' | 'full';

export const DEFAULT_EXCLUDED_COMMANDS = ['ssh', 'gpg', 'pass', 'aws configure'];

const SENSITIVE_FLAG_PATTERN =
  /(--?(?:password|passwd|pwd|token|secret|api[-_]?key|auth|credential|access[-_]?token|pat))(\s*=\s*|\s+)("[^"]*"|'[^']*'|\S+)/gi;
const SHORT_PASSWORD_FLAG_PATTERN = /(\s-p)(\s+)("[^"]*"|'[^']*'|\S+)/g;
const ENV_ASSIGNMENT_PATTERN =
  /\b([A-Z0-9_]*(?:PASS|PASSWORD|SECRET|TOKEN|KEY|AUTH|CRED|PAT)[A-Z0-9_]*)=("[^"]*"|'[^']*'|\S+)/gi;
const URL_CREDENTIALS_PATTERN = /(https?:\/\/)([^:\s/@]+):([^@\s/]+)@/gi;
const BEARER_PATTERN = /(Bearer\s+)[A-Za-z0-9._~+/-]{8,}=*/gi;
const KNOWN_TOKEN_PREFIX_PATTERN = /\b(ghp_|gho_|ghu_|ghs_|ovsxap_|sk-|AKIA|eyJ)[A-Za-z0-9._-]{8,}/g;
const LONG_HIGH_ENTROPY_PATTERN = /\b[A-Za-z0-9+/=_-]{32,}\b/g;

export interface RedactOptions {
  mode: TerminalTrackingMode;
  extraPatterns?: string[];
  excludeCommands?: string[];
  onInvalidPattern?: (pattern: string) => void;
}

/**
 * Extracts executable + optional first subcommand (e.g. "npm test", "git commit").
 */
export function extractCommandNameOnly(rawCommand: string): string {
  const trimmed = rawCommand.trim();
  if (!trimmed) return '';

  // Skip leading ENV=val prefixes
  const parts = trimmed.split(/\s+/);
  let idx = 0;
  while (idx < parts.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(parts[idx])) {
    idx++;
  }
  if (idx >= parts.length) {
    return parts[0].split('=')[0] || '';
  }

  const exe = parts[idx];
  const next = parts[idx + 1];
  if (next && !next.startsWith('-') && !next.includes('/') && !next.includes('\\') && !next.includes('=')) {
    return `${exe} ${next}`;
  }
  return exe;
}

/**
 * Pure command redaction applied BEFORE anything reaches the model or disk.
 * Returns null if tracking is off or the command is excluded.
 */
export function redactCommand(rawCommand: string, options: RedactOptions): string | null {
  if (options.mode === 'off') return null;

  const trimmed = (rawCommand || '').trim();
  if (!trimmed) return null;

  const excludes = (options.excludeCommands ?? DEFAULT_EXCLUDED_COMMANDS)
    .map((c) => c.trim().toLowerCase())
    .filter(Boolean);

  const lowerTrimmed = trimmed.toLowerCase();
  const nameOnly = extractCommandNameOnly(trimmed);
  const lowerNameOnly = nameOnly.toLowerCase();

  for (const ex of excludes) {
    if (lowerNameOnly === ex || lowerNameOnly.startsWith(`${ex} `) || lowerTrimmed === ex || lowerTrimmed.startsWith(`${ex} `)) {
      return null;
    }
  }

  if (options.mode === 'namesOnly') {
    return nameOnly || null;
  }

  // Full mode with layered redaction
  let sanitized = trimmed;
  sanitized = sanitized.replace(URL_CREDENTIALS_PATTERN, '$1***:***@');
  sanitized = sanitized.replace(SENSITIVE_FLAG_PATTERN, '$1$2***');
  sanitized = sanitized.replace(SHORT_PASSWORD_FLAG_PATTERN, '$1$2***');
  sanitized = sanitized.replace(ENV_ASSIGNMENT_PATTERN, '$1=***');
  sanitized = sanitized.replace(BEARER_PATTERN, '$1***');
  sanitized = sanitized.replace(KNOWN_TOKEN_PREFIX_PATTERN, '***');
  sanitized = sanitized.replace(LONG_HIGH_ENTROPY_PATTERN, (match) => {
    // Avoid masking file paths if somehow matched (slashes handled by \b, but keep safe)
    if (match.includes('/') || match.includes('\\')) return match;
    return '***';
  });

  if (options.extraPatterns && options.extraPatterns.length > 0) {
    for (const pat of options.extraPatterns) {
      if (!pat || !pat.trim()) continue;
      try {
        const rx = new RegExp(pat, 'g');
        sanitized = sanitized.replace(rx, '***');
      } catch {
        options.onInvalidPattern?.(pat);
      }
    }
  }

  return sanitized;
}
