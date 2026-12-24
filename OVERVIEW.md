# OMP Subagents

## What it does

OMP Subagents shows the subagents spawned for the selected workspace in a right-side tab beside Files and Changes. A subagent is a child omp session created by a coordinator's `task` tool call. The panel lists them grouped into Running and Completed / Failed / Aborted, with filter chips for each group. Selecting a row opens an inspector showing the coordinator-given name, assignment, solution space, parent session, model, metrics, and times, plus Activity, Output, and Transcript tabs.

## How it works

The plugin reads OMP session transcripts from `~/.omp/agent/sessions` on the daemon host. It locates the session directory for the workspace's directory, then reads each subagent transcript to build the list. Subagents started before the workspace's earliest agent are excluded, since workspaces sharing a directory share one session bucket. The list updates live as transcripts change on disk.

## Setup

No settings, accounts, tokens, or external tools are needed. The plugin requires Paseo 0.22.0 or later and omp session JSONL format v3. Subagents are only visible for workspaces whose omp sessions were recorded on disk. Installation instructions are in the README.

## Data access and permissions

The plugin reads session files locally on the daemon host. It sends no prompts, tool results, or other data to agent providers, and it downloads and installs no software. It is read-only: it observes subagents from disk and does not steer, stop, or retry them. Status is inferred from transcript activity, so a recently modified transcript is treated as running and an idle one as completed.
