export type CommandCategory =
  | 'test'
  | 'build'
  | 'install'
  | 'lint'
  | 'git'
  | 'docker'
  | 'run'
  | 'other';

const CATEGORY_RULES: Array<{ category: CommandCategory; pattern: RegExp }> = [
  {
    category: 'test',
    pattern: /\b(test|vitest|jest|pytest|mocha|ava|tap|cargo\s+test|go\s+test|mvn\s+test|dotnet\s+test|playwright|cypress)\b/i,
  },
  {
    category: 'lint',
    pattern: /\b(lint|eslint|prettier|tsc\b|typecheck|flake8|ruff|clippy|pylint)\b/i,
  },
  {
    category: 'build',
    pattern: /\b(build|compile|bundle|webpack|esbuild|vite\s+build|rollup|cargo\s+build|go\s+build|mvn\s+(package|compile)|gradle|vsce\s+package)\b/i,
  },
  {
    category: 'install',
    pattern: /\b(npm\s+(install|i|ci|add|remove)|pnpm\s+(install|add|remove)|yarn\s+(install|add|remove)|pip\s+install|poetry\s+install|cargo\s+add|apt\s+install|brew\s+install)\b/i,
  },
  {
    category: 'git',
    pattern: /^(git|gh)\b/i,
  },
  {
    category: 'docker',
    pattern: /^(docker|docker-compose|kubectl|helm|podman)\b/i,
  },
  {
    category: 'run',
    pattern: /\b(start|dev|serve|watch|uvicorn|nodemon|tsx|node|python|go\s+run|cargo\s+run)\b/i,
  },
];

/**
 * Data-driven pure classifier mapping terminal commands or task names to categories.
 */
export function classifyCommand(commandOrTaskName: string): CommandCategory {
  const text = (commandOrTaskName || '').trim();
  if (!text) return 'other';

  for (const rule of CATEGORY_RULES) {
    if (rule.pattern.test(text)) {
      return rule.category;
    }
  }
  return 'other';
}
