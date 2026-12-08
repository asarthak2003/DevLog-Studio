export interface RepoSnapshot {
  branch: string | undefined;
  commit: string | undefined;
  ahead?: number;
}

export interface CommitDetails {
  hash: string;
  message: string;
  parents: string[];
  authorDate?: Date;
}

export interface BranchSwitchDiff {
  from: string;
  to: string;
}

export interface CommitEventDiff {
  hash: string;
  subject: string;
  time: number;
  branch: string;
}

export interface PushEventDiff {
  branch: string;
  time: number;
}

export interface GitDiffResult {
  currentBranch: string;
  branchSwitch: BranchSwitchDiff | null;
  commitEvent: CommitEventDiff | null;
  pushEvent: PushEventDiff | null;
}

/**
 * Formats a Git branch name or detached HEAD commit into a displayable branch label.
 */
export function formatBranchName(name?: string, commit?: string): string {
  if (name && name.trim().length > 0) {
    return name.trim();
  }
  if (commit && commit.trim().length > 0) {
    return `(detached @${commit.trim().slice(0, 7)})`;
  }
  return '(no git)';
}

/**
 * Extracts the first non-empty line of a commit message.
 */
export function extractCommitSubject(message: string): string {
  const firstLine = (message || '').split(/\r?\n/)[0] || '';
  return firstLine.trim() || '(no commit message)';
}

/**
 * Formats GitHub PR merge commit subjects cleanly (e.g. "Merge pull request #85 from ...").
 */
export function formatCommitSubjectWithPR(subject: string): string {
  const match = subject.match(/^Merge pull request #(\d+)\s+from\s+\S+(.*)$/i);
  if (match) {
    const prNum = match[1];
    const rest = match[2]?.trim();
    return rest ? `PR #${prNum}: ${rest}` : `PR #${prNum} merged`;
  }
  return subject;
}

/**
 * Pure state-diffing function comparing a previous repository HEAD snapshot with a new one.
 * Detects branch switches, fast-forward single commits, and terminal git push (ahead > 0 -> 0).
 */
export function diffRepoState(
  prev: RepoSnapshot | undefined,
  next: RepoSnapshot,
  commitDetails?: CommitDetails,
  now = Date.now()
): GitDiffResult {
  const nextBranch = formatBranchName(next.branch, next.commit);

  if (!prev) {
    return {
      currentBranch: nextBranch,
      branchSwitch: null,
      commitEvent: null,
      pushEvent: null,
    };
  }

  const prevBranch = formatBranchName(prev.branch, prev.commit);
  if (prevBranch !== nextBranch) {
    return {
      currentBranch: nextBranch,
      branchSwitch: { from: prevBranch, to: nextBranch },
      commitEvent: null,
      pushEvent: null,
    };
  }

  let commitEvent: CommitEventDiff | null = null;
  if (
    next.commit &&
    prev.commit &&
    next.commit !== prev.commit &&
    commitDetails &&
    commitDetails.parents.includes(prev.commit)
  ) {
    commitEvent = {
      hash: next.commit.slice(0, 7),
      subject: extractCommitSubject(commitDetails.message),
      time: commitDetails.authorDate ? commitDetails.authorDate.getTime() : now,
      branch: nextBranch,
    };
  }

  let pushEvent: PushEventDiff | null = null;
  if (prev.ahead !== undefined && prev.ahead > 0 && (next.ahead ?? 0) === 0) {
    pushEvent = {
      branch: nextBranch,
      time: now,
    };
  }

  return {
    currentBranch: nextBranch,
    branchSwitch: null,
    commitEvent,
    pushEvent,
  };
}
