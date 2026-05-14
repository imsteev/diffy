import { createRoot } from "react-dom/client";
import { useState, useEffect, useRef, useCallback } from "react";
import { PatchDiff } from "@pierre/diffs/react";
import type { FileStat, RepoMeta } from "../git.js";
import type { Note } from "../notes.js";

// ── Types ─────────────────────────────────────────────────────────────────────

interface PendingNote {
  file: string;
  line: number;
  side: "old" | "new";
}

// ── API helpers ───────────────────────────────────────────────────────────────

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return res.json() as Promise<T>;
}

// ── FileTree component ────────────────────────────────────────────────────────

function FileTree({
  files,
  selected,
  onSelect,
}: {
  files: FileStat[];
  selected: string | null;
  onSelect: (path: string) => void;
}) {
  // Group by directory
  const groups = new Map<string, FileStat[]>();
  for (const f of files) {
    const slash = f.path.lastIndexOf("/");
    const dir = slash === -1 ? "" : f.path.slice(0, slash);
    if (!groups.has(dir)) groups.set(dir, []);
    groups.get(dir)!.push(f);
  }

  const sortedDirs = [...groups.keys()].sort();

  return (
    <nav className="sidebar">
      <div className="sidebar-header">Changed files ({files.length})</div>
      {sortedDirs.map((dir) => (
        <div key={dir} className="dir-group">
          {dir && <div className="dir-label">{dir}/</div>}
          {groups.get(dir)!.map((f) => {
            const name = f.path.slice(f.path.lastIndexOf("/") + 1);
            return (
              <div
                key={f.path}
                className={`file-item ${selected === f.path ? "active" : ""}`}
                onClick={() => onSelect(f.path)}
              >
                <span className={`file-status ${f.status}`}>{f.status}</span>
                <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {name}
                </span>
                <span className="file-counts">
                  {f.additions > 0 && <span className="add">+{f.additions}</span>}
                  {f.additions > 0 && f.deletions > 0 && " "}
                  {f.deletions > 0 && <span className="del">-{f.deletions}</span>}
                </span>
              </div>
            );
          })}
        </div>
      ))}
    </nav>
  );
}

// ── NotesPanel component ──────────────────────────────────────────────────────

function NotesPanel({
  notes,
  pending,
  currentFile,
  currentBranch,
  onAdd,
  onDelete,
  onClearPending,
}: {
  notes: Note[];
  pending: PendingNote | null;
  currentFile: string | null;
  currentBranch: string;
  onAdd: (note: Omit<Note, "createdAt">) => void;
  onDelete: (index: number) => void;
  onClearPending: () => void;
}) {
  const [draft, setDraft] = useState("");

  // Reset draft when pending changes
  useEffect(() => {
    setDraft("");
  }, [pending]);

  const fileNotes = notes.filter((n) => !currentFile || n.file === currentFile);

  function submitNote() {
    if (!draft.trim() || !pending) return;
    onAdd({
      branch: currentBranch,
      file: pending.file,
      line: pending.line,
      side: pending.side,
      body: draft.trim(),
    });
    setDraft("");
    onClearPending();
  }

  return (
    <aside className="notes-panel">
      <div className="notes-panel-header">Notes {currentFile ? `· ${currentFile.split("/").pop()}` : "(all)"}</div>

      {fileNotes.length === 0 && !pending && (
        <div style={{ padding: "12px", fontSize: "12px", color: "#8b949e" }}>
          No notes yet. Select lines in the diff to add notes.
        </div>
      )}

      {fileNotes.map((note, i) => (
        <div key={i} className="note-item">
          <div className="note-meta">
            <button className="note-delete" onClick={() => onDelete(i)}>✕</button>
            L{note.line} · {note.side} · {new Date(note.createdAt).toLocaleString()}
          </div>
          <div className="note-body">{note.body}</div>
        </div>
      ))}

      {pending && (
        <div className="add-note-form">
          <div className="note-line-info">
            Note on L{pending.line} ({pending.side}) in {pending.file.split("/").pop()}
          </div>
          <textarea
            autoFocus
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) submitNote();
              if (e.key === "Escape") onClearPending();
            }}
            placeholder="Add a note… (⌘↵ to save, Esc to cancel)"
          />
          <div className="btn-row">
            <button className="btn" onClick={onClearPending}>Cancel</button>
            <button className="btn primary" onClick={submitNote}>Save note</button>
          </div>
        </div>
      )}
    </aside>
  );
}

// ── App ───────────────────────────────────────────────────────────────────────

function App() {
  const [meta, setMeta] = useState<RepoMeta | null>(null);
  const [files, setFiles] = useState<FileStat[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [patch, setPatch] = useState<string | null>(null);
  const [notes, setNotes] = useState<Note[]>([]);
  const [pending, setPending] = useState<PendingNote | null>(null);
  const [showNotes, setShowNotes] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  // ── Data loading ────────────────────────────────────────────────────────────

  const loadFiles = useCallback(async () => {
    const [m, f, n] = await Promise.all([
      fetchJson<RepoMeta>("/api/meta"),
      fetchJson<FileStat[]>("/api/files"),
      fetchJson<Note[]>("/api/notes"),
    ]);
    setMeta(m);
    setFiles(f);
    setNotes(n);
    setSelected((prev) => prev ?? f[0]?.path ?? null);
  }, []);

  const loadDiff = useCallback(async (path: string) => {
    const { patch } = await fetchJson<{ patch: string }>(`/api/diff?path=${encodeURIComponent(path)}`);
    setPatch(patch);
  }, []);

  useEffect(() => {
    loadFiles();
  }, [loadFiles]);

  useEffect(() => {
    if (selected) loadDiff(selected);
    else setPatch(null);
  }, [selected, loadDiff]);

  // ── SSE: auto-refresh on git change ────────────────────────────────────────

  useEffect(() => {
    const es = new EventSource("/api/events");

    es.addEventListener("message", (e) => {
      try {
        const event = JSON.parse(e.data);
        if (event.kind === "git-changed") {
          setRefreshing(true);
          loadFiles().then(() => {
            if (selected) loadDiff(selected);
            setTimeout(() => setRefreshing(false), 800);
          });
        }
      } catch {}
    });

    return () => es.close();
  }, [loadFiles, loadDiff, selected]);

  // ── Notes ───────────────────────────────────────────────────────────────────

  async function addNote(note: Omit<Note, "createdAt">) {
    await fetch("/api/notes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(note),
    });
    const updated = await fetchJson<Note[]>("/api/notes");
    setNotes(updated);
  }

  async function deleteNote(index: number) {
    await fetch(`/api/notes/${index}`, { method: "DELETE" });
    const updated = await fetchJson<Note[]>("/api/notes");
    setNotes(updated);
  }

  // ── Render ──────────────────────────────────────────────────────────────────

  const repoName = meta?.repoRoot.split("/").pop() ?? "…";
  const branchName = meta?.branch ?? "…";
  const trunkName = meta?.trunk ?? "";

  return (
    <>
      <header className="header">
        <span className="repo-name">{repoName}</span>
        <span className="branch-info">
          {branchName}
          {trunkName && ` → ${trunkName}`}
        </span>
        {meta && (meta.ahead > 0 || meta.behind > 0) && (
          <span className="ahead-behind">
            {meta.ahead > 0 && `↑${meta.ahead}`}
            {meta.ahead > 0 && meta.behind > 0 && " "}
            {meta.behind > 0 && `↓${meta.behind}`}
          </span>
        )}
        <button
          className={`btn${showNotes ? " primary" : ""}`}
          style={{ marginLeft: "auto", fontSize: "11px", padding: "3px 10px" }}
          onClick={() => setShowNotes((v) => !v)}
        >
          Notes{notes.length > 0 ? ` (${notes.length})` : ""}
        </button>
      </header>

      <div className="body">
        <FileTree files={files} selected={selected} onSelect={setSelected} />

        <main className="main">
          {!selected && (
            <div className="empty-state">
              {files.length === 0
                ? `No changes vs ${trunkName}`
                : "Select a file to view its diff"}
            </div>
          )}

          {selected && patch !== null && (
            patch === "" ? (
              <div className="empty-state">Binary or empty file — no diff available</div>
            ) : (
              <PatchDiff
                patch={patch}
                options={{
                  theme: "github-dark",
                  diffStyle: "split",
                  diffIndicators: "classic",
                  enableGutterUtility: true,
                }}
                renderGutterUtility={(getLine) => (
                  <button
                    onClick={() => {
                      const line = getLine();
                      if (!line || !selected) return;
                      setPending({
                        file: selected,
                        line: line.lineNumber,
                        // AnnotationSide: 'deletions' | 'additions'
                        side: line.side === "deletions" ? "old" : "new",
                      });
                      setShowNotes(true);
                    }}
                    style={{
                      background: "#1f6feb",
                      color: "#fff",
                      border: "none",
                      borderRadius: "3px",
                      width: "16px",
                      height: "16px",
                      fontSize: "10px",
                      cursor: "pointer",
                      lineHeight: "1",
                      padding: "0",
                    }}
                  >
                    +
                  </button>
                )}
              />
            )
          )}
        </main>

        {showNotes && (
          <NotesPanel
            notes={notes}
            pending={pending}
            currentFile={selected}
            currentBranch={meta?.branch ?? ""}
            onAdd={addNote}
            onDelete={deleteNote}
            onClearPending={() => {
              setPending(null);
              // Close panel if there are no notes to show after cancelling
              if (notes.length === 0) setShowNotes(false);
            }}
          />
        )}
      </div>

      <div className={`refresh-indicator ${refreshing ? "visible" : ""}`}>
        Refreshing…
      </div>
    </>
  );
}

// ── Mount ─────────────────────────────────────────────────────────────────────

const root = document.getElementById("root");
if (root) createRoot(root).render(<App />);
