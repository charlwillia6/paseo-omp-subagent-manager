# Changelog

## 0.1.0

- Right-side workspace panel (beside Files/Changes) scoped to the selected workspace via `useWorkspace`; auto-loads subagents for the workspace directory — no cwd input.
- Grouped Running / terminal list; coordinator-given names as row titles with `task <hash>` underneath.
- Inspector with full field catalog: name, assignment, solution space, parent session, model, metrics, times; Activity / Output / Transcript tabs.
- Live updates via a disk poller over `~/.omp/agent/sessions`.
- Read-only v1 (steer/stop deferred).

## Unreleased

- Workspace scoping: workspaces sharing a project directory share one OMP session bucket, so the panel now gates on the workspace's earliest agent — no agent means the empty state ("No subagents have been spawned for this workspace.") with no scan, and with an agent only subagents started at/after its creation are shown (`since` on list/watch). Watch patches group by `(cwd, since)` so same-directory workspaces never share a filtered scan.
- Loading: the watch subscription carries the workspace `projectCwd` and scans by that input, so switching workspaces rescopes instead of showing stale data; nested session subdirs are watched so streaming transcripts update live. Watcher first scan is deferred to the poll interval (a synchronous scan stacked full rescans per accumulated listener and timed out RPCs). Polls now use one shared change listener (one scan per distinct cwd per poll, regardless of subscription count) and the watcher stops when the last subscription disposes. Watcher dirs are the union of active subscriptions' session dirs and replicas are kept per workspace, so a second workspace's poll no longer overwrites the first's watched state or transcripts.
- Stats: color-coded filter chips (Running / Completed / Failed / Aborted) that filter the list below; `Total: N` moved to the group-header line, right-aligned and clickable to show all.
- Inspector: rows expand in place and grow to fit content (the panel's single outer ScrollView is the only scroll container — nested ScrollView/FlatList scrolls fought on mobile); Activity / Output / Transcript tabs; Transcript fetches the full transcript by byte-offset pagination and the copy button was removed. Row meta now shows the tool-count badge in muted text and the status label in its status color; Activity metrics use a column layout so labels no longer overlap values. Transcript fetch no longer aborts when a live patch re-renders the inspector mid-fetch.
