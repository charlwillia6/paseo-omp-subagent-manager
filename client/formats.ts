/**
 * Formatters for OMP subagent metrics (duration, cost, tokens, tools, requests).
 * Shared display logic between agent list and inspector.
 */

/** Format a duration in ms to a compact human string. */
export function formatDuration(ms: number | undefined | null): string {
  if (!ms && ms !== 0) return "—";
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h > 0) return `${h}h ${m}m ${s}s`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

/** Format a cost value (dollars) to a compact string. */
export function formatCost(cost: number | undefined | null): string {
  if (cost == null) return "—";
  if (cost === 0) return "$0.00";
  if (cost < 0.0001) return "<$0.0001";
  return `$${cost.toFixed(4)}`;
}

/** Format a token count. */
export function formatTokens(n: number | undefined | null): string {
  if (n == null) return "—";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(Math.round(n));
}

/** Short session id for display (last segment). */
export function shortId(id: string): string {
  return id.slice(-8);
}

/** Format a timestamp (ms) as a local date/time string. */
export function formatTime(ms: number | undefined | null): string {
  if (ms == null) return "—";
  return new Date(ms).toLocaleString();
}

/** Parent session display: UUID from a parentSession path, else the path tail. */
export function parentSessionLabel(parentSession: string | undefined): string {
  if (!parentSession) return "—";
  const m = parentSession.match(
    /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i,
  );
  return m ? m[1] : parentSession.split(/[\\/]/).pop() ?? parentSession;
}

/** Theme color token name for a subagent status. */
export function statusColor(status: string): string {
  switch (status) {
    case "running":
      return "accent";
    case "completed":
      return "statusSuccess";
    case "failed":
      return "statusDanger";
    case "aborted":
      return "foregroundMuted";
    default:
      return "foregroundMuted";
  }
}

export function statusLabel(status: string): string {
  switch (status) {
    case "running":
      return "Running";
    case "completed":
      return "Completed";
    case "failed":
      return "Failed";
    case "aborted":
      return "Aborted";
    default:
      return "Pending";
  }
}
