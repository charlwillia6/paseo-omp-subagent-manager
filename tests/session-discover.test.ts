import { test, before, after } from "node:test";
import assert from "node:assert";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  encodeProjectDir,
  listProjects,
  listSessionFiles,
  readSessionHeader,
  sessionSubdirs,
} from "../server/session-discover.ts";

const savedEnv: Record<string, string | undefined> = {};
let tmpRoot: string;

before(() => {
  for (const key of ["HOME", "USERPROFILE", "TMPDIR", "TEMP"]) {
    savedEnv[key] = process.env[key];
  }
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "omp-discover-test-"));
});

after(() => {
  for (const key of Object.keys(savedEnv)) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key]!;
  }
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

test("encodeProjectDir: absolute drive path", () => {
  process.env.HOME = "/home/charl";
  process.env.TMPDIR = "/tmp";
  // Drive colon + first slash collapse to "--"; later separators are single "-".
  assert.equal(encodeProjectDir("D:/repos/erratyk"), "--D--repos-erratyk--");
});

test("encodeProjectDir: backslash cwd normalizes the same", () => {
  process.env.HOME = "/home/charl";
  process.env.TMPDIR = "/tmp";
  assert.equal(encodeProjectDir("D:\\repos\\erratyk"), "--D--repos-erratyk--");
});

test("encodeProjectDir: home-relative branch", () => {
  process.env.HOME = "/home/charl";
  process.env.TMPDIR = "/tmp";
  assert.equal(encodeProjectDir("/home/charl/projects/foo"), "-projects-foo");
});

test("encodeProjectDir: home-relative branch with Windows-style HOME", () => {
  process.env.HOME = "C:\\Users\\charl";
  process.env.TMPDIR = "/tmp";
  assert.equal(encodeProjectDir("C:\\Users\\charl\\foo"), "-foo");
});

test("encodeProjectDir: tmp branch", () => {
  process.env.HOME = "/home/charl";
  process.env.TMPDIR = "/tmp";
  assert.equal(encodeProjectDir("/tmp/x"), "-tmp-x");
});

test("listProjects: enumerates dirs only; missing root returns []", () => {
  const root = path.join(tmpRoot, "sessions");
  fs.mkdirSync(path.join(root, "--D--repos--erratyk--"), { recursive: true });
  fs.mkdirSync(path.join(root, "--D--repos--other--"), { recursive: true });
  fs.writeFileSync(path.join(root, "stray.txt"), "x");
  const projects = listProjects(root);
  assert.equal(projects.length, 2);
  assert.ok(projects.every((p) => p.dir.startsWith(root)));
  assert.deepEqual(listProjects(path.join(tmpRoot, "missing")), []);
});

test("sessionSubdirs: only <ISO>_<uuid> dirs; missing dir returns []", () => {
  const dir = path.join(tmpRoot, "proj");
  fs.mkdirSync(path.join(dir, "2026-12-23T10-00-00-000Z_abc123"), { recursive: true });
  fs.mkdirSync(path.join(dir, "blobs"), { recursive: true });
  fs.writeFileSync(path.join(dir, "top.jsonl"), "{}");
  assert.deepEqual(sessionSubdirs(dir), [
    path.join(dir, "2026-12-23T10-00-00-000Z_abc123"),
  ]);
  assert.deepEqual(sessionSubdirs(path.join(tmpRoot, "missing")), []);
});

test("listSessionFiles: top-level + subdir .jsonl only; missing dir returns []", () => {
  const dir = path.join(tmpRoot, "proj2");
  const uuid = "0123456789abcdef";
  fs.mkdirSync(path.join(dir, `2026-12-23T10-00-00-000Z_${uuid}`), { recursive: true });
  fs.mkdirSync(path.join(dir, "blobs"), { recursive: true });
  fs.writeFileSync(path.join(dir, `2026-12-23T10-00-00-000Z_${uuid}.jsonl`), "{}");
  fs.writeFileSync(path.join(dir, `2026-12-23T10-00-00-000Z_${uuid}`, "ResearchFoo.jsonl"), "{}");
  fs.writeFileSync(path.join(dir, `2026-12-23T10-00-00-000Z_${uuid}`, "note.txt"), "{}");
  fs.writeFileSync(path.join(dir, "blobs", "hidden.jsonl"), "{}");
  const files = listSessionFiles(dir);
  assert.equal(files.length, 2);
  assert.ok(files.some((f) => f.path.endsWith("ResearchFoo.jsonl")));
  assert.ok(files.some((f) => f.path.endsWith(`2026-12-23T10-00-00-000Z_${uuid}.jsonl`)));
  assert.deepEqual(listSessionFiles(path.join(tmpRoot, "missing")), []);
});

test("readSessionHeader: skips title slot, finds session header", () => {
  const file = path.join(tmpRoot, "session.jsonl");
  fs.writeFileSync(
    file,
    [
      " ".repeat(40),
      JSON.stringify({
        type: "session",
        version: 3,
        id: "abc-uuid",
        timestamp: "2026-12-23T10:00:00.000Z",
        cwd: "D:/x",
      }),
    ].join("\n"),
  );
  assert.deepEqual(readSessionHeader(file), {
    type: "session",
    version: 3,
    id: "abc-uuid",
    timestamp: "2026-12-23T10:00:00.000Z",
    cwd: "D:/x",
  });
});

test("readSessionHeader: no header or missing file returns null", () => {
  const file = path.join(tmpRoot, "noheader.jsonl");
  fs.writeFileSync(file, JSON.stringify({ type: "message" }));
  assert.equal(readSessionHeader(file), null);
  assert.equal(readSessionHeader(path.join(tmpRoot, "missing.jsonl")), null);
});
