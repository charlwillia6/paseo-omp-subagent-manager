import type { PluginClientContext } from "@getpaseo/plugin/client";
import { OmpSubagentsPanel } from "./client/omp-subagents-panel";

/**
 * OMP Subagents plugin client entry.
 *
 * Registers a workspace panel (right-side tab beside Files/Changes) scoped
 * to the selected workspace. The panel auto-loads subagents for the
 * workspace's directory — no user-entered cwd.
 * Read-only v1.
 */
export default function contribute(client: PluginClientContext) {
  client.addWorkspacePanel({
    id: "omp-subagents",
    title: "OMP Subagents",
    icon: "Bot",
    locations: ["explorer"],
    Component: OmpSubagentsPanel,
  });

  client.addCommandCenterItem({
    id: "open-omp-subagents",
    title: "Open OMP Subagents",
    icon: "Bot",
    context: "workspace",
    onSelect({ workspaceLayout }) {
      workspaceLayout.open({ panelId: "omp-subagents" });
    },
  });

  return () => {
    // No runtime teardown needed beyond what Paseo handles.
  };
}
