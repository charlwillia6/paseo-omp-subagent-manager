import * as React from "react";
import { View, Text, StyleSheet, Pressable } from "react-native";
import { PluginTheme } from "@getpaseo/plugin";
import type { SubagentAgent } from "../shared/rpc";
import { formatDuration, formatCost, formatTokens, formatTime, parentSessionLabel } from "./formats";

const TABS = ["Activity", "Output", "Transcript"] as const;

type GetMessages = (
  subagentId: string,
  fromByte?: number,
) => Promise<{ nextByte: number; messages: unknown[] }>;

/** Per-agent inspector: activity metrics, recent output, full transcript.
 * Expands to fit content; the panel's outer ScrollView is the only
 * scroll container (nested ScrollView/FlatList scrolls fight on mobile). */
export function Inspector({ agent, theme, getMessages }: InspectorProps) {
  const [activeTab, setActiveTab] = React.useState<(typeof TABS)[number]>("Activity");
  const styles = makeStyles(theme);
  const progress = agent?.progress;

  // Full transcript fetched by byte-offset pagination when the Transcript tab
  // opens (the capped `agent.stream` is only a fallback).
  const [transcript, setTranscript] = React.useState<unknown[] | null>(null);
  const [transcriptLoading, setTranscriptLoading] = React.useState(false);
  // Ref, not state: writing state here re-runs the effect and its cleanup
  // would cancel the in-flight fetch before it resolves.
  const fetchedForRef = React.useRef<string | null>(null);

  // No cancellation cleanup: patch pushes change `agent` identity and
  // re-run this effect — cancelling on re-run aborted in-flight fetches
  // and left "Loading transcript…" forever. The fetchedForRef guard
  // already prevents duplicate fetches for the same agent id.
  React.useEffect(() => {
    if (activeTab !== "Transcript" || !agent) return;
    if (fetchedForRef.current === agent.id) return;
    fetchedForRef.current = agent.id;
    setTranscriptLoading(true);
    void (async () => {
      try {
        const all: unknown[] = [];
        let fromByte = 0;
        while (true) {
          const page = await getMessages(agent.id, fromByte);
          if (page.messages.length === 0) break;
          all.push(...page.messages);
          if (page.nextByte <= fromByte) break;
          fromByte = page.nextByte;
        }
        setTranscript(all);
      } catch {
        // Fall back to the capped stream below.
      } finally {
        setTranscriptLoading(false);
      }
    })();
  }, [activeTab, agent, getMessages]);

  const transcriptEntries = transcript ?? agent?.stream ?? [];

  return (
    <View style={styles.container}>
      {/* Header bar */}
      <View style={styles.header}>
        <Text style={styles.title}>
          {agent ? agent.name ?? agent.agent ?? "Subagent" : "No agent selected"}
        </Text>
        <View style={styles.statusChip}>
          <Text style={styles.statusText}>
            {agent
              ? agent.status.charAt(0).toUpperCase() + agent.status.slice(1)
              : "—"}
          </Text>
        </View>
      </View>

      {/* Tabs */}
      <View style={styles.tabs}>
        {TABS.map((tab) => (
          <Pressable
            key={tab}
            onPress={() => setActiveTab(tab)}
            style={[
              styles.tab,
              activeTab === tab ? { backgroundColor: theme.colors.accent } : {},
            ]}
          >
            <Text style={[styles.tabText, { color: activeTab === tab ? theme.colors.accentForeground : theme.colors.foregroundMuted }]}>
              {tab}
            </Text>
          </Pressable>
        ))}
      </View>

      <View style={{ padding: 12 }}>
        {activeTab === "Activity" && (
          <View style={styles.card}>
            {agent && (
              <>
                <MetricRow styles={styles} label="Name" value={agent.name ?? agent.agent ?? "—"} />
                <MetricRow styles={styles} label="Assignment" value={agent.task ?? agent.assignment ?? agent.description ?? "—"} />
                <MetricRow styles={styles} label="Solution space" value={agent.solutionSpace ?? "—"} />
                <MetricRow styles={styles} label="Parent session" value={parentSessionLabel(agent.parentSession)} />
                <MetricRow styles={styles} label="Started" value={formatTime(agent.startedAt)} />
                <MetricRow styles={styles} label="Ended" value={formatTime(agent.endedAt)} />
                <MetricRow styles={styles} label="Last update" value={formatTime(agent.lastUpdate)} />
              </>
            )}
            {progress ? (
              <>
                <MetricRow styles={styles} label="Tokens" value={formatTokens(progress.tokens)} />
                <MetricRow styles={styles} label="Cost" value={formatCost(progress.cost)} />
                <MetricRow styles={styles} label="Tools" value={String(progress.toolCount ?? 0)} />
                <MetricRow styles={styles} label="Requests" value={String(progress.requests ?? 0)} />
                <MetricRow styles={styles} label="Duration" value={formatDuration(progress.durationMs)} />
                {progress.currentTool && (
                  <MetricRow styles={styles} label="Current tool" value={progress.currentTool} />
                )}
                {progress.resolvedModel && (
                  <MetricRow styles={styles} label="Model" value={progress.resolvedModel} />
                )}
              </>
            ) : (
              <Text style={styles.empty}>No activity data.</Text>
            )}
          </View>
        )}

        {activeTab === "Output" && (
          <View style={styles.card}>
            {progress?.recentOutput && progress.recentOutput.length > 0 ? (
              <View>
                {progress.recentOutput.map((item, i) => (
                  <View key={i} style={styles.outputLine}>
                    <Text style={styles.outputText}>{item}</Text>
                  </View>
                ))}
              </View>
            ) : (
              <Text style={styles.empty}>No recent output.</Text>
            )}
          </View>
        )}

        {activeTab === "Transcript" && (
          <View style={styles.card}>
            {transcriptLoading ? (
              <Text style={styles.empty}>Loading transcript…</Text>
            ) : transcriptEntries.length > 0 ? (
              <View>
                {transcriptEntries.map((item, i) => (
                  <TranscriptEntry key={i} item={item} theme={theme} styles={styles} />
                ))}
              </View>
            ) : (
              <Text style={styles.empty}>No transcript entries.</Text>
            )}
          </View>
        )}
      </View>
    </View>
  );
}

function MetricRow({
  styles,
  label,
  value,
}: {
  styles: ReturnType<typeof makeStyles>;
  label: string;
  value: string;
}) {
  // Column layout: label above the value, value wraps full-width — no
  // overlap when the value is long (e.g. Assignment).
  return (
    <View style={styles.metricRow}>
      <Text style={styles.metricLabel}>{label}</Text>
      <Text style={styles.metricValue}>{value}</Text>
    </View>
  );
}

function TranscriptEntry({
  item,
  theme,
  styles,
}: {
  item: unknown;
  theme: PluginTheme;
  styles: ReturnType<typeof makeStyles>;
}) {
  const rec = item as Record<string, unknown>;
  const text = String(rec.text ?? rec.content ?? rec.reply ?? "");
  const role = (rec.role as string) ?? (rec.type as string) ?? "entry";
  const ts = typeof rec.timestamp === "number"
    ? new Date(rec.timestamp).toLocaleTimeString()
    : "";

  return (
    <View style={styles.entry}>
      <View style={styles.entryBody}>
        <Text style={entryRoleStyle(role, theme)}>
          {role}
        </Text>
        {ts ? <Text style={entryTimeStyle(theme)}>{ts}</Text> : null}
        <Text style={entryTextStyle(theme)}>{text}</Text>
      </View>
    </View>
  );
}

function entryRoleStyle(role: string, theme: PluginTheme) {
  const base = { fontSize: 12, fontWeight: "600" as const, marginRight: 6 };
  const color =
    role === "user" ? theme.colors.foreground
    : role === "assistant" ? theme.colors.accent
    : role === "toolResult" ? theme.colors.statusWarning
    : theme.colors.foregroundMuted;
  return { ...base, color };
}

function entryTimeStyle(theme: PluginTheme) {
  return { fontSize: 10, color: theme.colors.foregroundMuted };
}

function entryTextStyle(theme: PluginTheme) {
  return { fontSize: 12, color: theme.colors.foreground };
}

export interface InspectorProps {
  agent: SubagentAgent | null;
  getMessages: GetMessages;
  theme: PluginTheme;
}

function makeStyles(theme: PluginTheme) {
  const c = theme.colors;
  return StyleSheet.create({
    container: { flex: 1 },
    header: {
      flexDirection: "row",
      justifyContent: "space-between",
      alignItems: "center",
      paddingHorizontal: 12,
      paddingVertical: 10,
      borderBottomWidth: 1,
      borderColor: c.border,
    },
    title: { fontSize: 16, fontWeight: "600", color: c.foreground },
    statusChip: {
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: 4,
      backgroundColor: c.surface2,
    },
    statusText: { fontSize: 11, fontWeight: "600", color: c.foregroundMuted },
    tabs: {
      flexDirection: "row",
      paddingHorizontal: 12,
      paddingVertical: 8,
      borderBottomWidth: 1,
      borderColor: c.border,
    },
    tab: { paddingHorizontal: 12, paddingVertical: 6, marginRight: 6, borderRadius: 4 },
    tabText: { fontSize: 12, fontWeight: "500" },
    card: { marginBottom: 12 },
    metricRow: { paddingVertical: 6, borderBottomWidth: 1, borderColor: c.border },
    metricLabel: { fontSize: 11, fontWeight: "600", textTransform: "uppercase", color: c.foregroundMuted, marginBottom: 2 },
    metricValue: { fontSize: 13, color: c.foreground },
    outputLine: { paddingVertical: 4, borderBottomWidth: 1, borderColor: c.border },
    outputText: { fontSize: 12, color: c.foreground },
    entry: { paddingVertical: 6, borderBottomWidth: 1, borderColor: c.border },
    entryBody: { flex: 1 },
    empty: { fontSize: 12, color: c.foregroundMuted },
  });
}
