import { useCallback, useMemo, useState } from "react";
import { useRpc, useSubscription } from "@getpaseo/plugin/client";
import {
  ompSubagentsList,
  ompSubagentsMessages,
  ompSubagentsWatch,
  type SubagentAgent,
} from "../shared/rpc";

export interface UseSubagentsResult {
  agents: SubagentAgent[];
  selectedAgent: SubagentAgent | null;
  setSelectedAgent: (agent: SubagentAgent | null) => void;
  refresh: () => Promise<void>;
  subscriptionStatus: "connecting" | "live" | "closed" | "error";
  error: string | null;
  listAgents: (
    projectCwd: string,
    sinceMs?: number,
  ) => Promise<SubagentAgent[]>;
  getMessages: (
    subagentId: string,
    fromByte?: number,
  ) => Promise<{ nextByte: number; messages: unknown[] }>;
  selectedProjectCwd: string | null;
  setSelectedProjectCwd: (cwd: string | null) => void;
}

/**
 * Hook wrapping omp.subagents.* RPC + subscription.
 *
 * - `listAgents(projectCwd)` fetches the current snapshot and stores the
 *   selected project cwd so the watch subscription re-syncs when it changes.
 * - `useSubscription(ompSubagentsWatch)` pushes live snapshots/patches as the
 *   server's disk poller re-scans.
 * - `getMessages(subagentId, fromByte)` tails a subagent's session file by
 *   byte offset (transcript inspector).
 */
export function useSubagents(
  directory?: string | null,
  sinceMs?: number | null,
  enabled = true,
): UseSubagentsResult {
  const listRpc = useRpc(ompSubagentsList);
  const messagesRpc = useRpc(ompSubagentsMessages);
  const [selectedAgent, setSelectedAgent] = useState<SubagentAgent | null>(
    null,
  );
  const [agents, setAgents] = useState<SubagentAgent[]>([]);
  const [selectedProjectCwd, setSelectedProjectCwd] = useState<string | null>(
    null,
  );
  const [subscriptionStatus, setSubscriptionStatus] = useState<
    "connecting" | "live" | "closed" | "error"
  >("connecting");
  const [error, setError] = useState<string | null>(null);

  // The subscription carries the workspace directory so the server scans
  // this workspace, not whatever the last list RPC set globally. When
  // disabled (workspace has no agent), use a sentinel cwd that resolves
  // to no session dir — the server must not fall back to the global
  // selected cwd and leak another workspace's bucket.
  const subInput = useMemo(
    () =>
      enabled
        ? {
            projectCwd: directory ?? selectedProjectCwd ?? undefined,
            since: sinceMs ?? undefined,
          }
        : { projectCwd: "" },
    [directory, selectedProjectCwd, sinceMs, enabled],
  );

  useSubscription(ompSubagentsWatch, subInput, (event) => {
    setSubscriptionStatus(
      event.type === "snapshot" || event.type === "patch"
        ? "live"
        : subscriptionStatus,
    );
    setAgents(event.agents);
    // Keep selection alive if the selected agent still exists.
    if (
      selectedAgent &&
      !event.agents.some((a) => a.id === selectedAgent.id)
    ) {
      setSelectedAgent(null);
    }
  });

  const listAgents = useCallback(
    async (projectCwd: string, sinceMs?: number): Promise<SubagentAgent[]> => {
      try {
        const { agents: fetched } = await listRpc({
          projectCwd,
          since: sinceMs,
        });
        setAgents(fetched);
        setError(null);
        setSelectedProjectCwd(projectCwd);
        return fetched;
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
        return [];
      }
    },
    [listRpc],
  );

  const refresh = useCallback(async (): Promise<void> => {
    if (selectedProjectCwd) {
      await listAgents(selectedProjectCwd, sinceMs ?? undefined);
    }
  }, [selectedProjectCwd, listAgents, sinceMs]);

  const getMessages = useCallback(
    async (
      subagentId: string,
      fromByte?: number,
    ): Promise<{ nextByte: number; messages: unknown[] }> => {
      const result = await messagesRpc({ subagentId, fromByte });
      return {
        nextByte: result.nextByte ?? fromByte ?? 0,
        messages: result.messages ?? [],
      };
    },
    [messagesRpc],
  );

  return {
    agents,
    selectedAgent,
    setSelectedAgent,
    refresh,
    subscriptionStatus,
    error,
    listAgents,
    getMessages,
    selectedProjectCwd,
    setSelectedProjectCwd,
  };
}
