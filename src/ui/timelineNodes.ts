import { DayLog, FileStats, Session } from '../core/types';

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
  | SessionNode
  | FileNode
  | MoreFilesNode;
