import * as React from "react";
import { View, Text, Pressable, ScrollView } from "react-native";
import {
  useAgent,
  useAgents,
  useWorkspace,
  type PluginWorkspacePanelProps,
} from "@getpaseo/plugin/client";
import { AgentList, type StatusFilter } from "./agent-list";
import { useSubagents } from "./use-subagents";

/**
 * Workspace panel for OMP subagents (right-side tab beside Files/Changes).
 *
 * Scoped to the selected workspace: the panel reads the workspace directory
 * via `useWorkspace` and auto-loads subagents for that directory — no
 * user-entered cwd. Live updates come through the watch subscription, which
 * re-scans when session files change.
 */
export function OmpSubagentsPanel({ workspaceId, theme, layout }: PluginWorkspacePanelProps) {
  const directory = useWorkspace(workspaceId, (w) => w.directory);
  // Same-directory workspaces share one OMP session bucket, so cwd alone
  // cannot tell them apart. The workspace's earliest agent is the gate:
  // no agent → no subagents (empty state, no scan); with an agent,
  // only subagents started at/after that agent's creation belong here.
  const agentRefs = useAgents({
    where: (a) => a.workspaceId === workspaceId,
    orderBy: ["createdAt", "asc"] as const,
  });
  const agent = useAgent(agentRefs[0] ?? "");
  const sinceMs =
    agent && Number.isFinite(Date.parse(agent.createdAt))
      ? Date.parse(agent.createdAt)
      : undefined;
  const hasAgent = agent !== null;
  const {
    agents,
    selectedAgent,
    setSelectedAgent,
    listAgents,
    subscriptionStatus,
    error,
    getMessages,
  } = useSubagents(directory, sinceMs, hasAgent);
  const [filter, setFilter] = React.useState<StatusFilter>("all");

  React.useEffect(() => {
    if (directory && hasAgent) void listAgents(directory, sinceMs);
  }, [directory, hasAgent, sinceMs, listAgents]);

  const counts = React.useMemo(
    () => ({
      total: agents.length,
      running: agents.filter((a) => a.status === "running").length,
      completed: agents.filter((a) => a.status === "completed").length,
      failed: agents.filter((a) => a.status === "failed").length,
      aborted: agents.filter((a) => a.status === "aborted").length,
    }),
    [agents],
  );

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: layout.compact ? 10 : 12 }}>
        <View style={{ marginBottom: 12 }}>
          <Text style={{ fontSize: 16, fontWeight: "700", color: theme.colors.foreground }}>
            OMP Subagents
          </Text>
          <Text style={{ fontSize: 11, color: theme.colors.foregroundMuted }}>
            {directory ?? "Resolving workspace…"}
          </Text>
        </View>

        {/* Color-coded status filter chips */}
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 12 }}>
          <FilterChip label="Running" value={counts.running} tone="accent" filter="running" current={filter} theme={theme} onPress={() => setFilter("running")} />
          <FilterChip label="Completed" value={counts.completed} tone="statusSuccess" filter="completed" current={filter} theme={theme} onPress={() => setFilter("completed")} />
          <FilterChip label="Failed" value={counts.failed} tone="statusDanger" filter="failed" current={filter} theme={theme} onPress={() => setFilter("failed")} />
          <FilterChip label="Aborted" value={counts.aborted} tone="statusWarning" filter="aborted" current={filter} theme={theme} onPress={() => setFilter("aborted")} />
        </View>

        {agents.length === 0 && !error ? (
          <View style={{ padding: 12, borderWidth: 1, borderColor: theme.colors.border, borderRadius: 6 }}>
            <Text style={{ fontSize: 13, color: theme.colors.foregroundMuted }}>
              No subagents have been spawned for this workspace.
            </Text>
          </View>
        ) : (
          <AgentList
            agents={agents}
            filter={filter}
            onFilterChange={setFilter}
            selectedId={selectedAgent?.id ?? null}
            onSelect={(agent) =>
              setSelectedAgent(selectedAgent?.id === agent.id ? null : agent)
            }
            getMessages={getMessages}
            theme={theme}
          />
        )}

        {error && (
          <View style={{
            marginTop: 12,
            padding: 8,
            backgroundColor: theme.colors.surface2,
            borderRadius: 6,
          }}>
            <Text style={{ fontSize: 12, color: theme.colors.statusDanger }}>
              Load failed: {error}
            </Text>
          </View>
        )}

        {subscriptionStatus === "error" && (
          <View style={{
            marginTop: 12,
            padding: 8,
            backgroundColor: theme.colors.surface2,
            borderRadius: 6,
          }}>
            <Text style={{ fontSize: 12, color: theme.colors.statusDanger }}>
              Live updates unavailable — pull to refresh.
            </Text>
          </View>
        )}
      </ScrollView>
    </View>
  );
}

function FilterChip({
  label,
  value,
  tone,
  filter,
  current,
  theme,
  onPress,
}: {
  label: string;
  value: number;
  tone: "accent" | "statusSuccess" | "statusDanger" | "statusWarning";
  filter: StatusFilter;
  current: StatusFilter;
  theme: PluginWorkspacePanelProps["theme"];
  onPress: () => void;
}) {
  const selected = current === filter;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${label}: ${value}`}
      onPress={onPress}
      style={{
        flexGrow: 1,
        flexBasis: "42%",
        minWidth: 120,
        padding: 10,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: selected ? theme.colors[tone] : theme.colors.border,
        backgroundColor: selected ? theme.colors[tone] : theme.colors.surface1,
      }}
    >
      <Text style={{ fontSize: 11, color: selected ? theme.colors.accentForeground : theme.colors.foregroundMuted, marginBottom: 4 }}>
        {label}
      </Text>
      <Text style={{ fontSize: 16, fontWeight: "700", color: selected ? theme.colors.accentForeground : theme.colors.foreground }}>
        {value}
      </Text>
    </Pressable>
  );
}
