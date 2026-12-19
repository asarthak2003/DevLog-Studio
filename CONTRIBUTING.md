# Contributing to DevLog Studio

Thank you for your interest in contributing suggestions or bug reports to **DevLog Studio**!

Please note that this repository is governed by the custom restricted license in [LICENSE](LICENSE). You may fork or branch to suggest fixes and improvements via pull requests, subject to the terms of that license.

## Local Development

```bash
npm install
npm run compile
npm test
npm run lint
npx tsc --noEmit
```

Press **`F5`** in VS Code to launch an Extension Development Host window.

## Architecture Guidelines

- Keep `src/core/` pure (zero `vscode` imports) so domain logic remains fast and unit-testable.
- Never add network requests, telemetry, or AI API calls — DevLog Studio is strictly 100% local and offline.
- Add or update unit tests in `test/unit/*.test.ts` for any pure logic changes.
