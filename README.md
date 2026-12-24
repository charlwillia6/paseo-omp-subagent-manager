# OMP Subagents

A Paseo plugin that shows the OMP subagents spawned for the selected workspace — the child omp sessions created by a coordinator's `task` tool calls — in a right-side tab beside Files and Changes.

## What it does

- Scopes to the selected workspace: reads the workspace directory via `useWorkspace` and auto-loads its subagents. No user-entered cwd.
- Groups subagents into Running and Completed / Failed / Aborted.
- Row title is the coordinator-given name (e.g. `ResearchGeoApis`); the `task <hash>` short id shows underneath.
- Clicking a row opens an inspector with the full field catalog: name, assignment, solution space (from the parent's `task` call), parent session, model, tokens/cost/tool count, and started/ended/last-update times, plus Activity / Output / Transcript tabs.
- Live updates: a disk poller re-scans session transcripts and pushes snapshots to the panel.

Read-only v1: subagents are observed from disk only. Steer/stop are deferred (OMP exposes no per-subagent control API; see below).

## How it works

The daemon-side handler scans `~/.omp/agent/sessions` (configurable root), forward-encodes the workspace directory to find that project's session dir, confirms via each session header's `cwd`, and parses subagent transcripts (`forkTrigger: "task"` / `parentSession`). Names come from the transcript filename (e.g. `ResearchGeoApis.jsonl`) or the `model_change` `role: "subagent:<name>"`; `solutionSpace` and the task text come from the parent session's `task` tool call. Payloads are capped (derived transcript entries only, last 10 stream entries, 5 recent-output lines) so large transcripts do not overflow the daemon RPC serializer.

## Requirements

- Paseo `>= 0.22.0` (daemon and app).
- omp with session JSONL format v3 — observed in omp v19.4.10–19.8.12 (`~/.omp/agent/sessions`).
- Subagents are only visible for workspaces whose omp sessions were recorded on disk.

## Install

```bash
paseo plugin install github:charlwillia6/paseo-omp-subagent-manager --ref main
```

Or install from a local folder (development):

```bash
paseo plugin install /absolute/path/to/omp-subagents
paseo plugin reload omp-subagents
```

## Limits

- Read-only: no steer, stop, or retry of subagents. omp runs subagents as in-process tasks with no per-subagent control API; per-subagent control would need an omp hook bridge.
- Join key is the workspace `directory` (cwd); transcripts do not record the Paseo agent id.
- Status inference is heuristic: a recently-modified transcript is treated as running, an idle one as completed.

## Development

```bash
npm run typecheck
paseo plugin reload omp-subagents
```

## License

MIT — free to use, copy, modify, and distribute. See [LICENSE](LICENSE).
