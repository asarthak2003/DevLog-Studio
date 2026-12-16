import { DayLog, FileStats, Session, SymbolStats, TimelineEvent } from '../core/types';

export interface ProjectNode {
  kind: 'project';
  workspaceId: string;
  workspaceName: string;
  folderPath: string;
}

export interface DayNode {
  kind: 'day';
  workspaceId: string;
  folderPath: string;
  date: string;
  log: DayLog;
}

export interface RepoNode {
  kind: 'repo';
  workspaceId: string;
  folderPath: string;
  date: string;
  repoName: string;
  branchLabel: string;
  sessions: Session[];
  commitCount: number;
  log: DayLog;
}

export interface BranchNode {
  kind: 'branch';
  workspaceId: string;
  folderPath: string;
  date: string;
  repoName?: string;
  branch: string;
  sessions: Session[];
  commitCount: number;
  log: DayLog;
}

export interface CommitNode {
  kind: 'commit';
  workspaceId: string;
  date: string;
  branch: string;
  hash: string;
  subject: string;
  time: number;
}

export interface SessionNode {
  kind: 'session';
  workspaceId: string;
  folderPath: string;
  date: string;
  session: Session;
  log: DayLog;
}

export interface FileNode {
  kind: 'file';
  workspaceId: string;
  folderPath: string;
  date: string;
  sessionId: string;
  relativePath: string;
  stats: FileStats;
  deleted: boolean;
}

export interface SymbolNode {
  kind: 'symbol';
  workspaceId: string;
  folderPath: string;
  date: string;
  sessionId: string;
  relativePath: string;
  symbolPath: string;
  stats: SymbolStats;
  deleted: boolean;
}

export interface ActivityGroupNode {
  kind: 'activityGroup';
  workspaceId: string;
  date: string;
  sessionId: string;
  events: TimelineEvent[];
}

export interface ActivityEventNode {
  kind: 'activityEvent';
  workspaceId: string;
  date: string;
  sessionId: string;
  event: TimelineEvent;
  index: number;
}

export interface MoreFilesNode {
  kind: 'moreFiles';
  workspaceId: string;
  date: string;
  sessionId: string;
  remainingCount: number;
}

export type TimelineNode =
  | ProjectNode
  | DayNode
  | RepoNode
  | BranchNode
  | CommitNode
  | SessionNode
  | ActivityGroupNode
  | ActivityEventNode
  | FileNode
  | SymbolNode
  | MoreFilesNode;
