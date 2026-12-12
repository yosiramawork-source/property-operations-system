/**
 * Reads `git worktree list --porcelain` for `npm run push` (scripts/push.ts).
 *
 * Claude sessions work in their own folders (linked worktrees under
 * .claude/worktrees/), while the owner's main folder usually has `main`
 * checked out. Git refuses to move a branch that is checked out in another
 * folder, so the push script must know where `main` is checked out, and where
 * the main folder (with the owner's .env) is.
 */

export type Worktree = { path: string; branch: string | null; bare: boolean };

/**
 * Parses porcelain output: one block per worktree, separated by blank lines.
 * The first block is always the main worktree. `branch` is the short name
 * (`main`, `claude/x`), or null for a detached HEAD or a bare repository.
 */
export function parseWorktreeList(porcelain: string): Worktree[] {
  const worktrees: Worktree[] = [];
  let current: Worktree | null = null;
  for (const raw of porcelain.split(/\r?\n/)) {
    if (raw.startsWith('worktree ')) {
      current = { path: raw.slice('worktree '.length), branch: null, bare: false };
      worktrees.push(current);
    } else if (current && raw.startsWith('branch ')) {
      current.branch = raw.slice('branch '.length).replace(/^refs\/heads\//, '');
    } else if (current && raw === 'bare') {
      current.bare = true;
    }
  }
  return worktrees;
}

/** The worktree that has `branch` checked out, if any. */
export function worktreeWithBranch(worktrees: Worktree[], branch: string): Worktree | undefined {
  return worktrees.find((worktree) => worktree.branch === branch);
}

/**
 * Compares two paths as git and Node print them on this machine: git uses
 * forward slashes, Node on Windows uses backslashes, and Windows paths ignore
 * case.
 */
export function samePath(a: string, b: string, windows = process.platform === 'win32'): boolean {
  const normalise = (p: string): string => {
    const slashes = p.replace(/\\/g, '/').replace(/\/+$/, '');
    return windows ? slashes.toLowerCase() : slashes;
  };
  return normalise(a) === normalise(b);
}
