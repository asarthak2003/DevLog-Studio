# DevLog Studio Release Notes

Record of changes, enhancements, and milestones across versions of DevLog Studio.

---

## [1.0.0] - 2026-12-19

### Added
- **When Did I Last Touch…?**: search recorded files, functions, branches and notes by when you last worked on them.
- **Weekly Report** and **Summarize Branch** (paste-ready pull-request summary), in the Timeline `…` menu.
- **CSV and Markdown timesheets** in Export Data…, per day or per branch, with optional rounding.
- **Standup templates**: Daily Scrum, Slack one-liner, Jira/Tempo worklog, Manager update, Detailed log; new `{nextSteps}` and `{uncommitted}` placeholders.
- **Bring History from a Moved Folder**: offered automatically when a project folder was moved or renamed.
- **Privacy & Data…** and **Developer Tools…** menus (`devlogstudio.developerMode`).
- `devlogstudio.respectGitignore` (default on): git-ignored files are not tracked or shown.
- Get Started walkthrough with illustrations, opened once on first install.
- **Report a Bug or Request a Feature…** with GitHub issue forms; bug reports prefill versions.
- New icon, contributor guide (`CONTRIBUTING.md`) and integration tests.

### Changed
- Command Palette reduced to 11 commands; the rest moved to menus, title bars and right-click.
- Notes store a one-way hash of the anchored line instead of the code; existing data is cleaned once on startup.
- `devlogstudio.storagePath` is now machine-scoped (User settings only).
- Errors in commands and event handlers are logged and reported instead of failing silently.

### Fixed
- Retention overwrote monthly summaries, losing earlier days of the month.
- Memory could grow without limit on long days: terminal, task and debug events and per-file symbols are now capped.

---

## [0.7.0] - 2026-12-18

### Added
- **Storage Compression, Custom Path & Memory Optimization (Phase 12):**
  - **Custom Storage Folder (`devlogstudio.storagePath`, `devlogstudio.changeStorageFolder`):** Lets users move DevLog data out of VS Code's `globalStorage` Cache folder onto any SSD/drive with safe data migration and automatic fallback.
  - **Minified JSON & `.json.gz` Compression (`src/storage/compact.ts`, `src/storage/store.ts`, `src/storage/retention.ts`):** Minifies active daily writes, automatically compacts and gzips closed past days (`devlogstudio.storage.compressAfterDays`, default `1`) and monthly summaries into `.json.gz`, and transparently reads both `.json` and `.json.gz`.
  - **Noise Pruning & Bounded Caches (`src/storage/compact.ts`, `src/tracking/symbolTracker.ts`):** Prunes transient zero-edit files, strips stale cursor/range metadata after 7 days, and caps `SymbolTracker` to a 10-document LRU cache.
  - **Unit Tests:** Added `test/unit/compact.test.ts` covering noise pruning, 7-day metadata stripping, and gzip round-trip compression.

---

## [0.6.0] - 2026-12-17

### Added
- **Offline AI / Assisted Code Tracking & Review Queue (Phase 11):**
  - **Pure Edit-Origin Classifier (`src/core/editOrigin.ts`):** Classifies edits locally into `manual` typing, `assisted` bursts (inline AI / bulk paste), and background `agent` edits with multi-cursor protection and false-positive suppression for Undo/Redo, format-on-save (`onWillSaveTextDocument`), and Git checkouts.
  - **Needs Review Queue (`src/core/activityModel.ts`, `src/tracking/editorTracker.ts`):** Tracks `manualLines`, `assistedLines`, `agentLines`, `reviewMs`, and `unreviewedRanges` per file; auto-clears `needsReview` when you scroll through (`onDidChangeTextEditorVisibleRanges`) or manually edit those lines.
  - **Timeline, Status Bar & Standup (`src/ui/timelineProvider.ts`, `src/ui/statusBar.ts`, `src/core/standupBuilder.ts`):** Displays `+X manual, +Y AI` splits and `Needs Review` badges in Timeline (click jumps to the first unreviewed line), pending review counts in the Status Bar tooltip, and `- Code split:` summaries in Standups.
  - **Settings & Tests:** Added `devlogstudio.aiTracking.enabled` and `devlogstudio.aiTracking.autoMarkReviewedOnScroll`, plus unit tests in `test/unit/editOrigin.test.ts`.

---

## [0.5.0] - 2026-12-16

### Added
- **Terminal, Debug, Tasks & Privacy Controls (Phase 9):**
  - **Opt-In Terminal Tracking (`src/tracking/terminalTracker.ts`, `src/core/redact.ts`, `src/core/classify.ts`):** Shell-integration command tracking (`off` by default, `namesOnly`, or `full` with layered secret redaction for tokens, passwords, URLs with credentials, env assignments, high-entropy strings, and custom regexes), low-confidence downgrade to `namesOnly`, 1-minute consecutive duplicate collapsing, and 500-event/day cap.
  - **Debug & Task Tracking (`src/tracking/debugTaskTracker.ts`):** Records debug session durations/breakpoint counts and task runs/exit codes.
  - **Timeline & Standup Activity (`src/ui/timelineProvider.ts`, `src/core/standupBuilder.ts`):** Added collapsed `Activity` group per session in Timeline and derived test-run / debug-session summaries in Standups.
  - **Privacy Controls (`src/features/privacy.ts`, `src/commands/dataCommands.ts`):** Added **`What Does DevLog Store?`** (`devlogstudio.whatDoesDevLogStore`), **`Stop Tracking This Workspace`** (`devlogstudio.stopTrackingWorkspace` / `devlogstudio.ignoreWorkspaces`), and **`Clear Today Only`** inside `devlogstudio.clearData`.
  - **Unit Tests:** Added `test/unit/redact.test.ts` covering 20+ command redaction cases and command classification.

---

## [0.4.1] - 2026-12-14

### Fixed & Improved
- **Midnight Rollover Data Integrity (`src/core/activityModel.ts`, `src/tracking/editorTracker.ts`):** `checkMidnightRollover()` now captures `previousSnapshot` before clearing state so yesterday's unsaved activity tail is flushed safely before starting the new day.
- **Local Time Consistency (`activityModel.ts`, `store.ts`, `merge.ts`, `migrate.ts`):** Standardized all date keys on `getLocalDateString()` to eliminate UTC vs. local-time mismatches.
- **Cross-Day Notes Persistence (`src/storage/store.ts`, `src/core/activityModel.ts`):** Unfinished notes and next steps from prior days are now carried over on startup (`loadOpenNotesFromRecentDays()`).
- **Storage Concurrency & Export (`src/storage/store.ts`):** Added an in-flight `flushPromise` coalescer to prevent concurrent `.tmp` write races, skipped unnecessary disk flushes on blur when clean, and included monthly `summaries/` in `exportAll()`.
- **File Rename Sync & Async UI (`src/core/activityModel.ts`, `src/ui/timelineProvider.ts`):** `renameFile()` now updates `session.files[]`, `SymbolTracker` guards against `document.isClosed`, and `TimelineProvider` uses async `fs.promises.access` and parallel `Promise.all` day loading.
- **UX & Codebase Cleanliness (`src/commands/`, `src/extension.ts`, `package.json`):** Extracted `dataCommands.ts` and `noteCommands.ts` out of `extension.ts`, grouped editor right-click actions under a single **DevLog Studio** submenu, and refreshed `Notes` on `clearData`.

---

## [0.4.0] - 2026-12-12

### Added
- **Resume View & Notes to Self (Phase 8):**
  - **Resume Last Session (`src/features/resume.ts`):** Added `devlogstudio.resumeLastSession` (`Ctrl+Alt+R` / `Cmd+Alt+R`) with a multi-select QuickPick pre-checking top edited files, saved cursor restoration + centered `revealRange`, missing-file reporting, branch-mismatch confirmation, and pending next-step count. Added optional once-per-day startup prompt (`devlogstudio.resume.promptOnStartup`).
  - **Line-Anchored Notes & Next Steps (`src/features/notes.ts`, `src/core/noteAnchor.ts`):** Added `devlogstudio.addNote` (`Ctrl+Alt+N` / `Cmd+Alt+N`, editor context menu, `!` prefix for next steps) and `devlogstudio.addNextStep`, with live line shifting on edits and automatic ±50-line / full-file re-anchoring on open (`stale` flag if missing).
  - **Gutter Markers & Sidebar View (`src/ui/notesDecorations.ts`, `src/ui/notesProvider.ts`):** Added custom SVG gutter icons (`media/note-icon.svg`, `media/next-icon.svg`, `media/stale-icon.svg`) with combined Markdown hover tooltips, plus the pinned **Notes & Next Steps** sidebar view (`devlogstudio.notes`) with *Toggle Done*, *Edit*, and *Delete* actions.
  - **Status Bar & Standup Integration (`src/ui/statusBar.ts`, `src/core/standupBuilder.ts`):** Shows open next-step counts in the Status Bar tooltip and optionally includes saved notes in standups via `devlogstudio.notes.includeInStandup`.
  - **Unit Tests:** Added `test/unit/noteAnchor.test.ts` covering line shifting, exact/nearby/full-file re-anchoring, and stale detection.

---

## [0.3.0] - 2026-12-08

### Added
- **Git Integration & Branch-Aware Sessions (Phase 7):**
  - **Defensive Git API Consumer (`src/tracking/gitTracker.ts`, `src/types/git.d.ts`):** Integrates with VS Code's built-in `vscode.git` extension with 300ms state-change debouncing, multi-repo URI routing, and graceful `(no git)` fallback when Git is unavailable or disabled.
  - **Pure State-Diff Engine (`src/core/gitStateDiff.ts`):** Detects branch switches, detached HEAD (`(detached @hash)`), and fast-forward single commits (`commit` events with short hash and subject) while ignoring noisy rebases/resets.
  - **Branch-Partitioned Sessions (`src/core/activityModel.ts`):** Automatically splits sessions on branch switches, tracks per-session `files[]` lists, and records `commit` and `branchSwitch` timeline events.
  - **Branch Grouping & Uncommitted Work View (`src/ui/timelineProvider.ts`, `src/ui/uncommittedProvider.ts`):** Added `Day → Branch → Session → File` grouping (configurable via `devlogstudio.timeline.groupBy`) with commit nodes, adaptive `RepoNode` grouping for multi-repo workspaces, `↑ N unpushed` indicators, `PR #...` merge formatting, and a dedicated **Uncommitted Work** view grouped by `repo (branch)`.
  - **Multi-Repo & Push Detection (`src/core/gitStateDiff.ts`, `src/core/activityModel.ts`):** Added per-repo branch tracking (`lastBranchByRepo`) so cross-repo file switches never create phantom sessions, plus terminal `git push` detection (`HEAD.ahead > 0 → 0`) and clean `(no git)` fallback for non-Git folders.
  - **Status Bar & Standup Integration (`src/ui/statusBar.ts`, `src/core/standupBuilder.ts`):** Displays active branch and uncommitted touched file indicator (`$(circle-filled)`) in the status bar, and lists branch commits plus uncommitted work in progress in standups.
  - **Unit Tests:** Added `test/unit/gitStateDiff.test.ts` covering branch formatting, switch detection, fast-forward commits, and rebase filtering.

---

## [0.2.1] - 2026-12-06

### Improved
- **Timeline Symbol Readability (`src/ui/timelineProvider.ts`, `src/core/symbolResolver.ts`):**
  - Fixed collapsible `FileNode`s rendering a folder icon by explicitly setting `ThemeIcon.File` and appending a compact `N sym` count to the file description.
  - Added `formatSymbolDisplayLabel()` to strip redundant filename-matching prefixes (e.g. `ComplaintActionDialog.handleSubmit` → `handleSubmit`) in narrow sidebars while keeping the full path in the Markdown hover tooltip.
  - Enabled resolution of depth-1 multi-line arrow functions/handlers inside top-level React functional components while continuing to ignore single-line local variables.

---

## [0.2.0] - 2026-12-06

### Added
- **Symbol-Level Tracking (Phase 6):**
  - **Pure Symbol Resolver (`src/core/symbolResolver.ts`):** Maps edited lines to the deepest containing `DocumentSymbol` path (e.g., `TokenStore.refresh`) or flat `SymbolInformation` range, filters out noisy local variables/properties while keeping top-level constants, and shifts pending dirty lines on insertions/deletions.
  - **Debounced Symbol Tracker (`src/tracking/symbolTracker.ts`):** Queries `vscode.executeDocumentSymbolProvider` per document after configurable quiet debounce (`devlogstudio.symbols.debounceMs`, default `1500ms`), caches results by `(uri, version)`, skips files over 20,000 lines, and caches missing-provider languages for 5 minutes.
  - **Timeline Symbol Nodes & Click-to-Jump (`src/ui/timelineProvider.ts`):** Added expandable symbol children under `FileNode` showing edit counts and kind-specific `ThemeIcon`s; clicking re-resolves the symbol's live line via `devlogstudio.openSymbol` (falling back to `lastKnownLine`).
  - **Settings & Unit Tests:** Added `devlogstudio.symbols.enabled` and `devlogstudio.symbols.debounceMs`, plus unit tests in `test/unit/symbolResolver.test.ts` and `test/unit/standupBuilder.test.ts`.

---

## [0.1.1] - 2026-12-04

### Changed
- **In-UI Workspace Manager (`devlogstudio.clearData`):**
  - Upgraded **Clear Workspace Data** into a QuickPick workspace manager listing every tracked workspace by **Name**, **`[id]`**, and **folder path** (plus orphaned `data/` folders), with options to clear a single workspace or **Clear ALL Workspaces Data**.
  - Updated `Store.clearData()` to also clean up `index.json` entries and `Store.listWorkspaces()` to discover any `data/` directories not yet indexed.

### Fixed
- Added `ActivityModel.reset()` so clearing the active workspace resets in-memory state in-place and immediately updates the Timeline sidebar and Status Bar instead of leaving stale session data in memory.

---

## [0.1.0] - 2026-12-04

### Added
- **Standup Export & Status Bar — MVP Complete (Phase 5):**
  - **Live Status Bar Item (`src/ui/statusBar.ts`):** Displays today's running active time (`$(history) Xh YYm`) with hover stats and click-to-open Timeline, plus `$(debug-pause) Paused` with warning background color when paused.
  - **Deterministic Standup Builder (`src/core/standupBuilder.ts`):** Rule-based summary generator that merges daily logs per project, filters low-touch noise, ranks files by active time + edit weight, collapses folders with 4+ files (`4 files in tests/auth`), and renders **Markdown**, **Plain Text**, **Slack**, or custom templates.
  - **Generate Standup Flow (`src/features/standup.ts`):** `devlogstudio.generateStandup` (`Ctrl+Alt+S` / `Cmd+Alt+S`) with QuickPick date ranges (*Since last working day*, *Today*, *Yesterday*, *Last 7 days*, *Custom range...*), remembered output format, clipboard copy, and untitled document preview.
  - **Standup Settings:** Added `devlogstudio.standup.defaultFormat`, `devlogstudio.standup.maxFiles`, and `devlogstudio.standup.template` with rich `markdownDescription` metadata.
  - **Unit Tests:** Added `test/unit/standupBuilder.test.ts` covering noise filtering, folder collapsing, Slack/Plain/Markdown renderers, custom template fallback, and empty-state handling.

---

## [0.0.3] - 2026-12-01

### Added
- **Timeline Sidebar (Phase 4):**
  - **Activity Bar View:** Added dedicated DevLog Studio Activity Bar container (`media/devlog-icon.svg`) with the **Timeline** tree view (`devlogstudio.timeline`) and empty-state welcome view.
  - **Hierarchical Tree (`Day -> Session -> File`):** Implemented `TimelineProvider` (`src/ui/timelineProvider.ts`) and discriminated union node types (`src/ui/timelineNodes.ts`) with lazy loading, stable node IDs, and top-50 per-session file capping (`…and N more`).
  - **Live Throttled Refresh & Visibility Gating:** Throttled tree updates to ~5s and gated refreshes on `treeView.visible` to avoid background CPU usage when hidden.
  - **View Header Status:** Displays today's active duration in `treeView.description` and paused state in `treeView.message`.
  - **Multi-Workspace Mode:** Added `devlogstudio.showAllProjects` setting and `devlogstudio.toggleShowAllProjects` toolbar command to group activity by workspace (`Store.listWorkspaces()`).
  - **Context Menu & Toolbar Actions:** Added `Refresh Timeline`, `Copy Relative Path`, `Reveal in Explorer`, `Ignore This File`, and `Ignore This Folder` (with Workspace/Global QuickPick).
  - **Deleted File Handling:** Marks files removed from disk with `(deleted)` and shows an informational notice on click instead of an error.
  - **Time Formatting Utilities:** Added `src/util/time.ts` (`formatDuration`, `formatRange`, `formatDayLabel`, `getLocalDateString`) with unit tests in `test/unit/time.test.ts`.

---

## [0.0.2] - 2026-11-24

### Added
- **Local Storage & Data Model (Phase 3):**
  - **Multi-Window Safe Persistence:** Partitioned daily files under `<globalStorage>/data/<workspaceId>/YYYY-MM-DD.<sessionId>.json` eliminating concurrency locks between multiple editor windows.
  - **Atomic Safe Writes:** Implemented write-to-temp and atomic overwrite via `workspace.fs.rename` to prevent torn JSON files on crashes or power loss.
  - **Reconciliation Engine:** Pure function `mergeDayLogs()` uniting independent window logs, computing cumulative active times, total edit counts, line additions/removals, earliest first-touch, and latest cursor positions.
  - **Write-Behind Flushing:** Background timer flushes every 30 seconds when dirty, plus immediate flushes on window blur, midnight rollover, and extension shutdown (`deactivate`).
  - **Schema Versioning & Migrations:** Framework in `storage/schema.ts` and `storage/migrate.ts` ensuring backward and forward compatibility.
  - **Data Retention & Monthly Roll-up:** Background roll-up task compressing daily logs older than `retentionDays` into monthly summaries under `summaries/<workspaceId>/YYYY-MM.json`.
  - **Quarantine Resilience:** Automatic isolation of corrupt files to `.corrupt-<timestamp>` preventing startup crashes.
  - **Data Control Commands:** Added `devlogstudio.openDataFolder`, `devlogstudio.exportData`, `devlogstudio.clearData`, and `devlogstudio.flushNow`.
- **Testing & QA Expansion:**
  - Automated unit test suites for `mergeDayLogs` (reconciliation and de-duplication) and `migrateDayLog`.
- **Licensing & Packaging:**
  - Custom Restricted / Source-Available Software License (`SEE LICENSE IN LICENSE`) protecting ownership and prohibiting unauthorized redistribution or sale.
  - Cleaned `.vscodeignore` to exclude CI/CD workflows, tests, and Docker files from the `.vsix` package.

---

## [0.0.1] - 2026-11-22

### Added
- **Project Foundation (Phase 1):**
  - Scaffolded extension targeting VS Code `^1.93.0` with strict TypeScript and esbuild bundler.
  - Composition root in `src/extension.ts` ensuring clean lifecycle disposal via `context.subscriptions`.
  - Structured leveled logger wrapping VS Code's `LogOutputChannel` with `info`, `warn`, `error`, and `debug` methods.
  - Base command: `DevLog Studio: Show Log` (`devlogstudio.showLog`).
- **Activity Capture Engine (Phase 2):**
  - **Interaction-Driven Heartbeats:** Event-driven active time tracking calculating deltas on user interactions without battery-draining polling timers.
  - **Idle Gap Detection:** Configurable idle timeout (`devlogstudio.idleTimeoutMinutes`) stopping time accumulation during inactivity.
  - **Window Focus Management:** Automatically caps and freezes active-time credit on window blur and safely resumes on focus.
  - **Edit Quantification:** Microsecond-cost $O(1)$ event handler recording lines added, lines removed, and edit counts without calling `document.getText()`.
  - **Ignore Engine:** Pure pattern filter using `picomatch` supporting globs (`devlogstudio.ignore`) and non-`file` URI scheme exclusion.
  - **In-Memory Activity Model:** Tracks file touches, cursor positions, visible scroll ranges, session intervals, and file renames/deletions.
  - **Diagnostic Command:** `DevLog Studio: Dump Activity Model to Log` (`devlogstudio.dumpModel`) outputting formatted ASCII activity summaries.
  - **Pause/Resume Control:** `DevLog Studio: Pause/Resume Tracking` (`devlogstudio.togglePause`).
- **Testing & Tooling:**
  - Fast, headless unit test suite using `tsx` and Node 22's native `node:test` runner.
  - Complete unit test coverage for `HeartbeatTracker`, `IgnoreFilter`, and `ActivityModel`.
  - ESLint configuration with strict typescript-eslint rules.
- **DevOps & Containerization:**
  - GitHub Actions CI workflow (`.github/workflows/ci.yml`) gating pull requests targeting `main`.
  - GitHub Actions release workflow (`.github/workflows/deploy-main.yml`) packaging `.vsix` and pushing Docker images to GitHub Container Registry (`ghcr.io`).
  - Multi-stage `Dockerfile` and `docker-compose.yml` packaging an interactive browser-based `code-server` sandbox with DevLog Studio pre-installed.
