import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { beneath, mappedPath, matchRule, repositoryId } from "./project-paths.mjs";
import { makeView, translateHistory, viewFile } from "./history-paths.mjs";

const cli = fileURLToPath(new URL("./codexsync.mjs", import.meta.url));
const first = "019f0000-0000-7000-8000-000000000301";
const second = "019f0000-0000-7000-8000-000000000302";
const third = "019f0000-0000-7000-8000-000000000303";
const origin = "https://example.invalid/team/demo.git";
const read = file => JSON.parse(fs.readFileSync(file, "utf8"));
function write(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof data === "string" || Buffer.isBuffer(data) ? data : JSON.stringify(data));
}
const record = (type, payload) => JSON.stringify({ type, timestamp: "2026-01-01T00:00:00.000Z", payload }) + "\r\n";
const setting = cwd => record("event_msg", { type: "thread_settings_applied", thread_settings: { cwd, runtime_workspace_roots: [cwd] } });
const turn = (label, cwd) => record("event_msg", { type: "task_started", turn_id: label })
  + (cwd ? setting(cwd) : "") + record("event_msg", { type: "user_message", message: label })
  + record("event_msg", { type: "task_complete", turn_id: label });

function lab(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "codex-sync-projects-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const vault = path.join(root, "vault");
  function device(name) {
    const home = path.join(root, name);
    const codex = path.join(home, ".codex");
    const config = path.join(home, "profile", "config.json");
    const code = path.join(home, "code");
    for (const dir of [codex, code]) fs.mkdirSync(dir, { recursive: true });
    const env = { ...process.env, HOME: home, USERPROFILE: home, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0",
      CODEX_HOME: codex, CODEX_SYNC_HOME: path.dirname(config), CODEX_SYNC_CONFIG: config,
      CODEX_SYNC_NO_AGENT: "1", CODEX_SYNC_PROJECT_ROOTS: "" };
    const run = (...args) => JSON.parse(execFileSync(process.execPath, ["--no-warnings", cli, ...args, "--json"],
      { cwd: home, env, encoding: "utf8", stdio: "pipe", timeout: 15000 }));
    run("init", "--vault", vault, "--device", name);
    const rollout = (id = first) => path.join(codex, "sessions", "rollout-" + id + ".jsonl");
    const workspace = (...roots) => write(path.join(codex, ".codex-global-state.json"), { "electron-saved-workspace-roots": roots });
    const configure = patch => write(config, { ...read(config), ...patch });
    function create(id, cwd, extra = {}) {
      fs.mkdirSync(cwd, { recursive: true });
      const body = record("session_meta", { id, cwd, runtime_workspace_roots: [cwd], source: "cli", ...extra }) +
        setting(cwd) + turn("PrivatePrompt " + cwd);
      write(rollout(id), body);
      return body;
    }
    const git = (dir, ...args) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args],
      { cwd: dir, env, encoding: "utf8", stdio: "pipe" }).trim();
    function repo(dir, remote = origin) {
      fs.mkdirSync(dir, { recursive: true });
      git(dir, "init", "-q", "-b", "main");
      git(dir, "commit", "-qm", "seed", "--allow-empty");
      git(dir, "remote", "add", "origin", remote);
      return dir;
    }
    return { home, env, codex, config, code, run, rollout, create, workspace, configure, git, repo };
  }
  const a = device("a"), b = device("b");
  const source = path.join(a.code, "demo");
  const target = path.join(b.code, "renamed");
  const shared = (id = first) => path.join(vault, "conversations", id, "canonical.jsonl");
  return { root, a, b, source, target, shared, vault };
}

test("portable matches respect path boundaries, host names, ports, casing and Windows prefixes", () => {
  assert.ok(beneath("D:\\Projs", "\\\\?\\D:\\PROJS\\api"));
  assert.ok(beneath("\\\\server\\data", "\\\\?\\UNC\\SERVER\\DATA\\pkg"));
  assert.ok(!beneath("/src/demo", "/src/demo-other"));
  assert.ok(!beneath("/src/Demo", "/src/demo"));
  assert.ok(!beneath("/src/demo", "/src/demo/../different"));
  assert.equal(matchRule([{ from: "D:\\root" }, { from: "D:\\root\\nested" }], "d:/root/nested/src").from, "D:\\root\\nested");
  assert.equal(mappedPath("D:/root/pkg", "d:/root", "/local"), "/local/pkg");
  assert.equal(mappedPath("/app/pkg", "/app", "C:\\new"), "C:\\new\\pkg");
  assert.equal(repositoryId("git@example.invalid:team/demo.git"), repositoryId(origin));
  assert.equal(repositoryId("git@ExAmPlE.invalid:team/demo.git"), repositoryId(origin));
  assert.equal(repositoryId("ssh://GitHub.com/Team/Demo.git"), repositoryId("https://github.com/team/demo"));
  assert.equal(repositoryId("ssh://git@example.invalid:22/team/demo"), repositoryId(origin));
  assert.notEqual(repositoryId("ssh://git@example.invalid:222/team/demo"), repositoryId(origin));
  assert.notEqual(repositoryId("https://example.invalid/team/Demo"), repositoryId(origin));
  assert.equal(repositoryId("file:///test/demo"), null);
  assert.equal(repositoryId("https://name:pass@example.invalid/team/demo.git?test=1"), repositoryId(origin));
});

test("translate only structured paths and preserve original formatting, messages and CRLFs", () => {
  const raw = Buffer.from('{"type":"session_meta", "payload.cwd":"/a", "payload": { "cwd":"/a", "runtime_workspace_roots": ["/a/pkg"], "n":9007199254740993, "text":"/a" }}\r\n'
    + setting("/a/pkg") + record("turn_context", { cwd: "/a" }) + turn("Example /a"));
  const result = translateHistory(raw, "/a", "D:\\renamed");
  assert.ok(result.includes('9007199254740993, "text":"/a"'));
  assert.ok(result.includes('"payload.cwd":"/a"'));
  assert.ok(result.includes(record("turn_context", { cwd: "/a" })));
  assert.ok(result.includes("Example /a"));
  assert.ok(translateHistory(result, "D:\\renamed", "/a").equals(raw));
  assert.throws(() => translateHistory(Buffer.from(setting("/app")), "/a", "/b"), /outside/);
});

test("Git matches renamed paths without a desktop index, with SSH vs HTTPS and an unrelated namesake", t => {
  const { a, b, source, target, shared } = lab(t);
  a.repo(source);
  b.repo(target, "git@example.invalid:team/demo.git");
  b.repo(path.join(b.code, "demo"), "https://example.invalid/another/demo");
  const original = a.create(first, path.join(source, "nested"));
  fs.mkdirSync(path.join(target, "nested"));
  a.run("push");
  fs.renameSync(source, source + "-unavailable");
  const before = fs.readFileSync(b.config);
  assert.equal(b.run("pull", "--dry-run").conversationsPulled, 1);
  assert.ok(before.equals(fs.readFileSync(b.config)));
  assert.ok(!fs.existsSync(b.rollout()));
  assert.equal(b.run("sync").conversationsPulled, 1);
  assert.equal(readHeader(b.rollout()).cwd, path.join(target, "nested"));
  assert.match(fs.readFileSync(b.rollout(), "utf8"), /PrivatePrompt/);
  assert.equal(fs.readFileSync(shared(), "utf8"), original);
  assert.equal(Object.values(read(b.config).projectBindings)[0].via, "git");

  // A new checkout must not silently replace a remembered one.
  b.repo(path.join(b.code, "second"));
  fs.appendFileSync(b.rollout(), turn("B2", target));
  const sent = b.run("push");
  assert.equal(sent.conversationConflicts, 0);
  assert.equal(fs.readFileSync(shared(), "utf8"), original + turn("B2", source));
  fs.renameSync(source + "-unavailable", source);
  assert.equal(a.run("pull").conversationsPulled, 1);
  assert.equal(fs.readFileSync(a.rollout(), "utf8"), original + turn("B2", source));
  assert.equal(b.run("sync").projectsPending, 0);
});

function readHeader(file) {
  return JSON.parse(fs.readFileSync(file, "utf8").split("\n")[0]).payload;
}

test("one pending choice covers all chats for multiple clones and survives restart and defer", t => {
  const { a, b, source, target, shared, vault } = lab(t);
  a.repo(source);
  b.repo(target);
  const duplicate = b.repo(path.join(b.code, "scratch", "duplicate"));
  b.workspace(target);
  a.create(first, source);
  a.create(second, source);
  const independent = path.join(a.home, "other");
  a.create(third, independent);
  a.run("push");
  const result = b.run("sync");
  assert.equal(result.projectsPending, 1);
  assert.equal(result.conversationsPulled, 1);
  const [entry] = b.run("project", "pending");
  assert.deepEqual(entry.chats.sort(), [first, second]);
  assert.deepEqual(entry.candidates.sort(), [target, duplicate].sort());
  assert.equal(entry.reason, "multiple-checkouts");
  const checks = b.run("doctor");
  assert.equal(checks.selectedConversations.find(chat => chat.id === first).waitingForProject, entry.key);
  assert.ok(!fs.existsSync(b.rollout()));
  assert.ok(fs.existsSync(shared()));
  assert.ok(fs.existsSync(b.rollout(third)));
  const report = read(path.join(vault, ".codex-sync", "device-reports", "b.json"));
  assert.ok(!JSON.stringify(report).includes("duplicate"));
  b.run("project", "defer", entry.key);
  assert.deepEqual(b.run("sync").pendingProjects, []);
  assert.equal(b.run("status").pendingProjects[0].deferred, true);
  b.run("project", "bind", entry.key, "--to", duplicate);
  assert.equal(b.run("pull").conversationsPulled, 2);
  assert.equal(readHeader(b.rollout()).cwd, duplicate);
  assert.equal(readHeader(b.rollout(second)).cwd, duplicate);
  assert.deepEqual(b.run("project", "pending"), []);
});

test("binding a missing subdirectory must keep the other chats in that project usable", t => {
  const { a, b, source, target } = lab(t);
  a.repo(source);
  a.create(first, path.join(source, "frontend"));
  a.create(second, path.join(source, "backend"));
  a.run("push");
  b.repo(target);
  fs.mkdirSync(path.join(target, "frontend"));
  const [item] = b.run("pull").pendingProjects;
  assert.deepEqual(item.chats, [second]);
  const other = b.repo(path.join(b.home, "other"));
  fs.mkdirSync(path.join(other, "backend"));
  assert.throws(() => b.run("project", "bind", item.key, "--to", other), /subdirectory/);
  assert.equal(readHeader(b.rollout()).cwd, path.join(target, "frontend"));
  fs.mkdirSync(path.join(other, "frontend"));
  b.run("project", "bind", item.key, "--to", other);
  assert.equal(b.run("pull").projectsPending, 0);
  assert.equal(readHeader(b.rollout()).cwd, path.join(other, "frontend"));
  assert.equal(readHeader(b.rollout(second)).cwd, path.join(other, "backend"));
});

test("an explicit search root below another Git checkout can reveal a second clone", t => {
  const { a, b, source, target } = lab(t);
  a.repo(source);
  a.create(first, source);
  a.run("push");
  b.repo(target);
  const outer = b.repo(path.join(b.code, "outer"), "https://example.invalid/team/outer");
  const nested = b.repo(path.join(outer, "scratch"));
  b.env.CODEX_SYNC_PROJECT_ROOTS = nested;
  const [item] = b.run("pull").pendingProjects;
  assert.equal(item.reason, "multiple-checkouts");
  assert.deepEqual(item.candidates.sort(), [target, nested].sort());
  assert.ok(!fs.existsSync(b.rollout()));
});

test("a linked worktree outside the search roots counts as another checkout", t => {
  const { a, b, source, target } = lab(t);
  a.repo(source);
  b.repo(target);
  const linked = path.join(b.home, "outside");
  b.git(target, "worktree", "add", "-q", "-b", "new-worktree", linked);
  a.create(first, source);
  a.run("push");
  const [item] = b.run("pull").pendingProjects;
  assert.equal(item.reason, "multiple-checkouts");
  assert.deepEqual(item.candidates.sort(), [target, linked].sort());
  assert.ok(!fs.existsSync(b.rollout()));
});

test("a moved checkout is rediscovered on the originating device and keeps the original shared history", t => {
  const { a, source, shared } = lab(t);
  a.repo(source);
  const original = a.create(first, path.join(source, "api"));
  a.run("push");
  const moved = path.join(a.code, "moved");
  fs.renameSync(source, moved);
  assert.equal(a.run("pull").conversationsPulled, 1);
  assert.equal(readHeader(a.rollout()).cwd, path.join(moved, "api"));
  assert.equal(a.run("sync").conversationConflicts, 0);
  assert.equal(fs.readFileSync(shared(), "utf8"), original);
});

test("replacing a non-Git directory at its original path requires a decision on the source device", t => {
  const { a, source } = lab(t);
  a.create(first, source);
  a.run("push");
  fs.renameSync(source, source + "-old");
  fs.mkdirSync(source);
  const [item] = a.run("pull").pendingProjects;
  assert.deepEqual(item.chats, [first]);
  assert.equal(item.source.root, source);
});

test("a legacy thread cwd alone cannot establish where its Git repository starts", t => {
  const { a, b, source, target, vault } = lab(t);
  a.repo(source);
  a.create(first, path.join(source, "api"), { git: { repository_url: origin } });
  a.run("push");
  const file = path.join(vault, "conversations", first, "metadata.json");
  const metadata = read(file);
  delete metadata.workspace;
  write(file, metadata);
  const catalogFile = path.join(vault, ".codex-sync", "project-catalogs", "a.json");
  const catalog = read(catalogFile);
  assert.equal(catalog.projects[0].origin, "thread-cwd");
  b.repo(target);
  fs.mkdirSync(path.join(target, "api"));
  assert.equal(b.run("pull").projectsPending, 1);
  assert.ok(!fs.existsSync(b.rollout()));
  // An actual matching folder ID establishes the parent of the thread cwd.
  catalog.projects.push({ id: "common", path: source, tasks: catalog.projects[0].tasks });
  write(catalogFile, catalog);
  b.configure({ projects: { common: { id: "common", path: target } } });
  assert.equal(b.run("pull").conversationsPulled, 1);
  assert.equal(readHeader(b.rollout()).cwd, path.join(target, "api"));
});

test("a registered Syncthing folder maps a nested chat without Git or project accept", t => {
  const { a, b, source, target } = lab(t);
  const sub = "api";
  a.configure({ projects: { common: { id: "common", path: source } } });
  b.configure({ projects: { common: { id: "common", path: target } } });
  a.create(first, path.join(source, sub));
  fs.mkdirSync(path.join(target, sub), { recursive: true });
  a.run("push");
  assert.equal(b.run("pull").conversationsPulled, 1);
  assert.equal(readHeader(b.rollout()).cwd, path.join(target, sub));
  assert.equal(Object.values(read(b.config).projectBindings)[0].via, "syncthing");
});

test("Syncthing can share just a subtree of a Git checkout without the .git directory", t => {
  const { a, b, source, target } = lab(t);
  a.repo(source);
  const folder = path.join(source, "tools");
  a.configure({ projects: { tools: { id: "tools", path: folder } } });
  b.configure({ projects: { tools: { id: "tools", path: target } } });
  a.create(first, path.join(folder, "lib"), { git: { repository_url: origin } });
  fs.mkdirSync(path.join(target, "lib"), { recursive: true });
  assert.equal(a.run("push").conversationsPushed, 1);
  assert.equal(b.run("pull").conversationsPulled, 1);
  assert.equal(readHeader(b.rollout()).cwd, path.join(target, "lib"));
});

test("a missing mapped directory, symlink escape or absent subdirectory defers until available", t => {
  const { a, b, source, target } = lab(t);
  a.workspace(source);
  a.create(first, path.join(source, "nested"));
  a.run("push");
  b.run("project", "map", "--from", source, "--to", target);
  for (const mode of ["missing", "empty", "symlink"]) {
    if (mode === "empty") fs.mkdirSync(target);
    if (mode === "symlink") {
      if (process.platform === "win32") continue;
      fs.symlinkSync(b.home, path.join(target, "nested"), "dir");
    }
    const result = b.run("sync");
    assert.equal(result.pendingProjects[0].reason, "missing-directory");
    assert.ok(!fs.existsSync(b.rollout()));
  }
  if (process.platform !== "win32") fs.unlinkSync(path.join(target, "nested"));
  fs.mkdirSync(path.join(target, "nested"));
  assert.equal(b.run("sync").conversationsPulled, 1);
});

test("edited or unregistered mapped history is never mistaken for a new native branch", t => {
  const { a, b, source, target, shared, vault } = lab(t);
  a.create(first, source);
  a.run("push");
  fs.mkdirSync(target);
  b.run("project", "map", "--from", source, "--to", target);
  b.run("pull");
  const bytes = fs.readFileSync(b.rollout());
  write(b.rollout(), bytes.toString().replace('"message":"PrivatePrompt', '"message":"TamperedText'));
  const original = fs.readFileSync(shared());
  for (const op of ["sync", "push", "pull"]) {
    assert.equal(b.run(op).conversationsSkipped, 1);
    assert.ok(fs.readFileSync(shared()).equals(original));
    assert.ok(!fs.existsSync(path.join(vault, "conversations", first, "heads", "b.jsonl")));
  }
  write(b.rollout(), bytes);
  fs.unlinkSync(viewFile({ _configFile: b.config, deviceId: "b" }, first));
  assert.equal(b.run("sync").conversationsSkipped, 1);
  assert.ok(fs.readFileSync(shared()).equals(original));
});

test("a completed return extends the verified prefix and an unfinished tail stays private", t => {
  const { a, b, source, target, shared } = lab(t);
  const original = a.create(first, source);
  a.run("push");
  fs.mkdirSync(target);
  b.run("project", "map", "--from", source, "--to", target);
  b.run("pull");
  const extra = turn("finished", target);
  const unfinished = record("event_msg", { type: "task_started", turn_id: "pending" });
  fs.appendFileSync(b.rollout(), extra + unfinished);
  assert.equal(b.run("push").conversationCheckpoints, 1);
  const exported = original + turn("finished", source);
  assert.equal(fs.readFileSync(shared(), "utf8"), exported);
  const bytes = fs.readFileSync(b.rollout(), "utf8");
  write(b.rollout(), bytes.replace('"message":"finished"', '"message":"edited"'));
  const result = b.run("sync");
  assert.equal(result.conversationsSkipped, 1);
  assert.match(result.warnings.join(" "), /verified prefix/);
  assert.equal(fs.readFileSync(shared(), "utf8"), exported);
});

test("interrupted import can retry from the exact previous view without publishing a branch", t => {
  const { a, b, source, target, shared } = lab(t);
  a.repo(source);
  b.repo(target);
  a.create(first, source);
  a.run("push");
  b.run("pull");
  const receipt = viewFile({ _configFile: b.config, deviceId: "b" }, first);
  const previous = read(receipt);
  fs.appendFileSync(a.rollout(), turn("A2", source));
  a.run("push");
  const wire = fs.readFileSync(shared());
  const next = translateHistory(wire, source, target);
  write(receipt, { ...makeView(first, previous, wire, next), previous, previousHash: previous.localHash });
  const result = b.run("sync");
  assert.equal(result.conversationConflicts, 0);
  assert.equal(result.conversationsPulled, 1);
  assert.ok(fs.readFileSync(b.rollout()).equals(next));
  assert.ok(fs.readFileSync(shared()).equals(wire));
  assert.ok(!read(receipt).previous);
});

test("a missing active thread setting blocks import even when the initial project exists", t => {
  const { a, b, source, target } = lab(t);
  a.repo(source);
  b.repo(target);
  a.create(first, source);
  fs.appendFileSync(a.rollout(), turn("A2", path.join(source, "required")));
  a.run("push");
  const result = b.run("pull");
  assert.equal(result.conversationsSkipped, 1);
  assert.match(result.warnings.join(" "), /active workspace/);
  assert.ok(!fs.existsSync(b.rollout()));
  fs.mkdirSync(path.join(target, "required"));
  assert.equal(b.run("pull").conversationsPulled, 1);
});

test("mapped forks with unverified byte offsets stay local", t => {
  const { a, b, source, target, vault } = lab(t);
  a.create(first, source);
  a.run("push");
  fs.mkdirSync(target);
  b.run("project", "map", "--from", source, "--to", target);
  b.run("pull");
  b.create(second, target, { history_base: { thread_id: first, end_byte_offset: 22, end_ordinal_exclusive: 1 } });
  const result = b.run("sync");
  assert.equal(result.conversationsSkipped, 1);
  assert.ok(!fs.existsSync(path.join(vault, "conversations", second)));
});

test("losing a parent receipt cannot publish a new fork with a valid but device-specific byte range", t => {
  const { a, b, source, target, vault } = lab(t);
  a.repo(source);
  b.repo(target);
  a.create(first, source);
  a.run("push");
  b.run("pull");
  const local = fs.readFileSync(b.rollout());
  const receipt = viewFile({ _configFile: b.config, deviceId: "b" }, first);
  const saved = fs.readFileSync(receipt);
  fs.unlinkSync(receipt);
  b.create(second, target, { history_base: {
    thread_id: first, end_byte_offset: local.length, end_ordinal_exclusive: local.toString().trim().split("\n").length,
  } });
  const result = b.run("push");
  assert.equal(result.conversationsSkipped, 2, JSON.stringify(result));
  assert.ok(!fs.existsSync(path.join(vault, "conversations", second)));
  write(receipt, saved);
  assert.equal(b.run("push").conversationsPushed, 2);
  const base = readHeader(path.join(vault, "conversations", second, "canonical.jsonl")).history_base;
  assert.equal(base.end_byte_offset, fs.statSync(a.rollout()).size);
});

function recordingAgent(b, candidates) {
  const bin = path.join(b.home, "bin");
  const windows = process.platform === "win32";
  const file = windows ? path.join(bin, "node_modules", "@openai", "codex", "bin", "codex.js") : path.join(bin, "codex");
  if (windows) write(path.join(bin, "codex.cmd"), "@exit /b 1\r\n");
  const log = path.join(b.home, "agent.log");
  write(file, `#!/usr/bin/env node
const fs=require("node:fs");
const input=fs.readFileSync(0, "utf8");
const request=JSON.parse(input.trim().split("\\n").at(-1));
const args=process.argv.slice(2);
fs.appendFileSync(process.env.LAB_LOG, JSON.stringify({input,args})+"\\n");
const output=args[args.indexOf("--output-last-message")+1];
const paths=JSON.parse(process.env.LAB_PATHS);
if (paths === null) process.exit(1);
const matches=request.projects.map(({key,name})=>({key,paths:Array.isArray(paths)?paths:paths[name]}));
fs.writeFileSync(output,JSON.stringify({matches}));
`);
  fs.chmodSync(file, 0o755);
  const key = Object.keys(b.env).find(name => name.toUpperCase() === "PATH");
  // Exercise the npm shim on Windows without picking up an installed native CLI.
  const dirs = b.env[key].split(path.delimiter).filter(dir => !windows ||
    (path.isAbsolute(dir) && !["codex.exe", "codex.com"].some(name => fs.existsSync(path.join(dir, name)))));
  b.env[key] = [bin, ...dirs].join(path.delimiter);
  b.env.LAB_PATHS = JSON.stringify(candidates);
  b.env.LAB_LOG = log;
  b.env.CODEX_SYNC_NO_AGENT = "0";
  return log;
}

test("the read-only agent can find a verified checkout outside known roots once for two chats", t => {
  const { a, b, source, target } = lab(t);
  a.repo(source);
  a.create(first, source);
  a.create(second, source);
  a.run("push");
  const privateRoot = path.join(b.home, "ExcludedProjectName");
  b.create(third, privateRoot);
  write(path.join(b.codex, "session_index.jsonl"), { id: third, cwd: privateRoot });
  b.run("conversation", "unselect", third);
  const found = b.repo(path.join(b.home, "private-dev", "renamed"));
  const log = recordingAgent(b, [found, target]);
  b.run("pull", "--dry-run");
  b.run("pull", "--no-agent");
  b.run("device", "report");
  assert.ok(!fs.existsSync(log));
  const result = b.run("pull");
  assert.equal(result.conversationsPulled, 2);
  assert.equal(readHeader(b.rollout()).cwd, found);
  assert.equal(readHeader(b.rollout(second)).cwd, found);
  assert.equal(b.run("sync").projectsPending, 0);
  const { args, input } = JSON.parse(fs.readFileSync(log, "utf8"));
  assert.equal(args[0], "exec");
  assert.ok(args.includes("--ephemeral"));
  assert.equal(args[args.indexOf("--sandbox") + 1], "read-only");
  for (const term of [first, second, third, "ExcludedProjectName", "PrivatePrompt", origin]) assert.ok(!input.includes(term));
});

test("an unavailable agent can retry on the next foreground pull", t => {
  const { a, b, source } = lab(t);
  a.repo(source);
  a.create(first, source);
  a.run("push");
  const found = b.repo(path.join(b.home, "elsewhere"));
  const log = recordingAgent(b, null);
  assert.equal(b.run("pull").pendingProjects[0].agent, "unavailable");
  b.env.LAB_PATHS = JSON.stringify([found]);
  assert.equal(b.run("pull").conversationsPulled, 1);
  assert.equal(readHeader(b.rollout()).cwd, found);
  assert.equal(fs.readFileSync(log, "utf8").trim().split("\n").length, 2);
});

test("a missing explicit map can receive suggestions without quietly replacing the user's choice", t => {
  const { a, b, source, target } = lab(t);
  a.repo(source);
  a.create(first, source);
  a.run("push");
  b.run("project", "map", "--from", source, "--to", target);
  const found = b.repo(path.join(b.home, "private-dev", "moved"));
  const log = recordingAgent(b, [found]);
  const [entry] = b.run("pull").pendingProjects;
  assert.equal(entry.reason, "missing-directory");
  assert.ok(entry.candidates.includes(found));
  assert.ok(!fs.existsSync(b.rollout()));
  b.run("project", "bind", entry.key, "--to", found);
  assert.equal(b.run("pull").conversationsPulled, 1);
  assert.equal(readHeader(b.rollout()).cwd, found);
  assert.equal(fs.readFileSync(log, "utf8").trim().split("\n").length, 1);
});

test("cached agent suggestions cannot redirect into the vault", t => {
  const { a, b, source, vault } = lab(t);
  a.repo(source);
  a.create(first, source);
  a.run("push");
  const suggestion = path.join(b.home, "suggestion");
  fs.mkdirSync(suggestion);
  recordingAgent(b, [suggestion]);
  assert.deepEqual(b.run("pull").pendingProjects[0].candidates, [suggestion]);
  fs.renameSync(suggestion, suggestion + "-old");
  const hidden = b.repo(path.join(vault, "checkout"));
  fs.symlinkSync(hidden, suggestion, process.platform === "win32" ? "junction" : "dir");
  const [item] = b.run("pull", "--no-agent").pendingProjects;
  assert.deepEqual(item.candidates, []);
  assert.ok(!fs.existsSync(b.rollout()));
});

test("all agent answers are checked for competing clones before importing any chat", t => {
  const { a, b, source } = lab(t);
  a.create(first, a.repo(source));
  a.create(second, a.repo(path.join(a.code, "other")));
  a.run("push");
  const left = b.repo(path.join(b.home, "left"));
  const right = b.repo(path.join(b.home, "right"));
  recordingAgent(b, { demo: [left], other: [right] });
  const result = b.run("pull");
  assert.equal(result.conversationsPulled, 0);
  assert.equal(result.projectsPending, 2);
  for (const item of result.pendingProjects) assert.deepEqual(item.candidates.sort(), [left, right].sort());
  assert.equal(b.run("pull", "--no-agent").conversationsPulled, 0);
});

test("an unverified agent guess is never used as a destination or sent back through reports", t => {
  const { a, b, source, target, vault } = lab(t);
  a.repo(source);
  a.create(first, source);
  a.run("sync");
  const wrong = b.repo(path.join(b.home, "private-dev", "sameName"), "ssh://example.invalid/other/project");
  const log = recordingAgent(b, [wrong, target, vault, b.codex, path.dirname(b.config), "relative"]);
  const pending = b.run("sync").pendingProjects;
  assert.equal(pending[0].agent, "checked");
  assert.deepEqual(pending[0].candidates, [wrong]);
  assert.ok(!fs.existsSync(b.rollout()));
  assert.equal(b.run("sync").projectsPending, 1);
  b.run("project", "defer", pending[0].key);
  assert.deepEqual(b.run("sync").pendingProjects, []);
  assert.equal(fs.readFileSync(log, "utf8").trim().split("\n").length, 1);
  b.run("device", "report");
  assert.ok(!fs.readFileSync(path.join(vault, ".codex-sync/device-reports/b.json"), "utf8").includes("sameName"));
  b.repo(target);
  assert.equal(b.run("sync").projectsPending, 0);
  assert.equal(readHeader(b.rollout()).cwd, target);
});
