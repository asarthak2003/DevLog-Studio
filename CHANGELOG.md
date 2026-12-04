# DevLog Studio Release Notes

Record of changes, enhancements, and milestones across versions of DevLog Studio.

---

## [Unreleased]

### Planned
- **Phase 6:** AST symbol-level attribution ("edited `TokenStore.refresh`" via document symbol providers).
- **Phase 7:** Git branch-aware session grouping, commit events, and uncommitted changes tracker.
- **Phase 8:** Session context resumption (reopening files at saved cursor lines) and private gutter notes.
- **Phase 9:** Terminal command tracking with secret redaction, debug session metrics, and privacy auditing.
- **Phase 10:** Hardening, comprehensive performance profiling, and dual distribution to VS Code Marketplace and Open VSX.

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
