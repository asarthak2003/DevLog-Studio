/**
 * Built-in standup template gallery. Templates use the same placeholders as
 * `devlogstudio.standup.template`:
 * {date} {project} {branch} {activeTime} {sessions} {files} {functions} {commits}
 * {linesAdded} {linesRemoved} {nextSteps} {uncommitted}
 * Each template is rendered once per project and joined with a blank line.
 */

export interface StandupTemplatePreset {
  id: string;
  name: string;
  description: string;
  template: string;
  /** Language for the result document. */
  language: 'markdown' | 'plaintext';
}

export const STANDUP_TEMPLATE_PRESETS: StandupTemplatePreset[] = [
  {
    id: 'scrum',
    name: 'Daily Scrum (Yesterday / Today / Blockers)',
    description: 'The classic three-question standup',
    language: 'markdown',
    template: [
      '**{project}** · {date}',
      '',
      '**Yesterday**',
      '- Worked {activeTime} on `{branch}`: {files}',
      '- Commits: {commits}',
      '',
      '**Today**',
      '- {nextSteps}',
      '',
      '**Blockers**',
      '- None',
    ].join('\n'),
  },
  {
    id: 'slackBrief',
    name: 'Slack one-liner',
    description: 'Short status for a busy channel',
    language: 'plaintext',
    template: ':computer: *{project}* ({branch}) · {activeTime} · +{linesAdded}/−{linesRemoved} · commits: {commits} · next: {nextSteps}',
  },
  {
    id: 'worklog',
    name: 'Jira / Tempo worklog',
    description: 'One pipe-separated line per project for time logging',
    language: 'plaintext',
    template: '{date} | {project} | {branch} | {activeTime} | {commits}',
  },
  {
    id: 'manager',
    name: 'Manager update',
    description: 'Plain prose for email or Teams',
    language: 'plaintext',
    template: [
      '{project} ({date})',
      'I spent {activeTime} across {sessions} session(s) on {branch}, mainly in {files}.',
      'Committed: {commits}.',
      'Still in progress: {uncommitted}.',
      'Next: {nextSteps}.',
    ].join('\n'),
  },
  {
    id: 'detailed',
    name: 'Detailed engineering log',
    description: 'Functions, lines and files for a personal log',
    language: 'markdown',
    template: [
      '### {project} · {date}',
      '- **Branch:** {branch}',
      '- **Time:** {activeTime} ({sessions} sessions)',
      '- **Changes:** +{linesAdded} / −{linesRemoved} in {files}',
      '- **Functions:** {functions}',
      '- **Commits:** {commits}',
      '- **Uncommitted:** {uncommitted}',
      '- **Next steps:** {nextSteps}',
    ].join('\n'),
  },
];

export function findTemplatePreset(id: string | undefined): StandupTemplatePreset | undefined {
  return STANDUP_TEMPLATE_PRESETS.find((p) => p.id === id);
}
