import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export interface CandidateSandboxHandle {
  readonly targetId: string;
  readonly epoch: number;
  readonly sandboxRoot: string;
  readonly candidateFilePath: string;
  readonly branchName: string;
}

function tryGit(cwd: string, args: readonly string[]): string | undefined {
  try {
    return execFileSync("git", [...args], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"]
    }).trim();
  } catch {
    return undefined;
  }
}

/**
 * Manages isolated candidate sandboxes and certified git branches so `main` is never
 * mutated in-place during overnight Wind-Tunnel experiments.
 */
export class GitSandboxManager {
  readonly repoRoot: string;
  readonly targetRepoDir: string;
  readonly worktreesRoot: string;

  constructor(repoRoot: string, targetRepoDir: string) {
    this.repoRoot = resolve(repoRoot);
    this.targetRepoDir = resolve(targetRepoDir);
    this.worktreesRoot = join(this.repoRoot, ".slipstream-worktrees");
    mkdirSync(this.worktreesRoot, { recursive: true });
  }

  currentHeadSha(): string {
    return tryGit(this.repoRoot, ["rev-parse", "--short", "HEAD"]) ?? "local-head";
  }

  prepareCandidateSandbox(epoch: number, targetId: string, relativeFilePath: string): CandidateSandboxHandle {
    const sandboxRoot = join(this.worktreesRoot, `epoch-${epoch}-${targetId}`);
    if (!existsSync(sandboxRoot)) {
      mkdirSync(sandboxRoot, { recursive: true });
      cpSync(this.targetRepoDir, sandboxRoot, { recursive: true });
    }
    const candidateFilePath = join(sandboxRoot, relativeFilePath);
    const branchName = `nightshift/epoch-${epoch}/${targetId}`;
    return {
      targetId,
      epoch,
      sandboxRoot,
      candidateFilePath,
      branchName
    };
  }

  resetCandidateFileToBaseline(handle: CandidateSandboxHandle, relativeFilePath: string): void {
    const baselinePath = join(this.targetRepoDir, relativeFilePath);
    const content = readFileSync(baselinePath, "utf8");
    mkdirSync(dirname(handle.candidateFilePath), { recursive: true });
    writeFileSync(handle.candidateFilePath, content, "utf8");
  }

  discardCandidateSandbox(handle: CandidateSandboxHandle): void {
    if (existsSync(handle.sandboxRoot)) {
      rmSync(handle.sandboxRoot, { recursive: true, force: true });
    }
  }

  /**
   * Records a certified optimization onto a dedicated git branch (`nightshift/epoch-<n>/<target>`)
   * using a temporary git worktree when git commits exist, leaving the live `main` working tree untouched.
   */
  publishCertifiedBranch(
    handle: CandidateSandboxHandle,
    relativeFilePath: string,
    commitMessage: string
  ): { branchName: string; commitSha: string; diffSavedPath: string } {
    const certifiedContent = readFileSync(handle.candidateFilePath, "utf8");
    const certifiedDir = join(this.repoRoot, "runs", "certified-patches", `epoch-${handle.epoch}`);
    mkdirSync(certifiedDir, { recursive: true });
    const diffSavedPath = join(certifiedDir, `${handle.targetId}.ts`);
    writeFileSync(diffSavedPath, certifiedContent, "utf8");

    const hasGitHead = tryGit(this.repoRoot, ["rev-parse", "--verify", "HEAD"]);
    if (!hasGitHead) {
      return {
        branchName: handle.branchName,
        commitSha: "staged-patch",
        diffSavedPath
      };
    }

    const gitWorktreeDir = join(this.worktreesRoot, `git-branch-${handle.epoch}-${handle.targetId}`);
    if (existsSync(gitWorktreeDir)) {
      tryGit(this.repoRoot, ["worktree", "remove", "--force", gitWorktreeDir]);
      rmSync(gitWorktreeDir, { recursive: true, force: true });
    }

    const added = tryGit(this.repoRoot, [
      "worktree",
      "add",
      "-B",
      handle.branchName,
      gitWorktreeDir,
      "HEAD"
    ]);

    if (added === undefined) {
      return {
        branchName: handle.branchName,
        commitSha: this.currentHeadSha(),
        diffSavedPath
      };
    }

    try {
      const relTargetDir = this.targetRepoDir.startsWith(this.repoRoot)
        ? this.targetRepoDir.slice(this.repoRoot.length + 1)
        : "";
      const destFile = join(gitWorktreeDir, relTargetDir, relativeFilePath);
      mkdirSync(dirname(destFile), { recursive: true });
      writeFileSync(destFile, certifiedContent, "utf8");

      tryGit(gitWorktreeDir, ["config", "user.name", "Slipstream Night Crew"]);
      tryGit(gitWorktreeDir, ["config", "user.email", "nightshift@slipstream.local"]);
      tryGit(gitWorktreeDir, ["add", "."]);
      tryGit(gitWorktreeDir, ["commit", "-m", commitMessage]);
      const sha = tryGit(gitWorktreeDir, ["rev-parse", "--short", "HEAD"]) ?? this.currentHeadSha();
      return {
        branchName: handle.branchName,
        commitSha: sha,
        diffSavedPath
      };
    } finally {
      tryGit(this.repoRoot, ["worktree", "remove", "--force", gitWorktreeDir]);
    }
  }
}
