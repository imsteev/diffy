import { join } from "node:path";
import { detectTarget, getMeta, listFiles, fileDiff } from "./git.js";
import { watchRepo } from "./watcher.js";
import { readNotes, addNote, deleteNote } from "./notes.js";
import type { Note } from "./notes.js";

export interface ServerOptions {
  repoRoot: string;
  port: number;
  baseOverride?: string;
}

// SSE clients waiting for git-change events
const sseClients = new Set<ReadableStreamDefaultController<Uint8Array>>();

function sseEvent(data: object): Uint8Array {
  return new TextEncoder().encode(`data: ${JSON.stringify(data)}\n\n`);
}

function notifyClients(data: object) {
  for (const ctrl of sseClients) {
    try {
      ctrl.enqueue(sseEvent(data));
    } catch {
      sseClients.delete(ctrl);
    }
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function jsonError(message: string, status = 400): Response {
  return json({ error: message }, status);
}

async function handleApi(
  req: Request,
  url: URL,
  repoRoot: string,
  trunk: string,
): Promise<Response | null> {
  const path = url.pathname;

  if (path === "/api/meta" && req.method === "GET") {
    try {
      return json(getMeta(repoRoot, trunk));
    } catch (e) {
      return jsonError(String(e), 500);
    }
  }

  if (path === "/api/files" && req.method === "GET") {
    try {
      return json(listFiles(repoRoot, trunk));
    } catch (e) {
      return jsonError(String(e), 500);
    }
  }

  if (path === "/api/diff" && req.method === "GET") {
    const filePath = url.searchParams.get("path");
    if (!filePath) return jsonError("Missing ?path=");
    try {
      const patch = fileDiff(repoRoot, trunk, filePath);
      return json({ patch });
    } catch (e) {
      return jsonError(String(e), 500);
    }
  }

  if (path === "/api/notes") {
    if (req.method === "GET") {
      return json(readNotes(repoRoot));
    }

    if (req.method === "POST") {
      try {
        const body = (await req.json()) as Omit<Note, "createdAt">;
        const note = addNote(repoRoot, body);
        return json(note, 201);
      } catch (e) {
        return jsonError(String(e), 500);
      }
    }
  }

  if (path.startsWith("/api/notes/") && req.method === "DELETE") {
    const idx = parseInt(path.replace("/api/notes/", ""), 10);
    if (isNaN(idx)) return jsonError("Invalid index");
    try {
      deleteNote(repoRoot, idx);
      return new Response(null, { status: 204 });
    } catch (e) {
      return jsonError(String(e), 500);
    }
  }

  if (path === "/api/events" && req.method === "GET") {
    const stream = new ReadableStream<Uint8Array>({
      start(ctrl) {
        sseClients.add(ctrl);
        // Send an initial heartbeat so the browser EventSource knows it connected
        ctrl.enqueue(sseEvent({ kind: "connected" }));
      },
      cancel(ctrl) {
        sseClients.delete(ctrl as unknown as ReadableStreamDefaultController<Uint8Array>);
      },
    });

    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      },
    });
  }

  return null; // not an API route
}

export async function startServer(opts: ServerOptions): Promise<number> {
  const { repoRoot, port, baseOverride } = opts;
  const trunk = detectTarget(repoRoot, baseOverride);

  // Start watching the repo; notify all SSE clients on any change
  watchRepo(repoRoot, () => notifyClients({ kind: "git-changed" }));

  // Build the frontend bundle once at startup
  const bundleResult = await Bun.build({
    entrypoints: [join(import.meta.dir, "web", "app.tsx")],
    outdir: join(import.meta.dir, "..", ".build"),
    target: "browser",
    minify: false,
  });

  if (!bundleResult.success) {
    for (const log of bundleResult.logs) console.error(log);
    throw new Error("Frontend bundle failed");
  }

  const bundleJs = await Bun.file(join(import.meta.dir, "..", ".build", "app.js")).text();
  const indexHtml = await Bun.file(join(import.meta.dir, "web", "index.html")).text();

  const server = Bun.serve({
    port,
    async fetch(req) {
      const url = new URL(req.url);

      // CORS for dev convenience
      if (req.method === "OPTIONS") {
        return new Response(null, {
          headers: {
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
            "Access-Control-Allow-Headers": "Content-Type",
          },
        });
      }

      const apiResponse = await handleApi(req, url, repoRoot, trunk);
      if (apiResponse) return apiResponse;

      // Serve bundled JS
      if (url.pathname === "/app.js") {
        return new Response(bundleJs, {
          headers: { "Content-Type": "application/javascript" },
        });
      }

      // Everything else → SPA shell
      return new Response(indexHtml, {
        headers: { "Content-Type": "text/html" },
      });
    },
  });

  return server.port ?? port;
}
