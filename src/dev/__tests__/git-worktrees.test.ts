import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseWorktreeList, samePath, separateLines, worktreeWithBranch } from '../git-worktrees.ts';

// Shaped like `git worktree list --porcelain` on the owner's Windows laptop:
// paths with spaces, CRLF, a detached and a locked worktree.
const LIST = [
  'worktree C:/main builder/project/ops',
  'HEAD 106a764aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  'branch refs/heads/main',
  '',
  'worktree C:/main builder/project/ops/.claude/worktrees/busy-x',
  'HEAD 9063182aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  'branch refs/heads/claude/busy-x',
  '',
  'worktree C:/main builder/project/ops/.claude/worktrees/review-y',
  'HEAD 3ec80bbaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  'detached',
  '',
  'worktree C:/main builder/project/ops/.claude/worktrees/old-z',
  'HEAD e519faeaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  'branch refs/heads/claude/old-z',
  'locked',
  '',
].join('\r\n');

test('git-worktrees: parses every worktree, main folder first', () => {
  const worktrees = parseWorktreeList(LIST);
  assert.deepEqual(
    worktrees.map((w) => [w.path, w.branch]),
    [
      ['C:/main builder/project/ops', 'main'],
      ['C:/main builder/project/ops/.claude/worktrees/busy-x', 'claude/busy-x'],
      ['C:/main builder/project/ops/.claude/worktrees/review-y', null],
      ['C:/main builder/project/ops/.claude/worktrees/old-z', 'claude/old-z'],
    ],
  );
  assert.ok(worktrees.every((w) => !w.bare));
});

test('git-worktrees: finds the folder that has main checked out', () => {
  const worktrees = parseWorktreeList(LIST);
  assert.equal(worktreeWithBranch(worktrees, 'main')?.path, 'C:/main builder/project/ops');
  assert.equal(worktreeWithBranch(worktrees, 'claude/old-z')?.path, 'C:/main builder/project/ops/.claude/worktrees/old-z');
  // The owner's main folder on a work branch: main is checked out nowhere.
  const mainOnWork = parseWorktreeList(LIST.replace('branch refs/heads/main', 'branch refs/heads/feat/x'));
  assert.equal(worktreeWithBranch(mainOnWork, 'main'), undefined);
});

test('git-worktrees: a bare repository has no branch and is marked bare', () => {
  const worktrees = parseWorktreeList('worktree /srv/repo.git\nbare\n\nworktree /home/a/work\nHEAD 1234\nbranch refs/heads/main\n');
  assert.deepEqual(worktrees[0], { path: '/srv/repo.git', branch: null, bare: true });
  assert.equal(worktreeWithBranch(worktrees, 'main')?.path, '/home/a/work');
});

test('git-worktrees: empty output (not a repository) gives no worktrees', () => {
  assert.deepEqual(parseWorktreeList(''), []);
});

test('git-worktrees: compares git paths with Node paths', () => {
  // git prints forward slashes; path.resolve on Windows prints backslashes.
  assert.ok(samePath('C:/main builder/project/ops', 'C:\\main builder\\project\\ops', true));
  assert.ok(samePath('C:/Main Builder/project/ops/', 'c:\\main builder\\project\\ops', true));
  assert.ok(!samePath('C:/main builder/project/ops', 'C:/main builder/project/ops/.claude/worktrees/busy-x', true));
  // Elsewhere case matters.
  assert.ok(!samePath('/home/a/Work', '/home/a/work', false));
  assert.ok(samePath('/home/a/work/', '/home/a/work', false));
});

// A tiny history: a -> b -> c (one line), and a -> d (a separate line).
const PARENT: Record<string, string> = { b: 'a', c: 'b', d: 'a' };
function isAncestor(x: string, y: string): boolean {
  for (let at: string | undefined = y; at; at = PARENT[at]) if (at === x) return true;
  return false;
}

test('git-worktrees: work that builds on other work is one line', () => {
  // claude/spec holds b; claude/impl continued from it and holds c: send c only.
  const lines = separateLines([{ name: 'claude/spec', sha: 'b' }, { name: 'claude/impl', sha: 'c' }], isAncestor);
  assert.deepEqual(lines.map((l) => l.name), ['claude/impl']);
});

test('git-worktrees: work that went separate ways is two lines', () => {
  const lines = separateLines([{ name: 'claude/impl', sha: 'c' }, { name: 'claude/other', sha: 'd' }], isAncestor);
  assert.deepEqual(lines.map((l) => l.name), ['claude/impl', 'claude/other']);
});

test('git-worktrees: two branches on the same commit count once, first listed wins', () => {
  const lines = separateLines([{ name: 'claude/open', sha: 'c' }, { name: 'claude/closed', sha: 'c' }, { name: 'claude/spec', sha: 'b' }], isAncestor);
  assert.deepEqual(lines.map((l) => l.name), ['claude/open']);
  assert.deepEqual(separateLines([], isAncestor), []);
});
