import * as path from "node:path";
import * as fs from "node:fs";
import { EventEmitter } from "node:events";
/**
 * OMP's project-dir encoding (docs/session.md, session-paths.ts):
 * - `-<relative>`           for directories under home
 * - `-tmp-<relative>`       for directories under the temp root
 * - `--<encoded-absolute>--` for anything else
 * path separators replaced by `-`.
 *
 * Decoding is ambiguous (literal hyphens collide with separator dashes), so we
 * FORWARD-ENCODE the selected Paseo project cwd and match by dir name, then
 * confirm via the `cwd` field in each session file's header line.
 */
export function encodeProjectDir(cwd: string): string {
  // Normalize separators in home/tmp too: on Windows HOME/TMPDIR use
  // backslashes, so comparing a forward-slash cwd against them never matched.
  const home = (process.env.HOME || process.env.USERPROFILE || "").replace(/\\/g, "/").replace(/\/+$/, "");
  const tmp = (process.env.TMPDIR || process.env.TEMP || "").replace(/\\/g, "/").replace(/\/+$/, "");
  const normalized = cwd.replace(/\\/g, "/");

  let encoded: string;
  if (home && (normalized === home || normalized.startsWith(home + "/"))) {
    encoded = `-${normalized.slice(home.length).replace(/^\/+/, "")}`;
  } else if (tmp && (normalized === tmp || normalized.startsWith(tmp + "/"))) {
    encoded = `-tmp-${normalized.slice(tmp.length).replace(/^\/+/, "")}`;
  } else {
    encoded = `--${normalized}--`;
  }
  // OMP encodes both separators and drive colons as "-": "D:/x" -> "--D--x--".
  return encoded.replace(/[/:]/g, "-");
}

export interface ProjectDir {
  dir: string;
  cwd: string;
}

/**
 * Enumerate every project dir under the OMP sessions root, decoding each dir
 * name back to a candidate cwd.
 *
 * Decode is lossy/ambiguous (hyphens), so callers must confirm via each session
 * file's header `cwd` field. We return the best-effort candidate cwd for
 * display only; matching always uses forward-encoding.
 */
export function listProjects(sessionsRoot: string): ProjectDir[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(sessionsRoot, { withFileTypes: true });
  } catch {
    // Sessions root missing/unreadable — no projects.
    return [];
  }
  return entries
    .filter((e) => e.isDirectory())
    .map((e) => ({
      dir: path.join(sessionsRoot, e.name),
      cwd: decodeProjectDir(e.name),
    }));
}

function decodeProjectDir(name: string): string {
  // Best-effort lossy decode: strip wrapping dashes, reinsert separators.
  let s = name;
  if (s.startsWith("--") && s.endsWith("--")) s = s.slice(2, -2);
  else if (s.startsWith("-tmp-")) s = s.slice(5);
  else if (s.startsWith("-")) s = s.slice(1);
  return s.replace(/-/g, path.sep);
}

export interface SessionFile {
  path: string;
  sessionId: string;
  timestamp: string;
  projectCwd: string; // from forward-encoded match (unconfirmed until header read)
}

const SESSION_SUBDIR = /^\d{4}-\d{2}-\d{2}T[\d-]+Z_[0-9a-f-]+$/;

/** Session subdirs under a project dir (<ISO>_<uuid>/), which hold subagent transcripts. */
export function sessionSubdirs(projectDir: string): string[] {
  try {
    return fs
      .readdirSync(projectDir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && SESSION_SUBDIR.test(e.name))
      .map((e) => path.join(projectDir, e.name));
  } catch {
    return [];
  }
}

/**
 * List session files under a project dir: parent session (<ISO>_<uuid>.jsonl)
 * at the top level plus task-forked subagent transcripts (<name>.jsonl) inside
 * each <ISO>_<uuid>/ session subdir. Utility subdirs (blobs/, local/) are not
 * session storage.
 */
export function listSessionFiles(projectDir: string): SessionFile[] {
  const out: SessionFile[] = [];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(projectDir, { withFileTypes: true });
  } catch {
    // Project dir missing/unreadable — no session files.
    return [];
  }
  const sessionSubdirs = entries.filter(
    (e) => e.isDirectory() && SESSION_SUBDIR.test(e.name)
  );
  for (const e of entries) {
    if (!e.isFile() || !e.name.endsWith(".jsonl")) continue;
    out.push(toSessionFile(path.join(projectDir, e.name)));
  }
  for (const sub of sessionSubdirs) {
    const subPath = path.join(projectDir, sub.name);
    let subEntries: fs.Dirent[];
    try {
      subEntries = fs.readdirSync(subPath, { withFileTypes: true });
    } catch {
      // Subdir vanished mid-scan — skip it.
      continue;
    }
    for (const e of subEntries) {
      if (!e.isFile() || !e.name.endsWith(".jsonl")) continue;
      out.push(toSessionFile(path.join(subPath, e.name)));
    }
  }
  return out;
}

function toSessionFile(filePath: string): SessionFile {
  const base = path.basename(filePath).replace(/\.jsonl$/, "");
  const [timestamp, sessionId] = base.split("_");
  return {
    path: filePath,
    sessionId: sessionId ?? base,
    timestamp: timestamp ?? "",
    projectCwd: "",
  };
}

export interface SessionHeader {
  type: "session";
  version: number;
  id: string;
  timestamp: string;
  cwd: string;
}

/**
 * Read just the header line of a session JSONL (skip the fixed-width title slot
 * if present). Lenient: returns null if unreadable or no session header found.
 */
export function readSessionHeader(sessionFile: string): SessionHeader | null {
  try {
    const data = fs.readFileSync(sessionFile, "utf8");
    const lines = data.split("\n");
    // Skip the fixed-width title slot (first line may be padding); find the
    // session header entry.
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const obj = JSON.parse(trimmed);
        if (obj && obj.type === "session") {
          return {
            type: obj.type,
            version: obj.version,
            id: obj.id,
            timestamp: obj.timestamp,
            cwd: obj.cwd,
          };
        }
      } catch {
        // not JSON; keep scanning
      }
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Watch a directory for changes (polling). Emits 'change' on interval.
 */
export class DirWatcher extends EventEmitter {
  private dirs: string[];
  private intervalMs: number;
  private timer: ReturnType<typeof setInterval> | null = null;
  private states = new Map<string, { mtimeMs: number; size: number }>();

  constructor(dirs: string[], intervalMs: number = 2000) {
    super();
    this.dirs = dirs;
    this.intervalMs = intervalMs;
  }

  start(): void {
    if (this.timer) return; // already running
    // Defer the first scan to the interval: a synchronous scan emits "change"
    // inside the caller's handler, running every registered listener's full
    // rescan synchronously (and stacking when listeners accumulate).
    this.timer = setInterval(() => this.scan(), this.intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  setDirs(dirs: string[]): void {
    this.dirs = dirs;
    this.states.clear();
  }

  private scan(): void {
    let changed = false;
    for (const dir of this.dirs) {
      try {
        const entries = fs.readdirSync(dir, { withFileTypes: true });
        for (const e of entries) {
          const full = path.join(dir, e.name);
          try {
            const st = fs.statSync(full);
            const key = full;
            const prev = this.states.get(key);
            const cur = { mtimeMs: st.mtimeMs, size: st.size };
            if (!prev || prev.mtimeMs !== cur.mtimeMs || prev.size !== cur.size) {
              this.states.set(key, cur);
              changed = true;
            }
          } catch {
            // file gone; drop state
            this.states.delete(full);
            changed = true;
          }
        }
      } catch {
        // dir gone
      }
    }
    if (changed) this.emit("change");
  }
}
