import { join } from "node:path";
import { watch } from "node:fs";
import { currentBranch } from "./git.js";

type ChangeCallback = () => void;

export function watchRepo(repoRoot: string, onChange: ChangeCallback): () => void {
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;

  function notify() {
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      onChange();
    }, 150);
  }

  // Watch .git/HEAD for branch switches, commits moving HEAD
  const headWatcher = watch(join(repoRoot, ".git", "HEAD"), notify);

  // Watch .git/refs/heads/ for the current branch's ref file updates (commits, amends)
  let branchWatcher: ReturnType<typeof watch> | null = null;

  function refreshBranchWatcher() {
    branchWatcher?.close();
    try {
      const branch = currentBranch(repoRoot);
      if (branch === "HEAD") return; // detached HEAD — HEAD watch is enough
      const refPath = join(repoRoot, ".git", "refs", "heads", branch);
      branchWatcher = watch(refPath, notify);
    } catch {
      // Branch ref file may not exist yet on a fresh branch; that's fine
    }
  }

  refreshBranchWatcher();

  // When HEAD changes (branch switch), re-attach the branch watcher
  headWatcher.on("change", refreshBranchWatcher);

  return () => {
    if (debounceTimer) clearTimeout(debounceTimer);
    headWatcher.close();
    branchWatcher?.close();
  };
}
