import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

/**
 * Plugin settings: where OMP writes session JSONL transcripts.
 *
 * Default:
 *   Windows: %USERPROFILE%\.omp\agent\sessions\
 *   macOS/Linux: ~/.omp/agent/sessions/
 *
 * The user can override via Settings > Plugins > omp-subagents if their omp
 * data dir lives elsewhere.
 */
export const sessionsRootSetting = defineSettings({
  id: "omp-subagents-sessions-root",
  scope: "device",
  version: 1,
  schema: z.object({
    sessionsRoot: z.string().min(1),
  }),
});

function defaultSessionsRoot(): string {
  const home = process.env.HOME || process.env.USERPROFILE || "";
  return home ? `${home}/.omp/agent/sessions` : "/.omp/agent/sessions";
}

export { defaultSessionsRoot };
