import type { PluginCleanup } from "@getpaseo/plugin";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  ompSubagentsList,
  ompSubagentsMessages,
  ompSubagentsWatch,
  type SubagentAgent,
} from "../shared/rpc.ts";
import {
  encodeProjectDir,
  listProjects,
  listSessionFiles,
  readSessionHeader,
  sessionSubdirs,
  DirWatcher,
} from "./session-discover.ts";
import { parseSession, extractText as extractMessageText } from "./session-parse.ts";
import { defaultSessionsRoot } from "./settings.ts";

/**
 * OMP Subagents plugin server entry (option A: read-only disk scan).
 *
 * Scans OMP session JSONL transcripts under the configured sessions root,
 * forward-encodes the selected Paseo project cwd to find that project's dir,
 * confirms via each session file's header `cwd`, parses subagent sessions
 * (forkTrigger === "task"), and serves them via RPC + a live watch
 * subscription driven by a disk poller.
 *
 * Read-only: no steer/cancel in v1 (no omp RPC access to Paseo's owned
 * omp process). See docs/PLAN.md §5.3 for workaround research.
 */
export default function contribute(server: PluginServerContext): PluginCleanup {
  // Resolve sessions root: default from settings module (user can override
  // via Settings > Plugins > omp-subagents once settings write is wired).
  let sessionsRoot = defaultSessionsRoot();

  // DirWatcher over the union of every active subscription's session dirs.
  const watcher = new DirWatcher([], 2000);
  let watcherDirs: string[] = [];

  // Per-cwd replicas of parsed subagent sessions: cwdNorm -> (id -> agent).
  // A single global replica was clobbered by the last-scanned workspace,
  // so messages for another workspace's agent found nothing.
  const replicas = new Map<string, Map<string, SubagentAgent>>();

  // Current selected project cwd (set by the client via list RPC input).
  let selectedProjectCwd: string | null = null;

  /**
   * Resolve a cwd to its session project dir (encode + header confirmation).
   * Normalize separators: session headers store Windows backslash paths,
   * while useWorkspace returns forward-slash paths. Compare normalized.
   */
  function resolveProjectDir(cwdOverride?: string | null): {
    projectDir: string | null;
    cwdNorm: string | null;
    confirmedCwd: string | null;
  } {
    const root = sessionsRoot;
    const rawCwd = cwdOverride ?? selectedProjectCwd;
    const cwdNorm = rawCwd ? rawCwd.replace(/\\/g, "/") : null;
    if (!cwdNorm) return { projectDir: null, cwdNorm: null, confirmedCwd: null };
    const encoded = encodeProjectDir(cwdNorm);
    const projects = listProjects(root);
    // Match by forward-encoded dir name first.
    const byName = projects.find((p) => watcherBasename(p.dir) === encoded);
    if (byName) {
      // Confirm via header cwd of any session file in that dir.
      const files = listSessionFiles(byName.dir);
      for (const f of files) {
        const header = readSessionHeader(f.path);
        if (header && header.cwd.replace(/\\/g, "/") === cwdNorm) {
          return { projectDir: byName.dir, cwdNorm, confirmedCwd: cwdNorm };
        }
      }
    }
    // Fallback: scan all projects and confirm via header cwd (handles encode
    // ambiguity / legacy buckets).
    for (const p of projects) {
      const files = listSessionFiles(p.dir);
      for (const f of files) {
        const header = readSessionHeader(f.path);
        if (header && header.cwd.replace(/\\/g, "/") === cwdNorm) {
          return { projectDir: p.dir, cwdNorm, confirmedCwd: cwdNorm };
        }
      }
    }
    return { projectDir: null, cwdNorm, confirmedCwd: null };
  }

  function scanSelectedProject(
    cwdOverride?: string | null,
    sinceMs?: number,
  ): SubagentAgent[] {
    const { projectDir, cwdNorm, confirmedCwd } = resolveProjectDir(cwdOverride);
    if (!projectDir) {
      if (cwdNorm) replicas.delete(cwdNorm);
      return [];
    }

    const agents: SubagentAgent[] = [];
    const files = listSessionFiles(projectDir);
    // Cache parent-session task lookups by parentSession path (one read per parent).
    const parentTaskCache = new Map<string, Map<string, { task?: string; solutionSpace?: string }>>();
    for (const f of files) {
      try {
        const text = readFileSyncUtf8(f.path);
        const parsed = parseSession(text, {
          sessionFile: f.path,
          projectCwd: confirmedCwd ?? selectedProjectCwd ?? undefined,
          mtimeMs: statMtimeMs(f.path),
          size: statSize(f.path),
        });
        if (parsed.isSubagent) {
          const agent = normalizeAgent(parsed.agent);
          // Drop subagents started before the workspace's earliest agent:
          // same-directory workspaces share one session bucket, and a
          // pre-agent session belongs to an earlier chat, not this
          // workspace. Unknown start times are kept (cannot disprove).
          if (
            typeof sinceMs === "number" &&
            Number.isFinite(sinceMs) &&
            agent.startedAt !== undefined &&
            agent.startedAt < sinceMs
          ) {
            continue;
          }
          // Enrich from the parent's `task` tool call: solutionSpace (+ task
          // when the subagent's own first user message was empty).
          if (agent.name && parsed.parentSession) {
            let lookup = parentTaskCache.get(parsed.parentSession);
            if (!lookup) {
              lookup = readParentTaskMap(parsed.parentSession);
              parentTaskCache.set(parsed.parentSession, lookup);
            }
            const hit = lookup.get(agent.name);
            if (hit) {
              if (hit.solutionSpace) agent.solutionSpace = hit.solutionSpace;
              if (!agent.task && hit.task) agent.task = hit.task;
            }
          }
          agents.push(agent);
        }
      } catch {
        // skip unreadable file
      }
    }

    // Dedupe by id: omp can reuse a subagent name/id across parent sessions.
    const deduped = new Map<string, SubagentAgent>();
    for (const a of agents) {
      const prev = deduped.get(a.id);
      if (!prev || (a.lastUpdate ?? 0) > (prev.lastUpdate ?? 0)) deduped.set(a.id, a);
    }
    const uniqueAgents = [...deduped.values()];

    // Sort: running first, then by lastUpdate desc.
    uniqueAgents.sort((a, b) => {
      const aLive = a.status === "running";
      const bLive = b.status === "running";
      if (aLive && !bLive) return -1;
      if (!aLive && bLive) return 1;
      return (b.lastUpdate ?? 0) - (a.lastUpdate ?? 0);
    });

    if (cwdNorm) {
      replicas.set(cwdNorm, new Map(uniqueAgents.map((a) => [a.id, a])));
    }
    return uniqueAgents;
  }

  // Watcher dirs = union of session dirs + subdirs for every active
  // subscription's cwd. A single global watchedDir was overwritten per
  // subscription, clearing poll states and re-emitting "change" every
  // cycle (self-sustaining thrash) and clobbering other workspaces.
  function refreshWatcherDirs(): void {
    try {
      refreshWatcherDirsImpl();
    } catch {
      // Directory resolution failure — keep the previous watcher dirs.
    }
  }
  function refreshWatcherDirsImpl(): void {
    const dirs = new Set<string>();
    for (const sub of watchSubs) {
      if (sub.disposed) continue;
      const { projectDir } = resolveProjectDir(sub.cwd ?? null);
      if (projectDir) {
        dirs.add(projectDir);
        for (const sd of sessionSubdirs(projectDir)) dirs.add(sd);
      }
    }
    const next = [...dirs].sort();
    if (next.length === watcherDirs.length && next.every((d, i) => d === watcherDirs[i])) {
      return;
    }
    watcherDirs = next;
    watcher.setDirs(next);
    watcher.stop();
    watcher.start();
  }

  function normalizeAgent(input: {
    id: string;
    status?: string;
    lastUpdate?: number;
    agent?: string;
    name?: string;
    solutionSpace?: string;
    parentSession?: string;
    description?: string;
    task?: string;
    assignment?: string;
    sessionFile?: string;
    parentToolCallId?: string;
    startedAt?: number;
    endedAt?: number | null;
    unknownOutcome?: boolean;
    progress?: unknown;
    stream?: unknown[];
  }): SubagentAgent {
    const status = input.status === "pending" || input.status === "running" || input.status === "completed" || input.status === "failed" || input.status === "aborted" ? input.status : "running";
    return {
      id: input.id,
      status,
      lastUpdate: input.lastUpdate,
      agent: input.agent ?? "task",
      name: input.name,
      solutionSpace: input.solutionSpace,
      parentSession: input.parentSession,
      description: input.description,
      task: input.task,
      assignment: input.assignment,
      sessionFile: input.sessionFile,
      parentToolCallId: input.parentToolCallId,
      startedAt: input.startedAt,
      endedAt: input.endedAt ?? undefined,
      unknownOutcome: input.unknownOutcome,
      progress: capProgress(input.progress as SubagentAgent["progress"] | undefined),
      // Cap the payload: full streams blew the daemon's RPC serializer stack
      // (Maximum call stack size exceeded). The Transcript tab shows the tail;
      // older entries remain reachable via omp.subagents.messages.
      stream: Array.isArray(input.stream) ? input.stream.slice(-10) : undefined,
    };
  }

  const MAX_RECENT_OUTPUT = 5;
  const MAX_OUTPUT_CHARS = 1500;

  /**
   * Read a parent session file once and map each `task` tool call's
   * `tasks[].name` to its `task` + `solutionSpace`. Used to enrich subagents
   * with coordinator metadata not present in their own transcripts.
   */
  function readParentTaskMap(parentSessionPath: string): Map<string, { task?: string; solutionSpace?: string }> {
    const out = new Map<string, { task?: string; solutionSpace?: string }>();
    try {
      for (const line of readFileSyncUtf8(parentSessionPath).split("\n")) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        let rec: Record<string, unknown>;
        try {
          rec = JSON.parse(trimmed) as Record<string, unknown>;
        } catch {
          continue;
        }
        const message = rec.message as Record<string, unknown> | undefined;
        if (!message || message.role !== "assistant") continue;
        const content = message.content as unknown[] | undefined;
        if (!Array.isArray(content)) continue;
        for (const block of content) {
          const b = block as Record<string, unknown> | undefined;
          if (!b || b.type !== "toolCall" || b.name !== "task") continue;
          const args = b.arguments as Record<string, unknown> | undefined;
          const tasks = args?.tasks as unknown[] | undefined;
          if (!Array.isArray(tasks)) continue;
          for (const t of tasks) {
            const task = t as Record<string, unknown> | undefined;
            if (!task || typeof task.name !== "string") continue;
            out.set(task.name, {
              task: typeof task.task === "string" ? task.task : undefined,
              solutionSpace: typeof task.solutionSpace === "string" ? task.solutionSpace : undefined,
            });
          }
        }
      }
    } catch {
      // Parent file unreadable — enrichment skipped.
    }
    return out;
  }

  function capProgress(progress: SubagentAgent["progress"] | undefined): SubagentAgent["progress"] | undefined {
    if (!progress) return undefined;
    const recentOutput = progress.recentOutput
      ? progress.recentOutput
          .slice(-MAX_RECENT_OUTPUT)
          .map((line) => (line.length > MAX_OUTPUT_CHARS ? line.slice(0, MAX_OUTPUT_CHARS) + "…" : line))
      : undefined;
    return { ...progress, recentOutput };
  }

  // ---- RPC: list ----
  server.handle(ompSubagentsList, async ({ projectCwd, since }) => {
    selectedProjectCwd = projectCwd ?? null;
    try {
      return { agents: scanSelectedProject(projectCwd ?? null, since) };
    } catch {
      // Discovery failure must not surface as an RPC error to the client.
      return { agents: [] };
    }
  });

  // ---- RPC: messages (tail a subagent's session file by byte offset) ----
  server.handle(ompSubagentsMessages, async ({ subagentId, fromByte }) => {
    // Search every workspace's replica: the agent may belong to a
    // workspace other than the last-scanned one.
    let agent: SubagentAgent | undefined;
    for (const m of replicas.values()) {
      const found = m.get(subagentId);
      if (found) {
        agent = found;
        break;
      }
    }
    if (!agent || !agent.sessionFile) {
      return {
        sessionFile: undefined,
        fromByte: fromByte ?? 0,
        nextByte: fromByte ?? 0,
        messages: [],
      };
    }
    try {
      const text = readFileSyncUtf8(agent.sessionFile);
      const bytes = Buffer.from(text, "utf8");
      // Guard negative/NaN offsets: bytes.slice(-n) would read from the end.
      const start = Number.isFinite(fromByte ?? 0) ? Math.max(0, fromByte ?? 0) : 0;
      const slice = bytes.slice(start);
      const lines = slice.toString("utf8").split("\n");
      // A resumed read pointed at a line boundary (previous nextByte ends
      // right after a "\n") must keep lines[0] — skipping it dropped the
      // next unread message and left offset short, so the next page
      // restarted mid-line. Only drop a genuinely partial first line
      // (mid-write), and count its bytes so offset stays true.
      const aligned = start === 0 || bytes[start - 1] === 0x0a;
      const startIdx = aligned ? 0 : 1;
      let offset = start;
      if (startIdx === 1 && lines.length > 0) {
        offset += Buffer.byteLength(lines[0], "utf8") + (lines.length > 1 ? 1 : 0);
      }
      // Ship derived entries only: raw JSONL records carry deep nested tool
      // payloads that overflow the daemon's RPC serializer.
      // Page by byte offset: up to 100 message entries per page; nextByte is
      // the byte offset after the last returned line so the client can fetch
      // the rest of the transcript.
      const messages: unknown[] = [];
      let nextByte = bytes.length;
      for (let i = startIdx; i < lines.length; i++) {
        const rawLine = lines[i];
        const line = rawLine.trim();
        offset += Buffer.byteLength(rawLine, "utf8") + 1; // +1 for "\n"
        if (!line) continue;
        try {
          const rec = JSON.parse(line) as Record<string, unknown>;
          if (rec.type !== "message") continue;
          const message = rec.message as Record<string, unknown> | undefined;
          const role = (message?.role as string | undefined) ?? "";
          const text = extractMessageText(message?.content);
          messages.push({
            type: "message",
            role,
            text: text ? text.slice(0, 2000) : undefined,
            timestamp:
              typeof rec.timestamp === "number"
                ? rec.timestamp
                : undefined,
          });
          if (messages.length >= 100) {
            nextByte = offset;
            break;
          }
        } catch {
          // skip truncated last line
        }
      }
      return {
        sessionFile: agent.sessionFile,
        fromByte: start,
        nextByte,
        messages,
      };
    } catch {
      return {
        sessionFile: agent.sessionFile,
        fromByte: fromByte ?? 0,
        nextByte: fromByte ?? 0,
        messages: [],
      };
    }
  });

  // ---- Subscription: watch ----
  // One shared change listener, refcounted by active subscriptions. A
  // per-subscription listener would run N full rescans per poll if
  // disposals ever leak; here a poll scans once per distinct cwd and
  // pushes to every subscription for that cwd. The watcher stops when
  // the last subscription disposes, so a closed panel stops polling.
  type WatchPush = (event: { type: "snapshot" | "patch"; agents: SubagentAgent[] }) => void;
  interface WatchSub {
    cwd: string | undefined;
    sinceMs?: number;
    push: WatchPush;
    disposed: boolean;
  }
  const watchSubs = new Set<WatchSub>();
  let changeListenerRegistered = false;
  const onChange = () => {
    // Group by (cwd, since): same-directory workspaces can carry
    // different since bounds and must not share a filtered scan.
    const keys = new Map<string, { cwd: string | undefined; sinceMs?: number }>();
    for (const sub of watchSubs) {
      if (sub.disposed) continue;
      const key = `${sub.cwd ?? ""}|${sub.sinceMs ?? ""}`;
      if (!keys.has(key)) keys.set(key, { cwd: sub.cwd, sinceMs: sub.sinceMs });
    }
    for (const { cwd, sinceMs } of keys.values()) {
      // A throw in a setInterval callback would crash the plugin process;
      // skip this cwd's patch instead.
      let agents: SubagentAgent[] | null = null;
      try {
        agents = scanSelectedProject(cwd, sinceMs);
      } catch {
        continue;
      }
      for (const sub of watchSubs) {
        if (!sub.disposed && sub.cwd === cwd && sub.sinceMs === sinceMs) {
          void sub.push({ type: "patch", agents });
        }
      }
    }
  };
  const registerChangeListener = () => {
    if (!changeListenerRegistered) {
      changeListenerRegistered = true;
      watcher.on("change", onChange);
    }
  };

  server.handle(ompSubagentsWatch, async (input, context) => {
    const { push } = context;
    // Scan the subscription's own workspace, not the last list RPC's global —
    // otherwise one panel's snapshot clobbers another workspace's data.
    const cwd: string | undefined = input.projectCwd ?? selectedProjectCwd ?? undefined;
    // Initial snapshot.
    const agents = scanSelectedProject(cwd, input.since);
    void push({ type: "snapshot", agents });

    const sub: WatchSub = { cwd, sinceMs: input.since, push, disposed: false };
    watchSubs.add(sub);
    registerChangeListener();
    refreshWatcherDirs();
    // Restart explicitly if a previous dispose stopped the timer while
    // the dirs are unchanged.
    watcher.start();

    return () => {
      sub.disposed = true;
      watchSubs.delete(sub);
      if (watchSubs.size === 0) {
        watcher.off("change", onChange);
        changeListenerRegistered = false;
        watcher.stop();
      } else {
        refreshWatcherDirs();
      }
    };
  });

  const cleanup: PluginCleanup = async () => {
    watcher.stop();
    replicas.clear();
  };
  return cleanup;
}

// ---- small fs helpers (server only) ----
import * as fs from "node:fs";

function readFileSyncUtf8(file: string): string {
  return fs.readFileSync(file, "utf8");
}

function statMtimeMs(file: string): number {
  try {
    return fs.statSync(file).mtimeMs;
  } catch {
    return Date.now();
  }
}

function statSize(file: string): number {
  try {
    return fs.statSync(file).size;
  } catch {
    return 0;
  }
}

function watcherBasename(dir: string): string {
  return dir.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? dir;
}
