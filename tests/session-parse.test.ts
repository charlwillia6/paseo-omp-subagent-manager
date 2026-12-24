import { test } from "node:test";
import assert from "node:assert";
import { parseSession, extractText } from "../server/session-parse.ts";

const NOW = Date.now();

function jsonl(...records: Record<string, unknown>[]): string {
  return records.map((r) => JSON.stringify(r)).join("\n");
}

function header(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: "session",
    version: 3,
    id: "sub-uuid",
    timestamp: "2026-12-23T10:00:00.000Z",
    cwd: "D:/repos/erratyk",
    parentSession: "D:/sessions/2026-12-23T10-00-00-000Z_parent.jsonl",
    forkTrigger: "task",
    ...overrides,
  };
}

function message(role: string, content: unknown[], timestamp?: number): Record<string, unknown> {
  return { type: "message", message: { role, content }, ...(timestamp !== undefined ? { timestamp } : {}) };
}

test("parseSession: subagent detection via forkTrigger/parentSession", () => {
  const text = jsonl(header(), message("user", [{ type: "text", text: "Do the thing" }], NOW - 200_000));
  const parsed = parseSession(text, { sessionFile: "/x/ResearchFoo.jsonl", mtimeMs: NOW });
  assert.equal(parsed.isSubagent, true);
  assert.equal(parsed.sessionId, "sub-uuid");
  assert.equal(parsed.projectCwd, "D:/repos/erratyk");
  assert.equal(parsed.agent.name, "ResearchFoo");
  assert.equal(parsed.agent.task, "Do the thing");
  // startedAt falls back to the header timestamp when entries carry
  // no earlier timestamp (needed for the workspace since filter).
  assert.equal(
    parsed.agent.startedAt,
    Date.parse("2026-12-23T10:00:00.000Z"),
  );
});

test("parseSession: non-subagent parent session", () => {
  const text = jsonl(header({ parentSession: undefined, forkTrigger: undefined }));
  const parsed = parseSession(text, { sessionFile: "/x/2026-12-23T10-00-00-000Z_parent.jsonl", mtimeMs: NOW });
  assert.equal(parsed.isSubagent, false);
  assert.equal(parsed.agent.name, undefined);
});

test("parseSession: name falls back to model_change subagent role", () => {
  const text = jsonl(
    header({ parentSession: undefined, forkTrigger: "task" }),
    { type: "model_change", model: "m1", role: "subagent:CoordinatorName" },
  );
  const parsed = parseSession(text, { sessionFile: "/x/2026-12-23T10-00-00-000Z_parent.jsonl", mtimeMs: NOW });
  assert.equal(parsed.agent.name, "CoordinatorName");
  assert.equal(parsed.agent.progress?.resolvedModel, "m1");
});

test("parseSession: progress counts tools, requests, tokens, cost; recentOutput newest-first", () => {
  const text = jsonl(
    header(),
    message("user", [{ type: "text", text: "go" }], NOW - 200_000),
    message("assistant", [{ type: "toolCall", name: "read", text: "reading" }], NOW - 190_000),
    message("toolResult", [{ type: "text", text: "first result" }], NOW - 180_000),
    message("assistant", [{ type: "toolCall", name: "write", text: "writing" }], NOW - 170_000),
    message("toolResult", [{ type: "text", text: "second result" }], NOW - 160_000),
    { type: "model_usage", usage: { totalTokens: 42, cost: { total: 1.5 } }, timestamp: NOW - 150_000 },
  );
  const parsed = parseSession(text, { sessionFile: "/x/ResearchFoo.jsonl", mtimeMs: NOW });
  assert.equal(parsed.agent.progress?.toolCount, 2);
  assert.equal(parsed.agent.progress?.requests, 2);
  assert.equal(parsed.agent.progress?.tokens, 42);
  assert.equal(parsed.agent.progress?.cost, 1.5);
  assert.deepEqual(parsed.agent.progress?.recentOutput, ["second result", "first result"]);
  assert.equal(parsed.agent.status, "running");
});

test("parseSession: stale file infers completed + endedAt", () => {
  const text = jsonl(header(), message("user", [{ type: "text", text: "go" }], NOW - 200_000));
  const parsed = parseSession(text, { sessionFile: "/x/ResearchFoo.jsonl", mtimeMs: NOW - 200_000 });
  assert.equal(parsed.agent.status, "completed");
  assert.equal(parsed.agent.endedAt, NOW - 200_000);
});

test("parseSession: non-finite model_usage values are ignored", () => {
  const text = jsonl(
    header(),
    { type: "model_usage", usage: { totalTokens: "abc", cost: { total: Number.NaN } }, timestamp: NOW },
  );
  const parsed = parseSession(text, { sessionFile: "/x/ResearchFoo.jsonl", mtimeMs: NOW });
  assert.equal(parsed.agent.progress?.tokens, 0);
  assert.equal(parsed.agent.progress?.cost, 0);
});

test("parseSession: stream capped at 200 entries", () => {
  const records: Record<string, unknown>[] = [header()];
  for (let i = 0; i < 250; i++) {
    records.push(message("assistant", [{ type: "text", text: `entry ${i}` }], NOW - 1000 + i));
  }
  const parsed = parseSession(jsonl(...records), { sessionFile: "/x/ResearchFoo.jsonl", mtimeMs: NOW });
  assert.equal(parsed.agent.stream?.length, 200);
  assert.equal((parsed.agent.stream?.[199] as Record<string, unknown>).text, "entry 249");
});

test("parseSession: malformed lines skipped; no header falls back to sessionFile", () => {
  const text = `not json\n${JSON.stringify(header({ id: undefined }))}\n{broken`;
  const parsed = parseSession(text, { sessionFile: "/x/2026-12-23T10-00-00-000Z_parent.jsonl", mtimeMs: NOW });
  assert.equal(parsed.sessionId, "/x/2026-12-23T10-00-00-000Z_parent.jsonl");
  assert.equal(parsed.agent.status, "running");
});

test("parseSession: parentToolCallId extracts UUID from parentSession path", () => {
  const text = jsonl(header({ parentSession: "D:/s/2026-12-23T10-00-00-000Z_12345678-1234-1234-1234-123456789abc.jsonl" }));
  const parsed = parseSession(text, { sessionFile: "/x/ResearchFoo.jsonl", mtimeMs: NOW });
  assert.equal(parsed.agent.parentToolCallId, "12345678-1234-1234-1234-123456789abc");
});

test("extractText: joins text blocks; non-array returns undefined", () => {
  assert.equal(extractText([{ type: "text", text: "a" }, { type: "text", text: "b" }]), "ab");
  assert.equal(extractText([{ type: "toolCall", name: "read" }]), undefined);
  assert.equal(extractText("plain"), undefined);
  assert.equal(extractText(undefined), undefined);
});
