// Git: branches of a project, worktrees for branches other than the working
// copy.
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { WORKING_COPY, type ProjectCheckout, type ProjectConfig } from '@pwt/shared';
import type { Logger } from '../logs.ts';

const execFileAsync = promisify(execFile);

async function git(cwd: string, args: string[], timeoutMs = 60_000): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd, windowsHide: true, timeout: timeoutMs });
  return stdout.trim();
}

async function isGitRepo(dir: string): Promise<boolean> {
  try {
    return (await git(dir, ['rev-parse', '--is-inside-work-tree'])) === 'true';
  } catch {
    return false;
  }
}

/**
 * A working copy as it is right now: commit, branch, and whether it has
 * uncommitted changes. Runs record this, so two runs can be told apart.
 */
export async function workingState(dir: string): Promise<{ commit?: string; ref?: string; dirty?: boolean }> {
  try {
    const [commit, ref, status] = await Promise.all([
      git(dir, ['rev-parse', '--short=10', 'HEAD'], 5_000),
      git(dir, ['rev-parse', '--abbrev-ref', 'HEAD'], 5_000),
      git(dir, ['status', '--porcelain', '--untracked-files=no'], 10_000),
    ]);
    return { commit, ...(ref && ref !== 'HEAD' ? { ref } : {}), dirty: status.length > 0 };
  } catch {
    return {}; // not a git repository (or git is missing)
  }
}

/**
 * Makes the requested branch available on disk.
 *
 * "@working" uses the repo folder directly (uncommitted changes included).
 * Any other branch gets its own detached git worktree under `.pwt/checkouts`,
 * so the user's own checkout is never touched and switching back is cheap.
 */
export async function prepareCheckout(
  project: ProjectConfig,
  branch: string,
  checkoutsDir: string,
  log: Logger,
): Promise<ProjectCheckout> {
  const repo = project.repo.path;
  const gitRepo = await isGitRepo(repo);

  if (branch === WORKING_COPY) {
    const commit = gitRepo ? await git(repo, ['rev-parse', '--short=10', 'HEAD']).catch(() => undefined) : undefined;
    return { projectId: project.id, branch, path: repo, commit };
  }
  if (!gitRepo) throw new Error(`${project.id}: ${repo} is not a git repository, only "${WORKING_COPY}" is possible`);

  if (await git(repo, ['remote'])) {
    log.info(`${project.id}: fetching…`);
    await git(repo, ['fetch', '--prune', '--quiet'], 30_000).catch((err) =>
      log.warn(`${project.id}: fetch failed, using local refs (${(err as Error).message.split('\n')[0]})`),
    );
  }

  const commit = await git(repo, ['rev-parse', '--verify', `${branch}^{commit}`]).catch(() => {
    throw new Error(`${project.id}: branch "${branch}" not found`);
  });

  const dir = path.join(checkoutsDir, project.id, branch.replace(/[^\w.-]+/g, '_'));
  if (!existsSync(dir)) {
    mkdirSync(path.dirname(dir), { recursive: true });
    await git(repo, ['worktree', 'prune']);
    log.info(`${project.id}: creating worktree for ${branch}`);
    await git(repo, ['worktree', 'add', '--detach', dir, commit], 300_000);
  } else {
    await git(dir, ['checkout', '--detach', commit]).catch((err) => {
      throw new Error(`${project.id}: could not update worktree ${dir}: ${(err as Error).message}`);
    });
  }
  log.info(`${project.id}: ${branch} @ ${commit.slice(0, 10)}`);
  return { projectId: project.id, branch, path: dir, commit: commit.slice(0, 10) };
}
