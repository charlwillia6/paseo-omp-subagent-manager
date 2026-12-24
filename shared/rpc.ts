import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const subagentStatus = z.enum([
  "pending",
  "running",
  "completed",
  "failed",
  "aborted",
]);

export const subagentProgress = z.object({
  tokens: z.number().optional(),
  cost: z.number().optional(),
  toolCount: z.number().optional(),
  requests: z.number().optional(),
  durationMs: z.number().optional(),
  contextTokens: z.number().optional(),
  contextWindow: z.number().optional(),
  resolvedModel: z.string().optional(),
  currentTool: z.string().optional(),
  currentToolStartMs: z.number().optional(),
  currentToolArgs: z.string().optional(),
  lastIntent: z.string().optional(),
  recentTools: z
    .array(
      z.object({
        tool: z.string(),
        args: z.string().optional(),
        endMs: z.number().optional(),
      })
    )
    .optional(),
  recentOutput: z.array(z.string()).optional(),
});

export const subagentAgent = z.object({
  id: z.string(),
  index: z.number().optional(),
  status: subagentStatus,
  lastUpdate: z.number().optional(),
  agent: z.string(),
  agentSource: z.string().optional(),
  name: z.string().optional(),
  solutionSpace: z.string().optional(),
  parentSession: z.string().optional(),
  description: z.string().optional(),
  task: z.string().optional(),
  assignment: z.string().optional(),
  sessionFile: z.string().optional(),
  parentToolCallId: z.string().optional(),
  startedAt: z.number().optional(),
  endedAt: z.number().optional(),
  unknownOutcome: z.boolean().optional(),
  progress: subagentProgress.optional(),
  stream: z.array(z.any()).optional(),
});

export const ompSubagentsList = defineRpc({
  name: "omp.subagents.list",
  input: z.object({
    projectCwd: z.string().optional(),
    // Epoch ms: only subagents started at/after this instant (the
    // workspace's earliest agent). Workspaces sharing a project directory
    // share the session bucket, so this is the only cross-workspace
    // distinguisher available from transcripts.
    since: z.number().optional(),
  }),
  output: z.object({
    agents: z.array(subagentAgent),
  }),
});

export const ompSubagentsMessages = defineRpc({
  name: "omp.subagents.messages",
  input: z.object({
    subagentId: z.string().min(1),
    fromByte: z.number().optional(),
  }),
  output: z.object({
    sessionFile: z.string().optional(),
    fromByte: z.number(),
    nextByte: z.number(),
    reset: z.boolean().optional(),
    messages: z.array(z.any()).optional(),
  }),
});

export const ompSubagentsWatch = defineSubscription({
  name: "omp.subagents.watch",
  input: z.object({
    projectCwd: z.string().optional(),
    since: z.number().optional(),
  }),
  event: z.object({
    type: z.enum(["snapshot", "patch"]),
    agents: z.array(subagentAgent),
  }),
});

export type SubagentAgent = z.infer<typeof subagentAgent>;
