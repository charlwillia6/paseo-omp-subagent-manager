/**
 * Pure parser for OMP session JSONL transcripts.
 *
 * Reads a session file's JSONL entries and produces SubagentAgent records.
 * Subagent sessions are identified by `forkTrigger === "task"` (and a
 * `parentSession` header), verified locally: they live inside the parent
 * session's subdir, named descriptively (e.g. `ResearchGeoApis.jsonl`), with a
 * header carrying `parentSession` pointing at the parent JSONL and `cwd` of
 * the project.
 *
 * OMP's wire-format `subagent_lifecycle`/`subagent_progress` frames are NOT in
 * these files (those stream over omp's RPC stdio, which Paseo owns). We infer
 * state from session entries: `message` (output/transcript), `model_usage`
 * (tokens/cost/model), and file freshness (running vs terminal).
 *
 * Pure: no Node imports, no side effects. Takes raw text; returns records.
 */

type Status = "pending" | "running" | "completed" | "failed" | "aborted";

interface Progress {
  tokens?: number;
  cost?: number;
  toolCount?: number;
  requests?: number;
  durationMs?: number;
  contextTokens?: number;
  contextWindow?: number;
  resolvedModel?: string;
  currentTool?: string;
  currentToolStartMs?: number;
  currentToolArgs?: string;
  lastIntent?: string;
  recentTools?: Array<{ tool: string; args?: string; endMs?: number }>;
  recentOutput?: string[];
}

interface SubagentAgentInput {
  id: string;
  index?: number;
  status?: Status;
  lastUpdate?: number;
  agent?: string;
  agentSource?: string;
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
  progress?: Progress;
  stream?: unknown[];
}

export interface ParsedSession {
  sessionId: string;
  projectCwd: string;
  parentSession: string | null;
  forkTrigger: string | null;
  isSubagent: boolean;
  agent: SubagentAgentInput;
  entries: unknown[];
}

export interface ParseOptions {
  /** File path (for sessionFile + debugging). */
  sessionFile: string;
  /** Best-effort project cwd from forward-encoded dir match (unconfirmed). */
  projectCwd?: string;
  /** File mtime for live-vs-terminal inference. */
  mtimeMs?: number;
  /** File size (for byte-offset tailing via ompSubagentsMessages). */
  size?: number;
}

/**
 * Parse a full session JSONL text into a ParsedSession.
 *
 * Lenient: skips the fixed-width title slot, ignores malformed lines, never
 * throws on bad input. Returns a minimal record when the file has no usable
 * header.
 */
export function parseSession(text: string, options: ParseOptions): ParsedSession {
  const lines = text.split("\n");
  let header: Record<string, unknown> | null = null;
  const entries: unknown[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let obj: unknown;
    try {
      obj = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (obj && typeof obj === "object" && !Array.isArray(obj)) {
      const record = obj as Record<string, unknown>;
      if (record.type === "session" && !header) {
        header = record;
      } else {
        entries.push(record);
      }
    }
  }

  const cwd =
    options.projectCwd ?? (header?.cwd as string | undefined) ?? "";
  const parentSession = (header?.parentSession as string | undefined) ?? null;
  const forkTrigger = (header?.forkTrigger as string | undefined) ?? null;
  const isSubagent = forkTrigger === "task" || parentSession !== null;
  const sessionId = (header?.id as string | undefined) ?? options.sessionFile;

  const agent = buildAgent(entries, header, sessionId, options);

  return {
    sessionId,
    projectCwd: cwd,
    parentSession,
    forkTrigger,
    isSubagent,
    agent,
    entries,
  };
}

/** Reduce session entries into a SubagentAgent input record. */
function buildAgent(
  entries: unknown[],
  header: Record<string, unknown> | null,
  sessionId: string,
  options: ParseOptions,
): SubagentAgentInput {
  let status: Status = "running";
  // Header timestamp is the session start when entries carry no earlier
  // timestamp — the since filter needs it to tell same-bucket sessions
  // apart.
  let startedAt: number | undefined = parseMs(
    header?.timestamp as string | undefined,
  );
  let endedAt: number | undefined;
  let tokens = 0;
  let cost = 0;
  let toolCount = 0;
  let requests = 0;
  let currentTool: string | undefined;
  let lastIntent: string | undefined;
  const recentOutput: string[] = [];
  const stream: unknown[] = [];
  let lastUpdate = options.mtimeMs ?? Date.now();
  // Coordinator-given name: subagent transcripts are named descriptively
  // (e.g. ResearchGeoApis.jsonl); parent sessions use <ISO>_<uuid>.jsonl.
  let name: string | undefined = nameFromFilename(options.sessionFile);
  let resolvedModel: string | undefined;

  for (const entry of entries) {
    const rec = entry as Record<string, unknown>;
    const ts =
      (typeof rec.timestamp === "number" ? rec.timestamp : undefined) ??
      parseMs(
        (rec as { timestamp?: string }).timestamp as string | undefined,
      );

    if (ts !== undefined && ts > lastUpdate) lastUpdate = ts;

    const type = rec.type as string | undefined;

    if (type === "message") {
      const message = rec.message as Record<string, unknown> | undefined;
      const role = (message?.role as string | undefined) ?? "";
      if (role === "assistant") {
        requests += 1;
        const content = message?.content as unknown[] | undefined;
        if (Array.isArray(content)) {
          for (const block of content) {
            const b = block as Record<string, unknown> | undefined;
            if (b && b.type === "toolCall") {
              toolCount += 1;
              currentTool =
                (b.toolName as string | undefined) ?? currentTool;
              lastIntent = (b.text as string | undefined) ?? lastIntent;
            }
          }
        }
      } else if (role === "toolResult") {
        const text = extractText(message?.content);
        if (text) recentOutput.unshift(text); // newest-first
      }
      if (ts !== undefined && (!startedAt || ts < startedAt)) startedAt = ts;
      // Ship compact derived transcript entries, never the raw record: raw
      // entries (deep tool results) overflowed the plugin->daemon IPC
      // serializer (Maximum call stack size exceeded).
      const text = extractText(message?.content);
      stream.push({
        type: "message",
        role,
        text: text ? text.slice(0, 2000) : undefined,
        timestamp: ts,
      });
    } else if (type === "model_usage") {
      const usage = rec.usage as Record<string, unknown> | undefined;
      const totalTokens = usage?.totalTokens as number | undefined;
      if (typeof totalTokens === "number" && Number.isFinite(totalTokens)) {
        tokens += totalTokens;
      }
      const c = (usage?.cost as Record<string, unknown> | undefined) ?? {};
      const totalCost = c.total as number | undefined;
      if (typeof totalCost === "number" && Number.isFinite(totalCost)) {
        cost += totalCost;
      }
    } else if (type === "model_change") {
      if (typeof rec.model === "string" && rec.model) resolvedModel = rec.model;
      const role = rec.role as string | undefined;
      if (!name && role && role.startsWith("subagent:")) {
        name = role.slice("subagent:".length);
      }
    }
  }

  // Cap stream length.
  stream.splice(0, Math.max(0, stream.length - 200));

  // Infer terminal status from file freshness: a recently-modified file is
  // likely running; an idle one is likely completed.
  const now = Date.now();
  const ageMs = now - lastUpdate;
  if (status === "running" && ageMs > 60_000) {
    status = "completed";
    endedAt = lastUpdate;
  }

  return {
    id: sessionId,
    agent: (header?.agent as string | undefined) ?? "task",
    name,
    parentSession: (header?.parentSession as string | undefined) ?? undefined,
    description: (header?.title as string | undefined) ?? undefined,
    task: extractTask(entries),
    status,
    sessionFile: options.sessionFile,
    parentToolCallId: extractParentToolCallId(header),
    startedAt,
    endedAt,
    lastUpdate,
    unknownOutcome: status === "completed" && endedAt !== undefined,
    progress: {
      tokens,
      cost,
      toolCount,
      requests,
      durationMs: startedAt !== undefined ? Math.max(0, (endedAt ?? lastUpdate) - startedAt) : undefined,
      resolvedModel,
      currentTool,
      recentOutput: recentOutput.slice(0, 50),
      ...(currentTool ? { currentToolStartMs: lastUpdate } : {}),
    },
    stream,
  };
}

/** Coordinator-given name from a subagent transcript filename (e.g. ResearchGeoApis). */
function nameFromFilename(sessionFile: string): string | undefined {
  const base = sessionFile.split(/[\\/]/).pop()?.replace(/\.jsonl$/, "");
  if (!base || /^\d{4}-\d{2}-\d{2}T/.test(base)) return undefined;
  return base;
}

export function extractText(content: unknown): string | undefined {
  if (!content || !Array.isArray(content)) return undefined;
  const parts: string[] = [];
  for (const block of content) {
    const b = block as Record<string, unknown> | undefined;
    if (b && b.type === "text" && typeof b.text === "string") {
      parts.push(b.text);
    }
  }
  return parts.length ? parts.join("") : undefined;
}

function extractTask(entries: unknown[]): string | undefined {
  // First user message typically holds the task/assignment.
  for (const entry of entries) {
    const rec = entry as Record<string, unknown> | undefined;
    if (!rec || rec.type !== "message") continue;
    const message = rec.message as Record<string, unknown> | undefined;
    if (message?.role === "user") {
      return extractText(message.content);
    }
  }
  return undefined;
}

function extractParentToolCallId(header: Record<string, unknown> | null): string | undefined {
  const ps = header?.parentSession as string | undefined;
  if (!ps) return undefined;
  const m = ps.match(
    /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\.jsonl)?$/i,
  );
  return m ? m[1] : undefined;
}

function parseMs(ts: string | undefined): number | undefined {
  if (!ts) return undefined;
  const d = Date.parse(ts);
  return isNaN(d) ? undefined : d;
}
