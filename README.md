# DevLog Studio

**Your work, remembered. Resume tomorrow, report in seconds.**

DevLog Studio quietly keeps a diary of your coding: which files and functions you worked on, for how long, on which branch, and what you committed. Use it to pick up exactly where you left off, write your standup in one keystroke, fill in a timesheet, or answer "when did I last touch this?".

Everything stays on your computer. No account, no cloud, no telemetry, and your code is never stored.

---

## Features

### Timeline of your day

A sidebar view of your work, grouped **Day → Branch → Session → File**, down to the functions and classes you edited. It also shows commits, time spent, lines added and removed, and (optionally) the tests, tasks and debug sessions you ran. **Uncommitted Work** lists the changed files you actually touched, so they don't get forgotten.

### Standups in one keystroke

Press `Ctrl+Alt+S` (`Cmd+Alt+S` on macOS) and pick a period: since your last working day, today, yesterday, the last 7 days or a custom range. The summary is copied to your clipboard as Markdown, plain text or Slack, or with a ready-made template:

- Daily Scrum (Yesterday / Today / Blockers)
- Slack one-liner
- Jira / Tempo worklog
- Manager update
- Detailed engineering log

You can also write your own template in Settings.

### Resume where you left off

**Resume Last Session** (`Ctrl+Alt+R`) reopens the files from your last session at the same cursor positions and shows your open next steps. DevLog can also offer this once a day when VS Code starts.

### Notes and next steps

Press `Ctrl+Alt+N` to pin a private note to a line of code. Start it with `!` to make it a next step. Notes follow their line as you edit the file, show in the gutter, and can be marked done, edited or deleted from there.

### When did I last touch…?

Search every file, function, branch and note you have worked on, and see when you last touched it, on how many days and for how long. Pick a result to jump straight to it.

### Weekly report and branch summaries

- **Weekly Report:** this week or last week at a glance: time per day, the change from the week before, branches, most worked-on files and commits.
- **Summarize Branch:** everything you did on one branch (commits, files, functions, open next steps) as Markdown, ready to paste into a pull request.

Both are in the Timeline's **…** menu. Summarize Branch is also on a branch's right-click menu.

### Timesheets

**Export Data…** creates a **CSV** or **Markdown** timesheet for this or last week, this or last month, the last 30 days or all history. Choose one row per day or per day and branch, and optionally round to 6, 15 or 30 minutes. The CSV opens cleanly in Excel and Google Sheets. A full JSON backup is also available.

### AI-assisted code tracking

DevLog tells apart lines you typed from lines inserted in bursts (AI completions, pastes) or by agents, entirely offline. Files with AI-written lines you haven't looked at yet are marked **Needs Review**; scrolling through them clears the mark.

### Built for real projects

- **Git-aware:** sessions are split by branch, and git-ignored files are skipped.
- **Multiple windows:** several VS Code windows on the same project are merged safely.
- **Moved a project folder?** DevLog offers to bring the old history along.
- **Remote-friendly:** works in Remote-SSH, WSL and Dev Containers.
- **Light on resources:** no typing lag; old days are compressed and rolled up into monthly totals.

---

## Getting Started

1. Install DevLog Studio and start coding. Tracking starts on its own.
2. Click the **DevLog Studio** icon (a page with a bookmark) in the Activity Bar to see your Timeline.
3. Press `Ctrl+Alt+S` for your first standup.

The **Get Started** walkthrough opens the first time. You can reopen it any time with **DevLog Studio: Get Started**.

---

## Commands

Open the Command Palette (`Ctrl+Shift+P` / `Cmd+Shift+P`) and type **DevLog Studio**.

| Command | What it does | Shortcut |
|---|---|---|
| **Generate Standup…** | Builds a standup for a period and copies it to the clipboard. | `Ctrl+Alt+S` |
| **Resume Last Session** | Reopens your last session's files at their cursor positions. | `Ctrl+Alt+R` |
| **Add Note or Next Step…** | Adds a note at the cursor line. Start with `!` for a next step. | `Ctrl+Alt+N` |
| **Notes…** | Lists all notes; jump to one, or mark it done, edit or delete it. | |
| **When Did I Last Touch…?** | Searches your recorded files, functions, branches and notes. | |
| **Export Data…** | CSV or Markdown timesheet, or a full JSON backup. | |
| **Pause/Resume Tracking** | Stops or restarts all tracking. | |
| **Open Timeline** | Shows the DevLog Studio sidebar. | |
| **Privacy & Data…** | What DevLog stores, data folder, moving or merging data, stop tracking a workspace, clear data. | |
| **Get Started** | Opens the walkthrough. | |
| **Report a Bug or Request a Feature…** | Opens a GitHub form in your browser. Nothing is sent unless you submit it. | |

More actions are where you need them: the Timeline title bar and **…** menu, right-click on Timeline items, right-click in the editor, and the note icons in the gutter.

On macOS, use `Cmd` instead of `Ctrl` in the shortcuts.

---

## Privacy

- **No network access.** DevLog Studio has no network code, no analytics and no external services.
- **Your code is never stored.** Only file paths, times, counts, symbol names, branch names and commit messages. Notes re-align using a one-way hash of the line, never the line itself.
- **Your data stays on your disk**, in VS Code's extension storage or a folder you choose.
- **Terminal tracking is off by default.** When turned on, secrets such as tokens, passwords and keys are removed before anything is saved.
- **You stay in control.** Pause at any time, see exactly what is stored, stop tracking a workspace, export your data, or delete it, all from **Privacy & Data…**.

---

## Settings

Open Settings (`Ctrl+,` / `Cmd+,`) and search for **DevLog Studio**.

**Tracking**

| Setting | Default | Description |
|---|:---:|---|
| `devlogstudio.idleTimeoutMinutes` | `3` | Minutes without activity before time stops counting. |
| `devlogstudio.sessionGapMinutes` | `30` | Minutes of inactivity that start a new session. |
| `devlogstudio.minTouchSeconds` | `5` | Seconds a file must be open to count as touched when it wasn't edited. |
| `devlogstudio.ignore` | see below | Glob patterns for files that are never tracked. |
| `devlogstudio.respectGitignore` | `true` | Skip files excluded by `.gitignore`. |
| `devlogstudio.ignoreWorkspaces` | `[]` | Workspace paths or IDs that are never tracked. |
| `devlogstudio.symbols.enabled` | `true` | Record which functions, methods and classes you edit. |
| `devlogstudio.symbols.debounceMs` | `1500` | Delay (ms) before looking up symbols after an edit. |
| `devlogstudio.aiTracking.enabled` | `true` | Separate typed lines from AI-assisted and agent edits. |
| `devlogstudio.aiTracking.autoMarkReviewedOnScroll` | `true` | Clear **Needs Review** when you scroll through AI-written lines. |
| `devlogstudio.terminal.mode` | `off` | Terminal command tracking: `off`, `namesOnly` or `full` (redacted). |
| `devlogstudio.terminal.redactPatterns` | `[]` | Extra regular expressions to mask in recorded commands. |
| `devlogstudio.terminal.excludeCommands` | `ssh`, `gpg`, `pass`, `aws configure` | Commands that are never recorded. |

Default ignore patterns: `**/node_modules/**`, `**/.git/**`, `**/dist/**`, `**/out/**`, `**/build/**`, `**/*.lock`, `**/package-lock.json`, `**/*.min.*`.

**Timeline and notes**

| Setting | Default | Description |
|---|:---:|---|
| `devlogstudio.timeline.groupBy` | `branch` | Group sessions by `branch`, or show `session`s directly under each day. |
| `devlogstudio.showAllProjects` | `false` | Show activity from all your projects in the Timeline. |
| `devlogstudio.uncommitted.showAll` | `false` | Show all uncommitted files, not only the ones you touched. |
| `devlogstudio.resume.promptOnStartup` | `once` | Offer to resume your last session at startup: `always`, `once` a day or `never`. |
| `devlogstudio.notes.showInlineHint` | `true` | Show a short hint at the end of lines that have a note. |
| `devlogstudio.notes.storeAnchorText` | `true` | Store a one-way hash of a note's line so it can follow edits. |
| `devlogstudio.notes.includeInStandup` | `false` | Include notes and next steps in standups. |

**Standups**

| Setting | Default | Description |
|---|:---:|---|
| `devlogstudio.standup.defaultFormat` | `markdown` | Default format: `markdown`, `plain` or `slack`. |
| `devlogstudio.standup.maxFiles` | `8` | Maximum files or folders listed per project. |
| `devlogstudio.standup.template` | `""` | Your own template. Placeholders: `{date}` `{project}` `{branch}` `{activeTime}` `{sessions}` `{files}` `{functions}` `{commits}` `{linesAdded}` `{linesRemoved}` `{nextSteps}` `{uncommitted}`. |

**Storage**

| Setting | Default | Description |
|---|:---:|---|
| `devlogstudio.retentionDays` | `90` | Days of detailed history to keep before rolling them into monthly totals. |
| `devlogstudio.storage.compressAfterDays` | `1` | Compress daily logs older than this many days. |
| `devlogstudio.storagePath` | `""` | Store data in this folder instead of VS Code's extension storage. User settings only. To move existing data, use **Privacy & Data… → Change Data Storage Folder…**. |
| `devlogstudio.developerMode` | `false` | Show **Developer Tools…** (log, manual save) in the Command Palette. |

---

## FAQ

**Where is my data stored?**
By default in VS Code's storage for this extension. **Privacy & Data… → Open Data Folder** shows the exact folder, and **What Does DevLog Store?** explains every field.

**Does it slow down VS Code?**
No. Typing only updates counters in memory; saving to disk and looking up symbols happen in the background.

**How does it work with Remote-SSH, WSL or Dev Containers?**
DevLog runs where your workspace runs, so remote activity is stored on that remote machine.

**I moved or renamed my project folder and my history is gone.**
History is tied to the folder's location. The first time you open the moved folder, DevLog offers to bring the old history along. You can also run **Privacy & Data… → Bring History from a Moved Folder**.

**How do I delete my data?**
**Privacy & Data… → Clear Workspace Data** clears today only, one workspace, or everything.

**I don't see the Timeline buttons.**
VS Code shows view buttons only when your mouse is over the view. To always show them, turn on the VS Code setting `workbench.view.alwaysShowHeaderActions`.

---

## Feedback

Found a bug or have an idea? Run **DevLog Studio: Report a Bug or Request a Feature…**, or open an issue on [GitHub](https://github.com/asarthak2003/DevLog-Studio/issues).

---

## License

Copyright (c) 2026 Sarthak (asarthak2003). All rights reserved.

This software is source-available for evaluation and contributions via the official repository. Redistribution, modification for independent release, sublicensing, and commercial sale are strictly prohibited. See [LICENSE](LICENSE) for details.
