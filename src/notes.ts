import { join } from "node:path";
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";

export interface Note {
  branch: string;
  file: string;
  line: number;
  side: "old" | "new";
  body: string;
  createdAt: string;
}

function notesDir(repoRoot: string): string {
  return join(repoRoot, ".localgh");
}

function notesPath(repoRoot: string): string {
  return join(notesDir(repoRoot), "notes.json");
}

function ensureGitignored(repoRoot: string): void {
  const excludePath = join(repoRoot, ".git", "info", "exclude");
  try {
    const content = readFileSync(excludePath, "utf8");
    if (!content.includes(".localgh/")) {
      appendFileSync(excludePath, "\n.localgh/\n");
    }
  } catch {
    // .git/info/exclude may not exist in some edge cases; not fatal
  }
}

export function readNotes(repoRoot: string): Note[] {
  const path = notesPath(repoRoot);
  if (!existsSync(path)) return [];
  try {
    return JSON.parse(readFileSync(path, "utf8")) as Note[];
  } catch {
    return [];
  }
}

export function writeNotes(repoRoot: string, notes: Note[]): void {
  const dir = notesDir(repoRoot);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
    ensureGitignored(repoRoot);
  }
  writeFileSync(notesPath(repoRoot), JSON.stringify(notes, null, 2));
}

export function addNote(repoRoot: string, note: Omit<Note, "createdAt">): Note {
  const existing = readNotes(repoRoot);
  const newNote: Note = { ...note, createdAt: new Date().toISOString() };
  writeNotes(repoRoot, [...existing, newNote]);
  return newNote;
}

export function deleteNote(repoRoot: string, index: number): void {
  const notes = readNotes(repoRoot);
  notes.splice(index, 1);
  writeNotes(repoRoot, notes);
}
