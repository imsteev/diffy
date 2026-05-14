import { join } from "node:path";
import { spawnSync } from "node:child_process";

export interface FileStat {
  path: string;
  status: "A" | "M" | "D" | "R" | "U";
  additions: number;
  deletions: number;
}

export interface RepoMeta {
  repoRoot: string;
  branch: string;
  trunk: string;
  ahead: number;
  behind: number;
}

function run(args: string[], cwd: string): string {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (result.error) throw result.error;
  return (result.stdout ?? "").trim();
}

export function findRepoRoot(cwd: string): string {
  const root = run(["rev-parse", "--show-toplevel"], cwd);
  if (!root) throw new Error("Not inside a git repository");
  return root;
}

export function currentBranch(repoRoot: string): string {
  return run(["rev-parse", "--abbrev-ref", "HEAD"], repoRoot);
}

function detectTrunk(repoRoot: string): string {
  // Try well-known local branches in preference order
  const candidates = ["develop", "main", "master"];
  const localBranches = run(["branch", "--format=%(refname:short)"], repoRoot).split("\n");
  for (const c of candidates) {
    if (localBranches.includes(c)) return c;
  }

  // Fall back to the remote HEAD symref
  try {
    const symref = run(["symbolic-ref", "refs/remotes/origin/HEAD"], repoRoot);
    // "refs/remotes/origin/main" → "main"
    const parts = symref.split("/");
    return parts[parts.length - 1];
  } catch {
    throw new Error(
      "Could not detect trunk branch. Pass --base <ref> to specify it explicitly.",
    );
  }
}

// Find the immediate parent branch by walking lineage.
//
// Priority:
//   1. Graphite (and git-stack tools) set branch.<name>.remote=. and
//      branch.<name>.merge=refs/heads/<parent> — check that first.
//   2. Heuristic: the local branch with the fewest commits that current is
//      ahead of is the most recent fork point (i.e. the stack parent).
//   3. Fall back to trunk (develop / main / master / origin/HEAD).
export function detectTarget(repoRoot: string, override?: string): string {
  if (override) return override;

  const branch = currentBranch(repoRoot);

  // 1. Graphite / local-tracking config
  try {
    const remote = run(["config", `branch.${branch}.remote`], repoRoot);
    const merge = run(["config", `branch.${branch}.merge`], repoRoot);
    if (remote === "." && merge.startsWith("refs/heads/")) {
      return merge.slice("refs/heads/".length);
    }
  } catch {
    // config keys absent — not a tracked stack branch
  }

  // 2. Nearest ancestor heuristic
  const allBranches = run(["branch", "--format=%(refname:short)"], repoRoot)
    .split("\n")
    .filter((b) => b && b !== branch);

  let bestBranch: string | null = null;
  let minAhead = Infinity;

  for (const candidate of allBranches) {
    try {
      // Commits in current HEAD not reachable from candidate
      const ahead = parseInt(
        run(["rev-list", "--count", `${candidate}..HEAD`], repoRoot),
        10,
      );
      if (ahead > 0 && ahead < minAhead) {
        minAhead = ahead;
        bestBranch = candidate;
      }
    } catch {
      // Unrelated branch (no common history) — skip
    }
  }

  if (bestBranch) return bestBranch;

  // 3. Trunk fallback
  return detectTrunk(repoRoot);
}

export function listFiles(repoRoot: string, trunk: string): FileStat[] {
  // --numstat gives additions/deletions counts; --name-status gives status letter
  const numstat = run(["diff", "--numstat", `${trunk}...HEAD`], repoRoot);
  const nameStatus = run(["diff", "--name-status", `${trunk}...HEAD`], repoRoot);

  // Build a map from path → status letter
  const statusMap = new Map<string, string>();
  for (const line of nameStatus.split("\n")) {
    if (!line) continue;
    const [status, ...rest] = line.split("\t");
    // Renames look like "R100\told\tnew" — take the new name
    const path = rest[rest.length - 1];
    statusMap.set(path, status[0]); // first char handles "R100" → "R"
  }

  const files: FileStat[] = [];
  for (const line of numstat.split("\n")) {
    if (!line) continue;
    const parts = line.split("\t");
    if (parts.length < 3) continue;

    const [addStr, delStr, path] = parts;
    const statusRaw = statusMap.get(path) ?? "M";

    // Binary files show "-" for counts
    files.push({
      path,
      status: (["A", "D", "R", "M"].includes(statusRaw) ? statusRaw : "U") as FileStat["status"],
      additions: addStr === "-" ? 0 : parseInt(addStr, 10),
      deletions: delStr === "-" ? 0 : parseInt(delStr, 10),
    });
  }

  return files;
}

export function fileDiff(repoRoot: string, trunk: string, filePath: string): string {
  return run(["diff", `${trunk}...HEAD`, "--", filePath], repoRoot);
}

export function fullDiff(repoRoot: string, trunk: string): string {
  return run(["diff", `${trunk}...HEAD`], repoRoot);
}

export function getAheadBehind(
  repoRoot: string,
  branch: string,
  trunk: string,
): { ahead: number; behind: number } {
  try {
    const out = run(["rev-list", "--left-right", "--count", `${trunk}...${branch}`], repoRoot);
    const [behindStr, aheadStr] = out.split("\t");
    return { ahead: parseInt(aheadStr, 10) || 0, behind: parseInt(behindStr, 10) || 0 };
  } catch {
    return { ahead: 0, behind: 0 };
  }
}

export function getMeta(repoRoot: string, trunk: string): RepoMeta {
  const branch = currentBranch(repoRoot);
  const { ahead, behind } = getAheadBehind(repoRoot, branch, trunk);
  return { repoRoot, branch, trunk, ahead, behind };
}
