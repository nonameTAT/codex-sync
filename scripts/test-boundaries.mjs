import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("./codexsync.mjs", import.meta.url));
const selected = "019f0000-0000-7000-8000-000000000011";
const hidden = "019f0000-0000-7000-8000-000000000012";
const timestamp = "2026-01-01T00:00:00.000Z";
const read = file => JSON.parse(fs.readFileSync(file, "utf8"));
const event = (type, payload) => JSON.stringify({ timestamp, type, payload }) + "\n";
const start = turn_id => event("event_msg", { type: "task_started", turn_id });
const finish = turn_id => event("event_msg", { type: "task_complete", turn_id });
const ask = message => event("event_msg", { type: "user_message", message });
const tool = (type, call_id) => event("response_item", { type, call_id });
function write(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}
function scan(vault, ...forbidden) {
  for (const name of fs.readdirSync(vault, { recursive: true })) {
    const file = path.join(vault, name);
    const data = fs.statSync(file).isFile() ? fs.readFileSync(file) : Buffer.alloc(0);
    for (const text of forbidden) {
      assert.ok(!name.includes(text) && !data.includes(text), "Unexpected " + text + " in " + name);
    }
  }
}

function environment(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codex-sync-boundaries-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const vault = path.join(root, "vault");
  function device(name) {
    const home = path.join(root, name);
    const codex = path.join(home, ".codex");
    const sync = path.join(home, ".codex-sync");
    const config = path.join(sync, "config.json");
    const db = path.join(codex, "state_5.sqlite");
    const env = { ...process.env, HOME: home, USERPROFILE: home, CODEX_HOME: codex, CODEX_SYNC_HOME: sync, CODEX_SYNC_CONFIG: config };
    env.CODEX_SYNC_NO_AGENT = "1";
    delete env.CODEX_SYNC_PROJECT_ROOTS;
    fs.mkdirSync(path.join(codex, "sessions"), { recursive: true });
    const run = (...args) => JSON.parse(execFileSync(process.execPath, ["--no-warnings", cli, ...args, "--json"],
      { env, cwd: home, encoding: "utf8" }));
    const init = (...args) => run("init", "--vault", vault, "--device", name, ...args);
    const local = (sql, ...params) => {
      const store = new DatabaseSync(db);
      try { return store.prepare(sql).run(...params); } finally { store.close(); }
    };
    const create = (id, label, body) => {
      const cwd = path.join(home, label + "-dir");
      fs.mkdirSync(cwd, { recursive: true });
      const file = path.join(codex, "sessions", "rollout-" + id + ".jsonl");
      write(file, event("session_meta", { id, cwd, timestamp }) + body);
      local("CREATE TABLE IF NOT EXISTS threads (id TEXT PRIMARY KEY,rollout_path TEXT,title TEXT,preview TEXT,first_user_message TEXT,cwd TEXT,archived INTEGER,created_at INTEGER,updated_at INTEGER,private_field TEXT)");
      local("INSERT INTO threads VALUES (?,?,?,?,?,?,0,1767225600,1767225600,?)", id, file, label + "-title",
        label + "-preview", label + "-first", cwd, "PrivateRowField");
      return file;
    };
    return { name, home, codex, sync, config, env, init, run, local, create };
  }
  return { a: device("a"), b: device("b"), vault };
}

test("default sync discovers existing and future chats across projects without selection events", t => {
  const { a, b, vault } = environment(t);
  const first = a.create(selected, "Existing", start("1") + ask("Existing") + finish("1"));
  assert.equal(a.init().conversationMode, "all");
  b.init();
  assert.deepEqual(a.run("conversation", "list").map(item => item.id), [selected]);
  const before = fs.readFileSync(a.config);
  assert.equal(a.run("sync", "--dry-run").conversationsPushed, 1);
  assert.ok(fs.readFileSync(a.config).equals(before));
  scan(vault, selected, "Existing");
  assert.equal(a.run("sync").conversationsPushed, 1);
  assert.equal(b.run("pull").conversationsPulled, 1);
  const received = path.join(b.codex, "sessions", path.basename(first));
  assert.ok(fs.readFileSync(received).equals(fs.readFileSync(first)));
  const next = a.create(hidden, "Future", start("2") + ask("Future"));
  a.run("sync");
  a.run("device", "report");
  scan(vault, hidden, "Future");
  const health = a.run("doctor");
  assert.equal(health.selectedConversations.find(chat => chat.id === hidden).waitingForFirstTurn, true);
  assert.equal(health.ok, true);
  fs.appendFileSync(next, finish("2"));
  assert.equal(a.run("push").conversationsPushed, 2);
  b.run("sync");
  assert.equal(b.run("status").conversationMode, "all");
  assert.equal(b.run("status").selectedConversations.length, 2);
  assert.equal(b.run("device", "report").selectedConversations.length, 2);
  assert.ok(fs.readFileSync(path.join(b.codex, "sessions", path.basename(next))).equals(fs.readFileSync(next)));
  const index = path.join(b.codex, "session_index.jsonl");
  fs.utimesSync(index, new Date(0), new Date(0));
  b.run("sync");
  assert.equal(fs.statSync(index).mtimeMs, 0, "an unchanged batch should not rewrite the index");
  fs.appendFileSync(received, start("3") + ask("ReplyOnB") + finish("3"));
  b.run("sync");
  a.run("sync");
  assert.ok(fs.readFileSync(first).equals(fs.readFileSync(received)));
  for (const device of [a, b]) {
    assert.deepEqual(read(device.config).conversations, {});
    assert.deepEqual(read(path.join(vault, ".codex-sync", "selections", device.name + ".json")).conversations, {});
  }
});

test("automatic publication does not overwrite a matching local thread's recency", t => {
  const { a } = environment(t);
  a.init();
  a.create(selected, "Local", start("1") + ask("Completed") + finish("1"));
  a.local("UPDATE threads SET updated_at=1767229999 WHERE id=?", selected);
  a.run("sync");
  a.run("sync");
  assert.equal(a.run("conversation", "audit", selected).indexes.state.updatedAt, 1767229999);
});

test("an explicit exclusion survives automatic discovery and a peer can stop a shared chat", t => {
  const { a, b, vault } = environment(t);
  a.init();
  b.init();
  const file = a.create(selected, "Share", start("1") + ask("Share") + finish("1"));
  a.create(hidden, "PrivateChat", start("2") + ask("PrivateChat") + finish("2"));
  a.run("conversation", "unselect", hidden);
  a.run("sync");
  b.run("pull");
  const canonical = path.join(vault, "conversations", selected, "canonical.jsonl");
  const shared = fs.readFileSync(canonical);
  b.run("conversation", "unselect", selected);
  b.run("sync");
  fs.appendFileSync(file, start("3") + ask("StoppedPrompt") + finish("3"));
  for (const command of ["sync", "pull", "push", "sync"]) {
    assert.equal(a.run(command).conversationsPushed, 0);
    assert.deepEqual(a.run("device", "report").selectedConversations, []);
    assert.ok(fs.readFileSync(canonical).equals(shared));
    scan(vault, hidden, "PrivateChat", "StoppedPrompt");
  }
  a.run("conversation", "select", selected);
  a.run("sync");
  b.run("pull");
  assert.match(fs.readFileSync(path.join(b.codex, "sessions", path.basename(file)), "utf8"), /StoppedPrompt/);
  scan(vault, hidden, "PrivateChat");
});

test("manual mode and older profiles keep their explicit scope until switched to all", t => {
  const { a, b, vault } = environment(t);
  a.init();
  b.init("--conversation-mode", "selected");
  const legacy = read(a.config);
  delete legacy.conversationMode;
  write(a.config, JSON.stringify(legacy));
  a.create(selected, "Manual", start("1") + ask("Manual") + finish("1"));
  a.create(hidden, "Later", start("2") + ask("Later") + finish("2"));
  a.run("conversation", "select", selected);
  assert.equal(a.run("status").conversationMode, "selected");
  assert.equal(a.run("sync").conversationsPushed, 1);
  assert.equal(b.run("pull").conversationsPulled, 1);
  scan(vault, hidden, "Later");
  a.run("conversation", "mode", "all", "--dry-run");
  assert.equal(a.run("conversation", "mode").conversationMode, "selected");
  assert.equal(a.run("conversation", "mode", "all").conversationMode, "all");
  assert.equal(a.run("sync").conversationsPushed, 2);
  b.run("sync");
  assert.deepEqual(b.run("conversation", "list").map(item => item.id), [selected]);
  a.run("conversation", "mode", "selected");
  assert.equal(a.run("sync").conversationsPushed, 1);
  assert.deepEqual(a.run("device", "report").selectedConversations.map(item => item.id), [selected]);
  assert.ok(fs.existsSync(path.join(vault, "conversations", hidden, "canonical.jsonl")));
});

test("automatic sync finds ordinary rollouts without an index, skipping archived and background tasks", t => {
  const { a, b, vault } = environment(t);
  a.init();
  b.init();
  const body = start("1") + ask("UserPrompt") + finish("1");
  const archived = "019f0000-0000-7000-8000-000000000013";
  a.create(archived, "ArchivedChat", body);
  a.local("UPDATE threads SET archived=1 WHERE id=?", archived);
  const other = a.create(hidden, "BackgroundChat", body);
  write(other, event("session_meta", { id: hidden, source: { subagent: { thread_spawn: {} } } }) + body);
  // No state database or session_index on B.
  const file = path.join(b.codex, "sessions", "2026", "01", "01", "rollout-2026-01-01T00-00-00-" + selected + ".jsonl");
  write(file, event("session_meta", { id: selected, cwd: b.home, source: "cli" }) + body);
  b.run("pull");
  b.run("device", "report");
  scan(vault, selected, "UserPrompt");
  assert.equal(b.run("sync").conversationsPushed, 1);
  assert.equal(a.run("sync").conversationsPulled, 1);
  assert.equal(a.run("sync").conversationsPushed, 1);
  a.run("device", "report");
  assert.deepEqual(a.run("conversation", "list").map(item => item.id), [selected]);
  assert.equal(a.run("doctor").ok, true);
  scan(vault, hidden, archived, "ArchivedChat", "BackgroundChat", "subagent");
  assert.ok(fs.readFileSync(path.join(vault, "conversations", selected, "canonical.jsonl")).equals(fs.readFileSync(file)));
});

test("automatic discovery must not leak an excluded parent ID through a fork or a project", t => {
  const { a, vault } = environment(t);
  a.init();
  a.create(hidden, "PrivateParent", start("1") + ask("PrivateParent") + finish("1"));
  const branch = a.create(selected, "Child", "");
  write(branch, event("session_meta", { id: selected, history_base: { thread_id: hidden } })
    + start("2") + ask("Child") + finish("2"));
  a.run("conversation", "unselect", hidden);
  a.run("sync");
  a.run("device", "report");
  assert.equal(a.run("conversation", "mode").included, 0);
  scan(vault, hidden, selected, "PrivateParent", "Child");
  a.run("project", "tasks", path.join(a.home, "PrivateParent-dir"));
  a.run("sync");
  scan(vault, hidden, "PrivateParent");
});

test("selection, catalog, metadata and reports share the completed snapshot boundary", t => {
  const { a, b, vault } = environment(t);
  const privateFiles = path.join(vault, ".codex-sync");
  const configFile = type => path.join(privateFiles, type, "a.json");
  const thread = path.join(vault, "conversations", selected);
  const canonical = path.join(thread, "canonical.jsonl");
  const meta = path.join(thread, "metadata", "a.json");
  const hiddenMarkers = [hidden, "Hidden", "PrivateRowField", "UnsafeDiagnostic"];
  const pending = [...hiddenMarkers, selected, "FirstPending"];
  a.init("--conversation-mode", "selected");
  b.init();
  const file = a.create(selected, "FirstPending", start("1") + ask("FirstPending-body"));
  a.create(hidden, "Hidden", start("X") + ask("Hidden-body") + finish("X"));
  const discovery = a.run("project", "discover");
  assert.equal(discovery.projects.flatMap(p => p.tasks).length, 2);
  a.run("conversation", "select", selected);
  write(path.join(a.sync, "runs", "a-last.json"), JSON.stringify({
    ok: false, error: "UnsafeDiagnostic", summary: { warnings: ["UnsafeDiagnostic"], conversationErrors: "UnsafeDiagnostic" },
  }));
  assert.deepEqual(a.run("device", "report").selectedConversations, []);
  scan(vault, ...pending);
  for (const direction of ["push", "pull", "sync"]) {
    a.run(direction);
    b.run("sync");
    b.run("device", "report");
    scan(vault, ...pending);
    assert.ok(!fs.existsSync(thread));
  }
  assert.ok(read(a.config).conversations[selected].selected, "selection must stay local until completion");
  fs.appendFileSync(file, finish("1"));
  assert.equal(a.run("sync").conversationsPushed, 1);
  const good = fs.readFileSync(file);
  const knownMetadata = read(meta);
  assert.ok(fs.readFileSync(canonical).equals(good));
  assert.equal(knownMetadata.title, "FirstPending-title");
  assert.ok(!knownMetadata.row?.private_field);
  assert.equal(read(configFile("project-catalogs")).projects.length, 1);
  assert.deepEqual(Object.keys(read(configFile("selections")).conversations), [selected]);
  scan(vault, ...hiddenMarkers);
  // Simulate all three live index fields moving ahead of the shared bytes.
  fs.appendFileSync(file, start("2") + ask("SecondPending-body") + tool("function_call", "SecondPending-tool"));
  a.local("UPDATE threads SET title=?, preview=?, first_user_message=? WHERE id=?",
    "SecondPending-title", "SecondPending-preview", "SecondPending-first", selected);
  for (const ending of ["", finish("2")]) {
    fs.appendFileSync(file, ending);
    a.run("sync");
    a.run("device", "report");
    assert.ok(fs.readFileSync(canonical).equals(good));
    assert.deepEqual(read(meta), knownMetadata);
    b.run("pull");
    b.run("sync");
    b.run("device", "report");
    scan(vault, ...hiddenMarkers, "SecondPending");
  }
  fs.appendFileSync(file, tool("function_call_output", "SecondPending-tool"));
  a.run("sync");
  b.run("pull");
  const imported = path.join(b.codex, "sessions", path.basename(file));
  assert.ok(fs.readFileSync(imported).equals(fs.readFileSync(file)));
  assert.equal(fs.readFileSync(imported, "utf8").split("SecondPending-body").length, 2);
  scan(vault, ...hiddenMarkers);
  b.run("conversation", "unselect", selected);
  b.run("sync");
  assert.equal(a.run("sync").conversationsPushed, 0);
  assert.equal(read(a.config).conversations[selected].selected, false);
  assert.deepEqual(read(configFile("project-catalogs")).projects, []);
  assert.deepEqual(a.run("device", "report").selectedConversations, []);
  assert.ok(fs.existsSync(canonical), "unselect must retain earlier copies");
});

test("a stale local index cannot publish the wrong session under a selected ID", t => {
  const { a, vault } = environment(t);
  a.init("--conversation-mode", "selected");
  a.create(selected, "Selected", start("1") + ask("Selected") + finish("1"));
  const other = a.create(hidden, "Hidden", start("2") + ask("Hidden") + finish("2"));
  a.run("conversation", "select", selected);
  a.local("UPDATE threads SET rollout_path=? WHERE id=?", other, selected);
  assert.equal(a.run("sync").conversationErrors, 1);
  assert.deepEqual(a.run("device", "report").selectedConversations, []);
  scan(vault, selected, "Selected", hidden, "Hidden");
});

test("a first export during a later turn derives display fields from completed bytes", t => {
  const { a, b, vault } = environment(t);
  a.init();
  b.init();
  const file = a.create(selected, "Visible", start("1") + ask("First exchange") + finish("1"));
  const completed = fs.readFileSync(file, "utf8");
  fs.appendFileSync(file, start("2") + ask("PendingText"));
  a.local("UPDATE threads SET title=?, preview=?, first_user_message=?", "PendingTitle", "PendingPreview", "PendingFirst");
  a.run("conversation", "select", selected);
  const registered = {
    id: "explicit", path: a.home, label: "Share", selectedTaskIds: [selected, hidden], tasks: [{ id: hidden, title: "HiddenTitle" }],
  };
  write(a.config, JSON.stringify({ ...read(a.config), projects: { explicit: registered } }));
  const report = a.run("device", "report");
  assert.equal(report.selectedConversations[0].title, "First exchange");
  assert.deepEqual(report.projects[0].selectedTaskIds, [selected]);
  a.run("conversation", "repair", selected, "--title", "PendingRepair");
  scan(vault, hidden, "HiddenTitle", "Pending");
  a.run("sync");
  const dir = path.join(vault, "conversations", selected);
  assert.equal(fs.readFileSync(path.join(dir, "canonical.jsonl"), "utf8"), completed);
  assert.equal(read(path.join(dir, "metadata", "a.json")).preview, "First exchange");
  scan(vault, hidden, "HiddenTitle", "Pending");
  // A newer timestamp does not associate a different revision's title with these bytes.
  write(path.join(dir, "metadata", "0.json"), JSON.stringify({
    id: selected, updatedAt: "2099-12-31T00:00:00.000Z", title: "WrongRevision",
    preview: "WrongRevision", snapshotSha256: "0".repeat(64),
  }));
  b.run("pull");
  b.run("sync");
  assert.equal(b.run("device", "report").selectedConversations[0].title, "First exchange");
  assert.equal(read(path.join(dir, "metadata", "b.json")).preview, "First exchange");
  scan(vault, hidden, "HiddenTitle", "Pending");
});

test("legacy display fields without a matching snapshot never reach a receiver's reports", t => {
  const { a, b, vault } = environment(t);
  a.init();
  b.init();
  a.create(selected, "Shared", start("1") + ask("Completed prompt") + finish("1"));
  a.run("conversation", "select", selected);
  a.run("push");
  const root = path.join(vault, "conversations", selected);
  const privateRoot = path.join(vault, ".codex-sync");
  const core = path.join(root, "metadata.json");
  const selection = path.join(privateRoot, "selections", "a.json");
  const legacy = { ...read(core), title: "LegacyPending", preview: "LegacyPending", row: { title: "LegacyPending" } };
  write(core, JSON.stringify(legacy));
  write(path.join(root, "metadata", "a.json"), JSON.stringify(legacy));
  const events = read(selection);
  events.conversations[selected].title = "LegacyPending";
  write(selection, JSON.stringify(events));
  b.run("pull");
  assert.equal(b.run("device", "report").selectedConversations[0].title, "Completed prompt");
  b.run("sync");
  assert.equal(read(path.join(root, "metadata", "b.json")).preview, "Completed prompt");
  for (const folder of ["project-catalogs", "device-reports", "selections"]) {
    assert.doesNotMatch(fs.readFileSync(path.join(privateRoot, folder, "b.json"), "utf8"), /LegacyPending/);
  }
});

test("a partially written JSON record stays local and survives sync", t => {
  const { a, b, vault } = environment(t);
  a.init();
  b.init();
  const file = a.create(selected, "Visible", start("1") + ask("Completed ✓") + finish("1"));
  write(file, fs.readFileSync(file, "utf8").replaceAll("\n", "\r\n"));
  a.run("conversation", "select", selected);
  const good = fs.readFileSync(file);
  fs.appendFileSync(file, '{"type":"event_msg","payload":{"type":"task_started","turn_id":"PartialRecord');
  a.local("UPDATE threads SET title=?, preview=?", "PartialRecord-title", "PartialRecord-preview");
  const live = fs.readFileSync(file);
  a.run("sync");
  a.run("pull");
  assert.ok(fs.readFileSync(file).equals(live), "import must leave the partial record in place");
  assert.equal(a.run("conversation", "audit", selected).indexes.state.title, "PartialRecord-title");
  b.run("pull");
  assert.ok(fs.readFileSync(path.join(b.codex, "sessions", path.basename(file))).equals(good));
  scan(vault, "PartialRecord");
});

test("a title repaired on a completed snapshot survives the next sync", t => {
  const { a, b, vault } = environment(t);
  a.init();
  b.init();
  a.create(selected, "Original", start("1") + ask("Completed") + finish("1"));
  a.run("sync");
  b.run("sync");
  b.run("sync");
  b.run("conversation", "repair", selected, "--title", "RepairedTitle");
  scan(vault, "RepairedTitle");
  b.run("sync");
  assert.equal(b.run("device", "report").selectedConversations[0].title, "RepairedTitle");
  a.run("pull");
  assert.equal(a.run("conversation", "audit", selected).indexes.state.title, "RepairedTitle");
});

test("only a completed turn advances past an interruption, including after a quiet pause", t => {
  const { a, vault } = environment(t);
  a.init();
  const abort = event("event_msg", { type: "turn_aborted", turn_id: "1", reason: "interrupted", completed_at: 1, duration_ms: 1 });
  const file = a.create(selected, "Interrupted", start("1") + ask("Interrupted") + abort);
  a.run("conversation", "select", selected);
  a.run("sync");
  scan(vault, selected, "Interrupted");
  fs.appendFileSync(file, start("2") + ask("Continue") + tool("custom_tool_call", "X") + tool("custom_tool_call_output", "X"));
  fs.utimesSync(file, new Date(0), new Date(0));
  a.run("sync");
  scan(vault, selected, "Continue");
  fs.appendFileSync(file, finish("2"));
  a.run("sync");
  assert.ok(fs.readFileSync(path.join(vault, "conversations", selected, "canonical.jsonl")).equals(fs.readFileSync(file)));
});

test("unpublished selections, orphan prompts and incomplete legacy heads cannot propagate", t => {
  const { a, b, vault } = environment(t);
  a.init();
  b.init();
  const file = a.create(selected, "NeverReady", "");
  const header = fs.readFileSync(file, "utf8");
  a.run("conversation", "select", selected);
  for (const body of ["", ask("NeverReady"), start("1") + ask("NeverReady") + tool("custom_tool_call", "X") + finish("1"),
    start("1") + tool("function_call", "Y") + tool("custom_tool_call_output", "Y") + finish("1")]) {
    write(file, header + body);
    a.run("sync");
    a.run("device", "report");
    scan(vault, selected, "NeverReady");
  }
  a.run("conversation", "unselect", selected);
  a.run("sync");
  scan(vault, selected, "NeverReady");

  const dir = path.join(vault, "conversations", selected);
  write(path.join(dir, "heads", "legacy.jsonl"), header);
  write(path.join(dir, "metadata.json"), JSON.stringify({ id: selected, title: "NeverReady", relativePath: "sessions/" + path.basename(file) }));
  write(path.join(vault, ".codex-sync", "selections", "legacy.json"), JSON.stringify({
    deviceId: "legacy", conversations: { [selected]: { selected: true, title: "NeverReady", updatedAt: timestamp } },
  }));
  b.run("sync");
  assert.ok(!fs.existsSync(path.join(dir, "canonical.jsonl")));
  assert.deepEqual(fs.readdirSync(path.join(b.codex, "sessions")), []);
  assert.deepEqual(b.run("device", "report").selectedConversations, []);
  for (const type of ["selections", "device-reports", "project-catalogs"]) {
    const report = fs.readFileSync(path.join(vault, ".codex-sync", type, "b.json"), "utf8");
    assert.ok(!report.includes("NeverReady") && !report.includes(selected));
  }
});

test("new profiles sync personal skills by path, including a fresh Codex home", t => {
  const { a, b, vault } = environment(t);
  const source = path.join(a.codex, "skills");
  const target = path.join(b.codex, "skills");
  const agents = device => path.join(device.home, ".agents", "skills");
  const hermes = path.join(a.home, ".hermes", "skills");
  write(path.join(source, "writer", "SKILL.md"), "Writer");
  write(path.join(source, "writer", "scripts", "run.js"), "SupportFile");
  write(path.join(source, ".system", "built-in", "SKILL.md"), "SystemSkill");
  write(path.join(a.codex, "plugins", "cache", "plugin", "SKILL.md"), "PluginSkill");
  write(path.join(agents(a), "writer", "SKILL.md"), "AgentWriter");
  write(path.join(hermes, "helper", "SKILL.md"), "HermesHelper");
  fs.mkdirSync(agents(b), { recursive: true });

  const enabled = a.init().skillSources;
  assert.deepEqual(enabled.map(item => item.path), [source, agents(a), hermes]);
  assert.deepEqual(a.run("skills", "list"), enabled);
  assert.deepEqual(b.init().skillSources.map(item => item.path), [target, agents(b)]);
  assert.ok(!fs.existsSync(target));
  assert.equal(a.run("push", "--dry-run").skillFilesPushed, 4);
  scan(vault, "Writer", "SupportFile", "HermesHelper");
  assert.equal(a.run("push").skillFilesPushed, 4);
  assert.equal(fs.readFileSync(path.join(vault, "skills", "hermes", "helper", "SKILL.md"), "utf8"), "HermesHelper");
  scan(vault, "SystemSkill", "PluginSkill", a.home);
  assert.equal(b.run("pull").skillFilesPulled, 3);
  assert.equal(fs.readFileSync(path.join(target, "writer", "SKILL.md"), "utf8"), "Writer");
  assert.equal(fs.readFileSync(path.join(target, "writer", "scripts", "run.js"), "utf8"), "SupportFile");
  assert.equal(fs.readFileSync(path.join(agents(b), "writer", "SKILL.md"), "utf8"), "AgentWriter");
  assert.ok(!fs.existsSync(path.join(b.home, ".hermes")));

  write(path.join(target, "new", "SKILL.md"), "CreatedLater");
  assert.equal(b.run("sync").skillFilesPushed, 1);
  assert.equal(a.run("sync").skillFilesPulled, 1);
  assert.equal(fs.readFileSync(path.join(source, "new", "SKILL.md"), "utf8"), "CreatedLater");
  assert.deepEqual(a.run("device", "report").skillSources.map(item => item.name), ["codex", "agents", "hermes"]);
});

test("removing skill roots stops transfers until explicitly re-enabled", t => {
  const { a, b, vault } = environment(t);
  const codexRoot = device => path.join(device.codex, "skills");
  const agentsRoot = device => path.join(device.home, ".agents", "skills");
  const skill = (root, name) => path.join(root, name, "SKILL.md");
  const shared = path.join(vault, "skills", "codex");
  write(skill(shared, "peer"), "RemoteSkill");
  write(skill(shared, "skip"), "ExcludedRemote");
  for (const device of [a, b]) {
    write(skill(codexRoot(device), "local-" + device.name), "PersonalCodex-" + device.name);
    write(skill(agentsRoot(device), "personal"), "PersonalAgents");
    write(skill(codexRoot(device), "codex-sync"), "InstalledManagementSkill");
    assert.deepEqual(device.init().skillSources.map(source => source.name), ["codex", "agents"]);
    device.run("skills", "remove", "codex");
    device.run("skills", "remove", "agents");
    const before = fs.readFileSync(device.config);
    const discovery = device.run("skills", "discover");
    assert.deepEqual(discovery.found.map(source => source.name), ["codex", "agents"]);
    assert.deepEqual(discovery.configured, []);
    assert.ok(fs.readFileSync(device.config).equals(before));
    assert.deepEqual(device.run("skills", "list"), []);
  }
  const file = a.create(selected, "Shared", start("1") + ask("SharedPrompt") + finish("1"));
  a.run("conversation", "select", selected);
  for (const direction of ["push", "pull", "sync"]) {
    for (const device of [a, b]) {
      const result = device.run(direction);
      assert.equal(result.skillFilesPushed, 0);
      assert.equal(result.skillFilesPulled, 0);
      assert.deepEqual(device.run("device", "report").skillSources, []);
      assert.ok(!fs.existsSync(skill(codexRoot(device), "peer")));
      assert.ok(fs.existsSync(skill(codexRoot(device), "codex-sync")));
      scan(vault, "PersonalCodex", "PersonalAgents", "InstalledManagementSkill", ".agents", "local-" + device.name);
    }
  }
  const imported = path.join(b.codex, "sessions", path.basename(file));
  assert.ok(fs.readFileSync(imported).equals(fs.readFileSync(file)));
  write(skill(codexRoot(a), ".system"), "InternalSkill");
  write(skill(codexRoot(a), "skip"), "ExcludedLocal");
  a.run("skills", "add", "--name", "codex", "--path", codexRoot(a), "--exclude", "skip");
  assert.deepEqual(a.run("skills", "list").map(source => source.name), ["codex"]);
  assert.equal(a.run("sync").skillConflicts, 0);
  assert.equal(fs.readFileSync(skill(shared, "local-a"), "utf8"), "PersonalCodex-a");
  assert.equal(fs.readFileSync(skill(codexRoot(a), "peer"), "utf8"), "RemoteSkill");
  assert.equal(fs.readFileSync(skill(codexRoot(a), "skip"), "utf8"), "ExcludedLocal");
  scan(vault, "PersonalAgents", "InternalSkill", "ExcludedLocal", "PersonalCodex-b");
  b.run("sync");
  assert.ok(!fs.existsSync(skill(codexRoot(b), "local-a")));
  b.run("skills", "install", "codex", "--to", codexRoot(b), "--exclude", "skip");
  assert.deepEqual(b.run("skills", "list").map(source => source.name), ["codex"]);
  assert.equal(fs.readFileSync(skill(codexRoot(b), "local-a"), "utf8"), "PersonalCodex-a");
  assert.ok(!fs.existsSync(skill(codexRoot(b), "skip")));
  fs.unlinkSync(skill(codexRoot(b), "local-a"));
  b.run("push");
  assert.ok(fs.existsSync(skill(shared, "local-a")), "local deletion cannot remove the vault copy");
  b.run("sync");
  assert.ok(fs.existsSync(skill(codexRoot(b), "local-a")));
  b.run("skills", "remove", "codex");
  assert.deepEqual(b.run("skills", "list"), []);
  assert.ok(fs.existsSync(skill(codexRoot(b), "local-a")));
  assert.ok(fs.existsSync(skill(shared, "local-a")));
  write(skill(codexRoot(b), "local-a"), "DisabledLocal");
  write(skill(shared, "peer"), "DisabledRemote");
  for (const direction of ["sync", "push", "pull"]) {
    b.run(direction);
    assert.equal(fs.readFileSync(skill(codexRoot(b), "peer"), "utf8"), "RemoteSkill");
    assert.equal(fs.readFileSync(skill(shared, "local-a"), "utf8"), "PersonalCodex-a");
    assert.deepEqual(b.run("device", "report").skillSources, []);
    scan(vault, "DisabledLocal", "PersonalAgents");
  }
});

test("existing collection settings survive discovery, sync and configuration saves", t => {
  const { a, vault } = environment(t);
  a.init();
  const root = path.join(a.codex, "skills");
  write(path.join(root, "keep", "SKILL.md"), "ExistingSkill");
  write(path.join(root, "omit", "SKILL.md"), "ExcludedLegacySkill");
  write(path.join(a.home, ".agents", "skills", "other", "SKILL.md"), "UndisclosedSkill");
  const configured = [{ name: "legacy", path: root, excludes: ["omit"] }];
  write(a.config, JSON.stringify({ ...read(a.config), skillSources: configured }));
  assert.deepEqual(a.run("skills", "discover").configured, configured);
  assert.equal(a.run("sync").skillFilesPushed, 1);
  assert.deepEqual(read(a.config).skillSources, configured);
  assert.ok(fs.existsSync(path.join(vault, "skills", "legacy", "keep", "SKILL.md")));
  scan(vault, "ExcludedLegacySkill", "UndisclosedSkill");
});

test("vault bootstrap installs the management skill and syncs personal skills by default", { skip: process.platform === "win32" }, t => {
  const { a, vault } = environment(t);
  const root = path.resolve(path.dirname(cli), "..");
  const shared = path.join(vault, "skills", "codex");
  const source = path.join(shared, "codex-sync");
  const local = path.join(a.codex, "skills");
  for (const file of ["SKILL.md", "package.json", "scripts/codexsync.mjs", "scripts/project-paths.mjs",
    "scripts/history-paths.mjs", "scripts/bootstrap-codex-sync.sh"]) {
    write(path.join(source, file), fs.readFileSync(path.join(root, file)));
  }
  write(path.join(shared, "other", "SKILL.md"), "RemoteSkill");
  write(path.join(local, "personal", "SKILL.md"), "LocalSkill");
  execFileSync("sh", [path.join(source, "scripts", "bootstrap-codex-sync.sh"), vault, a.name], {
    cwd: a.home, env: a.env, timeout: 30000,
  });
  assert.ok(fs.existsSync(path.join(local, "codex-sync", "SKILL.md")));
  assert.deepEqual(read(a.config).skillSources.map(source => source.path), [local]);
  assert.equal(fs.readFileSync(path.join(local, "other", "SKILL.md"), "utf8"), "RemoteSkill");
  assert.equal(fs.readFileSync(path.join(shared, "personal", "SKILL.md"), "utf8"), "LocalSkill");
});
