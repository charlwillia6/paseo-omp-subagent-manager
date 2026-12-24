import { View, Text, Pressable, StyleSheet } from "react-native";
import { type PluginHostProps } from "@getpaseo/plugin/client";
import type { SubagentAgent } from "../shared/rpc";
import { shortId, statusColor, statusLabel } from "./formats";
import { Inspector } from "./inspector";

export type StatusFilter = "all" | "running" | "completed" | "failed" | "aborted";

const ROW_HEIGHT = 72;

type GetMessages = (
  subagentId: string,
  fromByte?: number,
) => Promise<{ nextByte: number; messages: unknown[] }>;

/** Renders one subagent row; expands in place with the inspector when selected. */
export function AgentRow({
  agent,
  onSelect,
  selected,
  theme,
  getMessages,
}: {
  agent: SubagentAgent;
  onSelect: (agent: SubagentAgent) => void;
  selected: boolean;
  theme: PluginHostProps["theme"];
  getMessages: GetMessages;
}) {
  const progress = agent.progress;
  const statusTone = statusColor(agent.status);
  const toneColor = theme.colors[statusTone as keyof typeof theme.colors];

  return (
    <View>
      <Pressable
        onPress={() => onSelect(agent)}
        style={[
          styles.row,
          {
            backgroundColor: selected ? theme.colors.surface2 : "transparent",
            borderColor: theme.colors.border,
          },
        ]}
      >
        <View style={[styles.statusDot, { backgroundColor: toneColor ?? theme.colors.foregroundMuted }]} />
        <View style={styles.body}>
          <Text style={[styles.name, { color: theme.colors.foreground }]} numberOfLines={1}>
            {agent.name ?? agent.agent ?? "task"}
          </Text>
          <Text style={[styles.sub, { color: theme.colors.foregroundMuted }]} numberOfLines={1}>
            {`task ${shortId(agent.id)}`}
          </Text>
        </View>
        <View style={styles.meta}>
          {/* Tool count badge (swapped with the status label) */}
          {progress?.toolCount != null && (
            <Text style={[styles.badge, { color: theme.colors.foregroundMuted }]}>
              {progress.toolCount} tools
            </Text>
          )}
          <Text style={[styles.metaText, { color: toneColor ?? theme.colors.foregroundMuted }]}>
            {statusLabel(agent.status)}
          </Text>
        </View>
      </Pressable>
      {selected && (
        <View style={{ borderBottomWidth: 1, borderColor: theme.colors.border }}>
          <Inspector agent={agent} theme={theme} getMessages={getMessages} />
        </View>
      )}
    </View>
  );
}

/**
 * Filtered list of subagents. Header row: active filter label left,
 * `Total: N` right-aligned (clickable → show all, highlighted when active).
 * "all" shows Running + terminal groups; a status filter shows only that status.
 */
export function AgentList({
  agents,
  filter,
  onFilterChange,
  selectedId,
  onSelect,
  getMessages,
  theme,
}: {
  agents: SubagentAgent[];
  filter: StatusFilter;
  onFilterChange: (filter: StatusFilter) => void;
  selectedId: string | null;
  onSelect: (agent: SubagentAgent) => void;
  getMessages: GetMessages;
  theme: PluginHostProps["theme"];
}) {
  const visible = filter === "all" ? agents : agents.filter((a) => a.status === filter);
  const groups =
    filter === "all"
      ? [
          { key: "running", title: "Running", items: agents.filter((a) => a.status === "running") },
          { key: "terminal", title: "Completed / Failed / Aborted", items: agents.filter((a) => a.status !== "running") },
        ]
      : [{ key: filter, title: statusLabel(filter), items: visible }];

  const filterLabel =
    filter === "all" ? `All (${agents.length})` : `${statusLabel(filter)} (${visible.length})`;

  return (
    <View style={styles.container}>
      {/* Header row: filter label left, Total right-aligned and clickable. */}
      <View style={styles.headerRow}>
        <Text style={[styles.groupTitle, { color: theme.colors.foregroundMuted }]}>
          {filterLabel}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Total: ${agents.length}`}
          onPress={() => onFilterChange("all")}
          style={{ paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6, borderWidth: 1, borderColor: filter === "all" ? theme.colors.accent : theme.colors.border, backgroundColor: filter === "all" ? theme.colors.accent : "transparent" }}
        >
          <Text style={{ fontSize: 12, fontWeight: "700", color: filter === "all" ? theme.colors.accentForeground : theme.colors.foregroundMuted }}>
            {`Total: ${agents.length}`}
          </Text>
        </Pressable>
      </View>

      {groups.map((group) => (
        <View key={group.key} style={styles.group}>
          {filter === "all" && (
            <Text style={[styles.groupTitle, { color: theme.colors.foregroundMuted }]}>
              {`${group.title} (${group.items.length})`}
            </Text>
          )}
          {group.items.length === 0 ? (
            <Text style={{ fontSize: 12, color: theme.colors.foregroundMuted, paddingHorizontal: 12 }}>
              {filter === "all" ? "None." : `No ${statusLabel(filter).toLowerCase()} subagents.`}
            </Text>
          ) : (
            <View style={styles.listContent}>
              {group.items.map((item, i) => (
                <View key={item.id}>
                  {i > 0 && <View style={styles.separator} />}
                  <AgentRow
                    agent={item}
                    onSelect={onSelect}
                    selected={selectedId === item.id}
                    theme={theme}
                    getMessages={getMessages}
                  />
                </View>
              ))}
            </View>
          )}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  headerRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 6,
  },
  group: { marginBottom: 12 },
  groupTitle: {
    fontSize: 12,
    fontWeight: "600",
    textTransform: "uppercase",
    marginBottom: 6,
    paddingHorizontal: 12,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    height: ROW_HEIGHT,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderBottomWidth: 1,
  },
  statusDot: { width: 8, height: 8, borderRadius: 4, marginRight: 8 },
  body: { flex: 1, minWidth: 0 },
  name: { fontSize: 14, fontWeight: "600", marginBottom: 2 },
  sub: { fontSize: 12 },
  meta: { flexDirection: "row", gap: 8, alignItems: "center" },
  badge: { fontSize: 11, fontWeight: "600", textTransform: "uppercase", marginRight: 6 },
  metaText: { fontSize: 11 },
  separator: { height: 1 },
  listContent: { paddingVertical: 4 },
});
