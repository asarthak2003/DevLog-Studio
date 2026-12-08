import * as assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  diffRepoState,
  extractCommitSubject,
  formatBranchName,
  formatCommitSubjectWithPR,
} from '../../src/core/gitStateDiff';

describe('gitStateDiff', () => {
  it('formats named branches, detached HEAD, and missing git', () => {
    assert.equal(formatBranchName('feature/auth', 'abcdef1234567'), 'feature/auth');
    assert.equal(formatBranchName(undefined, 'abcdef1234567'), '(detached @abcdef1)');
    assert.equal(formatBranchName(undefined, undefined), '(no git)');
  });

  it('extracts first line of commit message safely', () => {
    assert.equal(extractCommitSubject('feat: add token refresh\n\nDetailed body'), 'feat: add token refresh');
    assert.equal(extractCommitSubject('   '), '(no commit message)');
  });

  it('detects branch switches between snapshots', () => {
    const res = diffRepoState(
      { branch: 'main', commit: '1111111' },
      { branch: 'feature/git', commit: '1111111' }
    );
    assert.deepEqual(res.branchSwitch, { from: 'main', to: 'feature/git' });
    assert.equal(res.commitEvent, null);
    assert.equal(res.currentBranch, 'feature/git');
  });

  it('detects fast-forward commits when parent matches previous HEAD', () => {
    const res = diffRepoState(
      { branch: 'main', commit: 'aaaa1111' },
      { branch: 'main', commit: 'bbbb2222' },
      {
        hash: 'bbbb2222',
        message: 'fix: handle edge case\n\nmore info',
        parents: ['aaaa1111'],
        authorDate: new Date(1700000000000),
      }
    );
    assert.equal(res.branchSwitch, null);
    assert.deepEqual(res.commitEvent, {
      hash: 'bbbb222',
      subject: 'fix: handle edge case',
      time: 1700000000000,
      branch: 'main',
    });
  });

  it('ignores non-fast-forward HEAD moves (rebase/reset/pull)', () => {
    const res = diffRepoState(
      { branch: 'main', commit: 'aaaa1111' },
      { branch: 'main', commit: 'cccc3333' },
      {
        hash: 'cccc3333',
        message: 'rebased commit',
        parents: ['99990000'],
      }
    );
    assert.equal(res.branchSwitch, null);
    assert.equal(res.commitEvent, null);
    assert.equal(res.pushEvent, null);
  });

  it('detects terminal git push when ahead drops from >0 to 0 on same branch', () => {
    const res = diffRepoState(
      { branch: 'uat', commit: 'aaaa1111', ahead: 2 },
      { branch: 'uat', commit: 'aaaa1111', ahead: 0 },
      undefined,
      1700000005000
    );
    assert.deepEqual(res.pushEvent, { branch: 'uat', time: 1700000005000 });
  });

  it('formats GitHub PR merge commit subjects cleanly', () => {
    assert.equal(
      formatCommitSubjectWithPR('Merge pull request #85 from i2e-dkglabs/issues'),
      'PR #85 merged'
    );
    assert.equal(
      formatCommitSubjectWithPR('feat: normal commit'),
      'feat: normal commit'
    );
  });
});
