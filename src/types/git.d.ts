import * as vscode from 'vscode';

export type APIState = 'uninitialized' | 'initialized';

export interface Branch {
  readonly name?: string;
  readonly commit?: string;
  readonly upstream?: {
    readonly name: string;
    readonly remote: string;
    readonly commit?: string;
  };
  readonly ahead?: number;
  readonly behind?: number;
}

export interface Commit {
  readonly hash: string;
  readonly message: string;
  readonly parents: string[];
  readonly authorDate?: Date;
}

export interface Change {
  readonly uri: vscode.Uri;
  readonly originalUri: vscode.Uri;
  readonly renameUri: vscode.Uri | undefined;
  readonly status: number;
}

export interface RepositoryState {
  readonly HEAD: Branch | undefined;
  readonly workingTreeChanges: Change[];
  readonly indexChanges: Change[];
  readonly onDidChange: vscode.Event<void>;
}

export interface Repository {
  readonly rootUri: vscode.Uri;
  readonly state: RepositoryState;
  getCommit(ref: string): Promise<Commit>;
  /** Returns the subset of fsPaths that .gitignore excludes. Missing on very old Git extensions. */
  checkIgnore?(paths: string[]): Promise<Set<string>>;
}

export interface GitAPI {
  readonly state: APIState;
  readonly repositories: Repository[];
  readonly onDidChangeState: vscode.Event<APIState>;
  readonly onDidOpenRepository: vscode.Event<Repository>;
  readonly onDidCloseRepository: vscode.Event<Repository>;
  getRepository(uri: vscode.Uri): Repository | null;
}

export interface GitExtension {
  readonly enabled: boolean;
  getAPI(version: 1): GitAPI;
}
