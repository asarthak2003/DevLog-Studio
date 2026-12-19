import * as vscode from 'vscode';
import { ActivityModel } from '../core/activityModel';
import { buildStandupText, ProjectDayLogs, StandupFormat } from '../core/standupBuilder';
import { DayLog } from '../core/types';
import { Store } from '../storage/store';
import { GitTracker } from '../tracking/gitTracker';
import { findTemplatePreset, STANDUP_TEMPLATE_PRESETS } from '../core/standupTemplates';
import { getLocalDateString } from '../util/time';

const LAST_FORMAT_KEY = 'devlogstudio.lastStandupFormat';

interface RangeSelection {
  dates: string[];
  label: string;
}

/**
 * Interactive command flow for generating deterministic standup summaries.
 */
export async function runGenerateStandup(
  context: vscode.ExtensionContext,
  store: Store,
  activityModel: ActivityModel,
  activeWorkspaceId: string,
  activeWorkspaceName: string,
  gitTracker?: GitTracker
): Promise<void> {
  const todayStr = getLocalDateString();

  // 1. Pick date range
  const rangePick = await vscode.window.showQuickPick(
    [
      { label: 'Since last working day', description: 'Most recent active day through today', id: 'sinceLast' },
      { label: 'Today', description: todayStr, id: 'today' },
      { label: 'Yesterday', description: 'Previous calendar day', id: 'yesterday' },
      { label: 'Last 7 days', description: 'Rolling 7-day summary', id: 'last7' },
      { label: 'Custom range...', description: 'Enter YYYY-MM-DD or YYYY-MM-DD..YYYY-MM-DD', id: 'custom' },
    ],
    { placeHolder: 'Select date range for standup summary' }
  );
  if (!rangePick) return;

  const range = await resolveDateRange(rangePick.id, store, activityModel, activeWorkspaceId);
  if (!range) return;

  // 2. Pick output format (remember last choice)
  const config = vscode.workspace.getConfiguration('devlogstudio');
  const defaultFmt = config.get<StandupFormat>('standup.defaultFormat', 'markdown');
  // Formats plus the template gallery. The last choice (format or preset id) is listed first.
  const lastChoice = context.globalState.get<string>(LAST_FORMAT_KEY, defaultFmt);
  type FormatItem = vscode.QuickPickItem & { format?: StandupFormat; presetId?: string };
  const baseFormats: FormatItem[] = [
    { label: 'Markdown', description: 'Headings & bullet points', format: 'markdown' },
    { label: 'Plain Text', description: 'Clean text without markup', format: 'plain' },
    { label: 'Slack', description: '*Bold* & • bullets for Slack', format: 'slack' },
  ];
  const presets: FormatItem[] = STANDUP_TEMPLATE_PRESETS.map((p) => ({
    label: `$(layout) ${p.name}`,
    description: p.description,
    presetId: p.id,
  }));
  const lastItem = [...baseFormats, ...presets].find((i) => (i.presetId ?? i.format) === lastChoice);
  const formatOptions: FormatItem[] = [
    ...(lastItem ? [{ ...lastItem, description: `${lastItem.description} (last used)` }] : []),
    ...baseFormats.filter((i) => i !== lastItem),
    { label: 'Templates', kind: vscode.QuickPickItemKind.Separator },
    ...presets.filter((i) => i !== lastItem),
  ];

  const formatPick = await vscode.window.showQuickPick(formatOptions, {
    placeHolder: 'Select a standup format or template',
  });
  if (!formatPick) return;

  await context.globalState.update(LAST_FORMAT_KEY, formatPick.presetId ?? formatPick.format);
  const preset = findTemplatePreset(formatPick.presetId);
  const chosenFormat: StandupFormat =
    formatPick.format ?? (preset?.language === 'markdown' ? 'markdown' : 'plain');

  // 3. Load logs (with progress if > 7 days)
  const loadProjects = async (): Promise<ProjectDayLogs[]> => {
    const workspaces = await store.listWorkspaces();
    const targetWorkspaces =
      workspaces.length > 0
        ? workspaces
        : [{ id: activeWorkspaceId, name: activeWorkspaceName, folderPath: '', lastSeen: Date.now() }];

    const results: ProjectDayLogs[] = [];
    for (const ws of targetWorkspaces) {
      const days: DayLog[] = [];
      for (const date of range.dates) {
        if (ws.id === activeWorkspaceId && date === todayStr) {
          const snap = activityModel.getSnapshot();
          if (snap.sessions.length > 0 || Object.keys(snap.files).length > 0) {
            days.push(snap);
            continue;
          }
        }
        const loaded = await store.loadDay(ws.id, date);
        if (loaded) {
          days.push(loaded);
        }
      }
      if (days.length > 0) {
        const includesToday = range.dates.includes(todayStr);
        const uncommittedFiles =
          ws.id === activeWorkspaceId && includesToday && gitTracker
            ? gitTracker.getUncommittedTouchedFiles().map((f) => f.relativePath)
            : undefined;
        results.push({ workspaceId: ws.id, projectName: ws.name, days, uncommittedFiles });
      }
    }
    return results;
  };

  const projects =
    range.dates.length > 7
      ? await vscode.window.withProgress(
          { location: vscode.ProgressLocation.Notification, title: 'DevLog Studio: Building standup summary...' },
          loadProjects
        )
      : await loadProjects();

  // 4. Build & render
  const minTouchSeconds = config.get<number>('minTouchSeconds', 5);
  const maxFiles = config.get<number>('standup.maxFiles', 8);
  const template = preset ? preset.template : config.get<string>('standup.template', '');
  const includeNotes = config.get<boolean>('notes.includeInStandup', false);

  const output = buildStandupText(projects, {
    dateLabel: range.label,
    minTouchSeconds,
    maxFiles,
    format: chosenFormat,
    template,
    includeNotes,
  });

  if (!output) {
    vscode.window.showInformationMessage(
      `DevLog Studio: No recorded activity found for "${range.label}".`
    );
    return;
  }

  // 5. Copy to clipboard & open untitled document
  await vscode.env.clipboard.writeText(output);
  const doc = await vscode.workspace.openTextDocument({
    content: output,
    language: chosenFormat === 'markdown' ? 'markdown' : 'plaintext',
  });
  await vscode.window.showTextDocument(doc, { preview: false });

  vscode.window.showInformationMessage('DevLog Studio: Standup summary copied to clipboard!');
}

async function resolveDateRange(
  rangeId: string,
  store: Store,
  activityModel: ActivityModel,
  activeWorkspaceId: string
): Promise<RangeSelection | null> {
  const now = new Date();
  const todayStr = getLocalDateString(now);

  if (rangeId === 'today') {
    return { dates: [todayStr], label: `Today (${todayStr})` };
  }

  if (rangeId === 'yesterday') {
    const y = new Date(now);
    y.setDate(y.getDate() - 1);
    const yStr = getLocalDateString(y);
    return { dates: [yStr], label: `Yesterday (${yStr})` };
  }

  if (rangeId === 'last7') {
    const dates = buildDateSpan(shiftDate(now, -6), now);
    return { dates, label: `${dates[0]} to ${todayStr}` };
  }

  if (rangeId === 'sinceLast') {
    const recordedDays = await store.listDays(activeWorkspaceId);
    const previousActive = recordedDays.find((d) => d < todayStr);
    if (!previousActive) {
      const snap = activityModel.getSnapshot();
      const hasToday = snap.sessions.length > 0 || Object.keys(snap.files).length > 0;
      return { dates: [todayStr], label: hasToday ? `Today (${todayStr})` : todayStr };
    }
    const startDate = parseLocalDate(previousActive);
    const dates = startDate ? buildDateSpan(startDate, now) : [previousActive, todayStr];
    return { dates, label: `${previousActive} – ${todayStr}` };
  }

  if (rangeId === 'custom') {
    const input = await vscode.window.showInputBox({
      prompt: 'Enter a date (YYYY-MM-DD) or range (YYYY-MM-DD..YYYY-MM-DD)',
      placeHolder: `${todayStr} or 2026-12-01..${todayStr}`,
      validateInput: (val) => {
        const trimmed = val.trim();
        if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return null;
        if (/^\d{4}-\d{2}-\d{2}\.\.\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
          const [a, b] = trimmed.split('..');
          return a <= b ? null : 'Start date must be on or before end date';
        }
        return 'Use YYYY-MM-DD or YYYY-MM-DD..YYYY-MM-DD';
      },
    });
    if (!input) return null;

    const trimmed = input.trim();
    if (!trimmed.includes('..')) {
      return { dates: [trimmed], label: trimmed };
    }
    const [startStr, endStr] = trimmed.split('..');
    const start = parseLocalDate(startStr);
    const end = parseLocalDate(endStr);
    if (!start || !end) return null;
    const dates = buildDateSpan(start, end);
    return { dates, label: `${startStr} – ${endStr}` };
  }

  return null;
}

function shiftDate(base: Date, deltaDays: number): Date {
  const d = new Date(base);
  d.setDate(d.getDate() + deltaDays);
  return d;
}

function parseLocalDate(dateStr: string): Date | null {
  const [y, m, d] = dateStr.split('-').map(Number);
  if (!y || !m || !d) return null;
  return new Date(y, m - 1, d);
}

function buildDateSpan(start: Date, end: Date): string[] {
  const dates: string[] = [];
  const cur = new Date(start.getFullYear(), start.getMonth(), start.getDate());
  const last = new Date(end.getFullYear(), end.getMonth(), end.getDate());
  while (cur <= last && dates.length < 366) {
    dates.push(getLocalDateString(cur));
    cur.setDate(cur.getDate() + 1);
  }
  return dates;
}
