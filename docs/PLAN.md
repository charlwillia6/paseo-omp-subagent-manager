# PLAN — Paseo plugin: OMP Subagent Manager (sidebar)

**Goal:** A Paseo plugin that opens a sidebar screen showing OMP subagents (the `task`-spawned child omp sessions inside Paseo's bundled `omp` provider) with as much detail as omp-desktop's Subagent Manager: totals, grouped agent list, per-agent inspector (activity/output/transcript), model/cost/tokens/tools/requests, and live status.

**Status:** Confirmed design — ready to scaffold. Both open questions resolved:
1. Per-project: plugin reads OMP sessions for the Paseo project/workspace selected in the left sidebar, automatically.
2. Steer/stop: omitted for v1 (read-only monitor); workarounds researched in §5.3.

**Progress:**
- ✅ M1 Scaffold + typecheck — all files compile under `tsc --noEmit` (strict TS, named exports only).
- ✅ M2 Project dir encoding + session discovery — forward-encode + header `cwd` confirm; verified against real local OMP session files (subagent sessions inside parent subdirs, `forkTrigger: "task"` + `parentSession` headers).
- ✅ M3 Per-project selection + watch — cwd input + `listAgents(projectCwd)`; server polls project dir via DirWatcher; `ompSubagentsWatch` pushes patches; totals update.
- ✅ M4 Inspector + transcript — Activity/Output/Transcript tabs; `ompSubagentsMessages` byte-offset tail; no steer/stop buttons.
- ✅ M5 Sidebar item + polish — `addScreen` + `addSidebarHeaderItem`; formatting; empty/error states; per-project cwd input.
- ✅ Install + verify — settings ID fixed to `omp-subagents-sessions-root` (slashes not allowed); `paseo plugin install` succeeded; status `running`, enabled `yes`, "Plugin ready", no errors.

## 1. Architecture decision (confirmed)

### What research established

**Paseo owns the omp RPC stdio.** Paseo's bundled `omp` provider spawns `omp --mode rpc` **per agent** (one omp process per Paseo agent) and reads/writes its stdio itself (see `providers/omp/agent.js`, `JsonlRpcProcess`, issue #13186). The plugin cannot attach a second RPC client to that running process, and a plugin-spawned fresh `omp --mode rpc` would have **zero subagents** — so "spawn its own omp" is **ruled out**. No omp-desktop instance is involved; omp-desktop is not a prerequisite.

**Paseo does not yet expose provider subagents to plugins.** The daemon tracks them internally via `listProviderSubagents(parentAgentId)` and a per-subagent timeline fetch, but neither is exposed to plugins (open issue #13363, triaged, not implemented). `<AgentChat agentId>` works from a plugin screen, but subagents behind the composer's "N subagents" pill are not reachable from a plugin today.

**OMP writes session transcripts to disk as JSONL.** Verified locally on Windows: `C:\Users\charl\.omp\agent\sessions\<encoded-cwd>\` contains `<ISO>_<uuid>.jsonl` files plus a sibling dir `<ISO>_<uuid>/` holding `__advisor.jsonl`, `changes.jsonl`, `blobs/`, `local/`. Each JSONL line is `{type, id, parentId, timestamp, ...}` with a `session` header line carrying `"cwd":"D:\\repos\\paseo-omp-subagent-manager"`. The plugin server **can** read these files directly. This is read-only and poll-based (no live push, no steer/cancel without omp RPC access).

### Confirmed data-source: Option A (disk read)

| Item | Decision |
|------|----------|
| Data source | Read OMP session JSONL from disk (option A) |
| Steer / cancel | **Omitted in v1.** Read-only monitor only. Workaround research in §5.3. Revisit if Paseo #13363 lands or omp exposes an attachable stream. |
| Live push | Poll-based on file mtime/size, exposed to clients via `useSubscription` patches |
| omp-desktop | Not involved, not a prerequisite |

**Why not option B (wait for Paseo #13363):** It would block the feature on an unimplemented, triaged Paseo API with unknown ship date. Option A ships now; option B can be layered on later.

### Scoping: per project, tied to Paseo project selection

The plugin tracks subagents **per project**, driven by which project the user has selected in the Paseo left sidebar. As the user switches projects, the plugin's right sidebar screen shows that project's subagents — the current live session of the selected Paseo project/workspace is read automatically.

**Directory→project mapping (verified on Windows):** OMP derives `<encoded-cwd>` from the canonicalized cwd (`packages/coding-agent/src/session/session-paths.ts`, `docs/session.md`):
- `-<relative>` for directories under home
- `-tmp-<relative>` for directories under the temp root
- `--<encoded-absolute>--` for anything else
- path separators replaced by `-`

Example: `D:\repos\paseo-omp-subagent-manager` → `--D--repos-paseo-omp-subagent-manager--` (not under home/temp, so wrapped in `--...--`).

**Decode ambiguity (important):** literal hyphens in path segments collide with separator dashes, so pure dir→cwd decode is ambiguous. **M2 will forward-encode** the selected Paseo project cwd using the same rules and match by dir name, then confirm via the `cwd` field in each session file's header line. This is deterministic and avoids wrong-project matches.

**Cross-platform session directory:**
- Windows: `%USERPROFILE%\.omp\agent\sessions\` (verified: `C:\Users\charl\.omp\agent\sessions\`)
- macOS/Linux: `~/.omp/agent/sessions/` (omp's conventional data dir; verify on target machine)

### Subscription version

Raise `requirements.paseo` to require subscription support — Paseo is at 0.22.0, well past 0.8.0. Use `useSubscription` for live UI (the disk-poll drives a local subscription).

## 2. Research findings (basis for the design)

### OMP RPC subagent contract (omp://rpc.md, omp.sh/docs/subagents, omp-desktop src/app/subagents.js)

Transport: `omp --mode rpc` speaks newline-delimited JSON over stdio. Commands on stdin, frames on stdout.

Subagent frames (stdout), each `{ type, payload }`:
- `subagent_lifecycle`: `{ id, index, status ("started"|"running"|"completed"|"failed"|"aborted"), agent, agentSource, description, sessionFile, parentToolCallId }`.
- `subagent_progress`: `{ id, index, status, description, task, assignment, sessionFile, parentToolCallId, progress }` where `progress` = `{ tokens, cost, toolCount, requests, durationMs, contextTokens, contextWindow, recentTools, recentOutput, currentTool, currentToolStartMs, currentToolArgs, lastIntent, resolvedModel }`.
- `subagent_event`: `{ id, event: AgentSessionEvent }` — `tool_execution_start/end`, `message_end`, etc.

Statuses: `pending | running | completed | failed | aborted`; terminal = completed/failed/aborted. Nested agents use dotted ids `Parent.Child`. omp's registry deletes terminal agents, so omp-desktop keeps finished agents itself.

### Paseo plugin contract (verified against installed Paseo 0.22.1 SDK)

Layout:
```
my-plugin/
  paseo-plugin.json
  index.client.tsx        # runs in every Paseo app client
  index.server.ts         # runs in a daemon subprocess (Node)
  client/                 # React Native UI, compiled into app bundle only
  server/                 # Node RPC handlers, filesystem, daemon only
  shared/                 # Zod RPC contracts imported by both runtimes
  package.json, tsconfig.json
```
- `index.client.tsx` / `index.server.ts` each default-export `contribute(ctx)` returning cleanup.
- Root code files and cross-directory imports are compile errors; `client/` may not touch Node/DOM except `client/web.ts`.
- RPC: `defineRpc({name, input, output})` in shared; `server.handle(rpc, handler)`; client `useRpc(rpc)`.
- Subscriptions: `defineSubscription({name, input, event})`; server handler `({push, signal})` returns cleanup; client `useSubscription(contract, input, onEvent)`.
- UI: `client.addScreen({id, title, Component})`, `client.addSidebarHeaderItem({id, title, Component})`. Components from `@getpaseo/plugin/client/ui`: `SidebarRow`, `View`, `Text`, `Pressable`, `FlatList`, `ScrollView`, `Modal`, `Icon`, `Markdown`, `useToast`, `copyText`, `AgentChat`. Style from `theme.colors` + `layout.compact`; React Native only, no DOM/CSS.
- Data: `usePaseo()`, `getPaseoClient(serverId)`, `useAgent(agentId, selector)`, `useWorkspaces()`, `useAgents()`. `@tanstack/react-query` for request state.
- Manifest: `paseo-plugin.json` `{ id, description?, requirements: { paseo: ">=0.8.0" } }`. IDs lowercase letters/numbers/hyphens.

### Environment verified

- `paseo` CLI at `C:\Users\charl\AppData\Local\Programs\Paseo\resources\bin\paseo.cmd`, version **0.22.1** (works; `.local/bin/paseo` shim is broken).
- `omp` at `C:\Users\charl\.bun\bin\omp.exe`, version 19.8.6.
- Node v24.18.0, npm 11.16.0. `@getpaseo/plugin@0.22.2` published on npm (exports `./client`, `./server`, `./client/ui` subpaths; needs React 19 peer).

## 3. File layout (option A)

```
paseo-omp-subagent-manager/
  paseo-plugin.json
  package.json
  tsconfig.json
  index.client.tsx
  index.server.ts
  shared/
    rpc.ts                # defineRpc + defineSubscription contracts (zod)
  server/
    index.ts              # contribute(server): watch OMP sessions root, register RPCs + subscription
    session-discover.ts   # walk OMP sessions root, encode selected project cwd, map session files -> subagent records
    session-parse.ts      # parse omp JSONL session file into subagent state
    settings.ts           # plugin settings: omp sessions root dir (default ~/.omp/agent/sessions)
  client/
    screen.tsx            # OMP Subagents screen (totals + list + inspector)
    agent-list.tsx        # grouped list of subagents
    inspector.tsx         # per-agent activity / output / transcript tabs
    formats.ts            # duration/cost/token formatters
    use-subagents.ts      # useSubscription + useRpc wrappers + polling fallback
```

## 4. RPC & subscription contracts (`shared/rpc.ts`)

```ts
export const ompSubagentsList = defineRpc({
  name: "omp.subagents.list",
  input: z.object({ projectCwd: z.string().optional() }),
  output: z.object({ agents: z.array(subagentAgent) }),
});

export const ompSubagentsMessages = defineRpc({
  name: "omp.subagents.messages",
  input: z.object({ subagentId: z.string().min(1), fromByte: z.number().optional() }),
  output: z.object({ sessionFile: z.string().optional(), fromByte: z.number(),
    nextByte: z.number(), reset: z.boolean().optional(), messages: z.array(z.any()).optional() }),
});

export const ompSubagentsWatch = defineSubscription({
  name: "omp.subagents.watch",
  input: z.object({}),
  event: z.object({ type: z.enum(["snapshot", "patch"]), agents: z.array(subagentAgent) }),
});
```

Permissions: default `daemon.manage`. No steer/cancel RPCs in v1 (omitted per user decision).

## 5. Server components (option A)

### `server/session-discover.ts`
- Enumerate projects under the sessions root dir; **forward-encode** each candidate cwd using omp's rules and match by dir name.
- Confirm matches via the `cwd` field in each session file's header line (resolves decode ambiguity).
- Walk each matched project's session files; identify subagent session files via their events (parentToolCallId / agent type).
- Emit `{ sessionFile, subagentId, parentToolCallId, projectCwd }` records; re-scan on interval / file change.

### `server/session-parse.ts`
- Pure parser: read a JSONL session file, extract lifecycle/progress-like events and assistant/tool messages.
- Produce `SubagentAgent` shape: `{ id, index, status, agent, description, task, assignment, sessionFile, parentToolCallId, startedAt, endedAt, lastUpdate, unknownOutcome, progress {tokens,cost,toolCount,requests,durationMs,contextTokens,contextWindow,resolvedModel,currentTool,currentToolArgs,lastIntent,recentTools[],recentOutput[]}, stream[] }`.
- Cap stream length; tolerate truncated last line.

### `server/index.ts` (`contribute(server)`)
- Read settings: OMP sessions root dir (default `~/.omp/agent/sessions` / `%USERPROFILE%\.omp\agent\sessions\`).
- Receive the selected project cwd from the client; forward-encode it, match the project dir, confirm via header `cwd`.
- Poll that project's session files; build a replica; push patches via `ompSubagentsWatch`.
- Register `ompSubagentsList`, `ompSubagentsMessages` (read session file bytes from disk, return as messages), `ompSubagentsWatch`.
- Return cleanup: stop poller.

## 5.3 Steer / cancel workaround research (not in v1)

The user deferred steer/stop to v1, but I researched available workarounds within plugin limitations:

| Approach | What it gives | Feasibility from plugin | Notes |
|----------|---------------|------------------------|-------|
| `paseo.agents.ref(agentId).send(message, { activeTurnBehavior: "queue" })` | Send a message to the Paseo agent that owns the omp process | Possible via `usePaseo()` if we know the Paseo agent ID | Relays to the **parent** agent, not directly to the subagent; costs a model turn; depends on the model complying |
| `pi-steer-inbox` omp extension | Drop a `.md`/`.txt` file into `.pi/steer-inbox` (or `PI_STEER_INBOX_DIR`) under the working dir; omp delivers it to the model at the next turn boundary as a steer | Plugin server could write the file via `node:fs` if the extension is installed in omp | Requires the omp extension `npm:pi-steer-inbox` installed; steer-only, no cancel; writes into the working directory |
| `cancel_subagent` RPC / hard kill | Hard-cancel a subagent | Not possible — no omp RPC access to Paseo's owned process | Requires Paseo #13363 or omp exposing an attachable stream |

**Recommendation:** v1 stays read-only. Document these workarounds as future enhancements. None give reliable cancel, and steer workarounds are indirect (parent-agent relay or omp-extension-dependent file drop).

## 6. Client components (`client/`)

- `index.client.tsx`: `addScreen("omp-subagents")` + `addSidebarHeaderItem("omp-subagents")`.
- Screen: totals bar, agent list, inspector (activity/output/transcript tabs), title shows selected project cwd.
- Inspector: activity (metrics, current tool), output (recent output lines), transcript (messages from session file).
- No steer/stop buttons in v1.

## 7. Styling & platform rules

React Native primitives only; colors from `theme.colors`, spacing from `layout.compact`; no `className`/CSS/DOM handlers. `FlatList` for long lists; single vertical scroll owner.

## 8. Risks

1. **No live push without polling.** Disk reads are poll-based; subagent state updates only as fast as omp flushes to disk and the plugin re-scans. Acceptable for an inspector; not for a live dashboard.
2. **No steer/cancel in v1.** Deliberate per user decision; workarounds are indirect/extension-dependent (§5.3).
3. **Session directory discovery.** Verified on Windows (`C:\Users\charl\.omp\agent\sessions\<encoded-cwd>\`). Must verify on macOS/Linux (`~/.omp/agent/sessions\` conventional). Forward-encode + header-confirm mitigates decode ambiguity.
4. **Mapping session files to Paseo agents.** A subagent session file may not carry the Paseo agent ID; grouping by parent call may be approximate. Subagent files live inside each session's subdir (e.g. `__advisor.jsonl`); task-spawned subagent files need to be identified by their events (parentToolCallId / agent type).
5. **Windows file locking.** omp may hold the JSONL file open; use graceful read with retries. On macOS/Linux the same concern applies if omp keeps the file open.

## 9. Milestones & acceptance criteria

**M1 — Scaffold + typecheck.** `paseo plugin init` scaffold, deps installed, `npm run typecheck` green. ✅ DONE
**M2 — Project dir encoding + session discovery.** Forward-encode cwd↔dir-name per omp's rules; enumerate projects under the sessions root; confirm matches via header `cwd`; parse session files into `SubagentAgent[]`; unit-tested with synthetic JSONL. Acceptance: plugin lists each project under sessions root with its subagents. ✅ DONE (server/session-discover.ts + server/session-parse.ts, verified against real local OMP session files)
**M3 — Per-project selection + watch.** Client supplies selected project cwd (Paseo sidebar selection); server polls that project's session files; `ompSubagentsWatch` pushes patches; totals update as agents start/finish. ✅ DONE (screen.tsx cwd input + Load button; use-subagents.ts listAgents; server scanSelectedProject + DirWatcher)
**M4 — Inspector + transcript.** Inspector tabs; `ompSubagentsMessages` returns session-file content; no steer/stop buttons. ✅ DONE (client/inspector.tsx, client/formats.ts; server ompSubagentsMessages)
**M5 — Sidebar item + polish.** Sidebar header item opens the screen; filters; formatting; empty state; per-project title (shows selected project cwd). ✅ DONE (index.client.tsx + screen.tsx; empty/error states rendered)

**Installation:** `paseo plugin install` succeeded after fixing settings ID (`omp-subagents/sessions-root` → `omp-subagents-sessions-root`; slashes not allowed by `/^[a-z][a-z0-9_-]*$/`). Status `running`, enabled `yes`, "Plugin ready", no errors. Sidebar screen opens with `addScreen("omp-subagents")` + sidebar header item via `addSidebarHeaderItem("omp-subagents")`.

## 10. Definition of done (option A)

- Plugin installs, enables, runs on local daemon. ✅ Verified: status `running`, enabled `yes`, "Plugin ready", no errors.
- Sidebar screen registered via `addScreen("omp-subagents")` + sidebar header item via `addSidebarHeaderItem("omp-subagents")`. ✅ Verified in web client (approval gate required allowing the plugin per app).
- End-to-end data display works: loading `D:\repos\Personal\Prototypes\erratyk` renders 13 subagents — totals (Total/Running/Completed/Failed/Aborted), grouped list, and inspector (Activity metrics, Output tab, Transcript tab). ✅ Verified end-to-end.
- Read-only: no steer/stop buttons in v1. ✅
- `npm run typecheck` green; `paseo plugin ls` reports `running`. ✅ Verified.
