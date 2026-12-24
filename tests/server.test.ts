import { test, before, after } from "node:test";
import assert from "node:assert";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import contribute from "../server/index.ts";

// Handlers captured in registration order: list, messages, watch.
type Handler = (input: any, context?: any) => Promise<any>;
const handlers: Handler[] = [];
const mockServer = {
  handle: (_contract: unknown, handler: Handler) => {
    handlers.push(handler);
  },
};

const savedEnv: Record<string, string | undefined> = {};
let tmpHome: string;
let sessionsRoot: string;
let parentUuid: string;

function writeJsonl(file: string, records: Record<string, unknown>[]): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, records.map((r) => JSON.stringify(r)).join("\n") + "\n");
}

before(() => {
  for (const key of ["HOME", "USERPROFILE", "TMPDIR", "TEMP"]) {
    savedEnv[key] = process.env[key];
  }
  tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "omp-server-test-"));
  process.env.HOME = tmpHome;
  process.env.USERPROFILE = tmpHome;
  process.env.TMPDIR = tmpHome;
  sessionsRoot = path.join(tmpHome, ".omp", "agent", "sessions");

  // Workspace A: D:/repos/erratyk
  const erratykDir = path.join(sessionsRoot, "--D--repos--erratyk--");
  parentUuid = "0123456789abcdef";
  const parentPath = path.join(erratykDir, `2026-12-23T10-00-00-000Z_${parentUuid}.jsonl`);
  writeJsonl(parentPath, [
    { type: "session", version: 3, id: "parent-uuid", timestamp: "2026-12-23T10:00:00.000Z", cwd: "D:/repos/erratyk" },
    {
      type: "message",
      message: {
        role: "assistant",
        content: [
          {
            type: "toolCall",
            name: "task",
            arguments: {
              tasks: [
                { name: "ResearchFoo", task: "Do the thing", solutionSpace: "one fix" },
              ],
            },
          },
        ],
      },
    },
  ]);
  writeJsonl(path.join(erratykDir, `2026-12-23T10-00-00-000Z_${parentUuid}`, "ResearchFoo.jsonl"), [
    {
      type: "session",
      version: 3,
      id: "sub-uuid",
      timestamp: "2026-12-23T10:00:00.000Z",
      cwd: "D:/repos/erratyk",
      parentSession: parentPath,
      forkTrigger: "task",
    },
    { type: "message", message: { role: "user", content: [{ type: "text", text: "Do the thing" }] } },
    {
      type: "message",
      message: {
        role: "assistant",
        content: [{ type: "toolCall", name: "read", text: "reading" }],
      },
    },
    { type: "message", message: { role: "toolResult", content: [{ type: "text", text: "file contents" }] } },
  ]);

  // Workspace C: D:/repos/big — one subagent with 150 message entries,
  // to exercise byte-offset pagination past the 100-entry page cap.
  const bigDir = path.join(sessionsRoot, "--D--repos--big--");
  const bigParentUuid = "abcdef0123456789";
  const bigRecords: Record<string, unknown>[] = [
    {
      type: "session",
      version: 3,
      id: "big-uuid",
      timestamp: "2026-12-23T12-00-00.000Z",
      cwd: "D:/repos/big",
      parentSession: path.join(bigDir, `2026-12-23T12-00-00-000Z_${bigParentUuid}.jsonl`),
      forkTrigger: "task",
    },
  ];
  for (let i = 0; i < 150; i++) {
    bigRecords.push({
      type: "message",
      message: { role: "user", content: [{ type: "text", text: `entry ${i}` }] },
    });
  }
  writeJsonl(path.join(bigDir, `2026-12-23T12-00-00-000Z_${bigParentUuid}`, "BigTranscript.jsonl"), bigRecords);

  // Workspace B: D:/repos/other
  const otherDir = path.join(sessionsRoot, "--D--repos--other--");
  const otherParentUuid = "fedcba9876543210";
  writeJsonl(path.join(otherDir, `2026-12-23T11-00-00-000Z_${otherParentUuid}`, "OtherAgent.jsonl"), [
    {
      type: "session",
      version: 3,
      id: "other-uuid",
      timestamp: "2026-12-23T11:00:00.000Z",
      cwd: "D:/repos/other",
      parentSession: path.join(otherDir, `2026-12-23T11-00-00-000Z_${otherParentUuid}.jsonl`),
      forkTrigger: "task",
    },
    { type: "message", message: { role: "user", content: [{ type: "text", text: "Other task" }] } },
  ]);

  contribute(mockServer as never);
});

after(async () => {
  for (const key of Object.keys(savedEnv)) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key]!;
  }
  fs.rmSync(tmpHome, { recursive: true, force: true });
});

test("list: returns subagents for the workspace cwd, enriched from parent task", async () => {
  const result = await handlers[0]({ projectCwd: "D:/repos/erratyk" });
  assert.equal(result.agents.length, 1);
  assert.equal(result.agents[0].id, "sub-uuid");
  assert.equal(result.agents[0].name, "ResearchFoo");
  assert.equal(result.agents[0].solutionSpace, "one fix");
  assert.equal(result.agents[0].task, "Do the thing");
});

test("list: unknown cwd returns empty agents", async () => {
  const result = await handlers[0]({ projectCwd: "D:/repos/nowhere" });
  assert.deepEqual(result.agents, []);
});

test("list: since excludes subagents started before the workspace's agent", async () => {
  // ResearchFoo's header starts 2026-12-23T10:00:00Z. A since one
  // second later drops it; a since at the exact start keeps it.
  const dropped = await handlers[0]({
    projectCwd: "D:/repos/erratyk",
    since: Date.parse("2026-12-23T10:00:01.000Z"),
  });
  assert.deepEqual(dropped.agents, []);
  const kept = await handlers[0]({
    projectCwd: "D:/repos/erratyk",
    since: Date.parse("2026-12-23T10:00:00.000Z"),
  });
  assert.equal(kept.agents.length, 1);
  assert.equal(kept.agents[0].id, "sub-uuid");
});

test("watch: since filters the initial snapshot", async () => {
  const pushes: any[] = [];
  const cleanup = await handlers[2](
    {
      projectCwd: "D:/repos/erratyk",
      since: Date.parse("2026-12-23T10:00:01.000Z"),
    },
    { push: (event: any) => pushes.push(event), signal: { aborted: false } },
  );
  assert.equal(pushes[0].type, "snapshot");
  assert.deepEqual(pushes[0].agents, []);
  cleanup();
});

test("messages: pages by byte offset; negative offset clamps to 0", async () => {
  // Populate the replica unfiltered (the watch-since test left it filtered).
  await handlers[0]({ projectCwd: "D:/repos/erratyk" });
  const first = await handlers[1]({ subagentId: "sub-uuid", fromByte: 0 });
  assert.ok(first.messages.length > 0);
  assert.equal(first.messages[0].role, "user");
  assert.ok(first.nextByte > 0);
  const second = await handlers[1]({ subagentId: "sub-uuid", fromByte: first.nextByte });
  assert.deepEqual(second.messages, []);
  const negative = await handlers[1]({ subagentId: "sub-uuid", fromByte: -5 });
  assert.equal(negative.fromByte, 0);
  assert.ok(negative.messages.length > 0);
  const unknown = await handlers[1]({ subagentId: "nope", fromByte: 0 });
  assert.deepEqual(unknown.messages, []);
});

test("messages: pagination past 100 entries preserves all 150 in order", async () => {
  const listed = await handlers[0]({ projectCwd: "D:/repos/big" });
  assert.equal(listed.agents.length, 1);
  const id = listed.agents[0].id;
  const page1 = await handlers[1]({ subagentId: id, fromByte: 0 });
  assert.equal(page1.messages.length, 100);
  assert.ok(page1.nextByte > 0);
  const page2 = await handlers[1]({ subagentId: id, fromByte: page1.nextByte });
  assert.equal(page2.messages.length, 50);
  const all = [...page1.messages, ...page2.messages];
  assert.equal(all.length, 150);
  for (let i = 0; i < 150; i++) {
    assert.equal(all[i].text, `entry ${i}`, `entry ${i} out of order`);
  }
});

test("messages: per-cwd replica survives listing another workspace", async () => {
  await handlers[0]({ projectCwd: "D:/repos/other" });
  await handlers[0]({ projectCwd: "D:/repos/erratyk" });
  const result = await handlers[1]({ subagentId: "other-uuid", fromByte: 0 });
  assert.ok(result.messages.length > 0);
});

test("watch: initial snapshot, live patch on file change, dispose + resubscribe", async () => {
  const pushes: any[] = [];
  const push = (event: any) => {
    pushes.push(event);
  };
  const cleanup = await handlers[2](
    { projectCwd: "D:/repos/erratyk" },
    { push, signal: { aborted: false } },
  );
  assert.equal(pushes[0].type, "snapshot");
  assert.equal(pushes[0].agents.length, 1);

  // Append a line to the subagent transcript — the 2s poller should patch.
  // Exception to no-real-timers: DirWatcher polls on a real setInterval
  // with no injectable clock, so the test must wait for the real poll
  // cycle; it awaits the patch event itself, not a guessed duration.
  const subFile = path.join(
    sessionsRoot,
    "--D--repos--erratyk--",
    `2026-12-23T10-00-00-000Z_${parentUuid}`,
    "ResearchFoo.jsonl",
  );
  fs.appendFileSync(
    subFile,
    JSON.stringify({ type: "message", message: { role: "assistant", content: [{ type: "text", text: "done" }] } }) + "\n",
  );
  const deadline = Date.now() + 5000;
  while (pushes.length < 2 && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 250));
  }
  assert.equal(pushes[1].type, "patch");
  assert.equal(pushes[1].agents.length, 1);

  cleanup();
  // Resubscribe after dispose: watcher must restart and snapshot again.
  const pushes2: any[] = [];
  await handlers[2](
    { projectCwd: "D:/repos/erratyk" },
    { push: (event: any) => pushes2.push(event), signal: { aborted: false } },
  );
  assert.equal(pushes2[0].type, "snapshot");
  assert.equal(pushes2[0].agents.length, 1);
});
