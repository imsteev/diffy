#!/usr/bin/env bun
import { findRepoRoot } from "../src/git.js";
import { startServer } from "../src/server.js";

// Parse CLI args: [--base <ref>] [--port <n>]
const args = Bun.argv.slice(2);

let baseOverride: string | undefined;
let port = 7777;

for (let i = 0; i < args.length; i++) {
  if (args[i] === "--base" && args[i + 1]) {
    baseOverride = args[++i];
  } else if (args[i] === "--port" && args[i + 1]) {
    port = parseInt(args[++i], 10);
  }
}

// Allow override via env var too
if (!baseOverride && process.env.LOCALGH_BASE) {
  baseOverride = process.env.LOCALGH_BASE;
}

const repoRoot = findRepoRoot(process.cwd());
const actualPort = await startServer({ repoRoot, port, baseOverride });
const url = `http://localhost:${actualPort}`;

console.log(`localgh running at ${url}`);
console.log(`  repo:   ${repoRoot}`);

// Open the browser on macOS
Bun.spawn(["open", url]);
