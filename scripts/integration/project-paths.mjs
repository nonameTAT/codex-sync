// Two actual Codex stores. The only transport here is copying the synthetic vault.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { history, isolated, transfer } from "./app-server-fixture.mjs";

async function workingDirectory(client, threadId) {
  await client.rpc("thread/shellCommand", { threadId, command: "pwd", timeoutMs: 3000 });
  const { params } = await client.receive(msg => msg.method === "item/completed" &&
    msg.params.threadId === threadId && msg.params.item.type === "commandExecution", "pwd");
  assert.equal(params.item.exitCode, 0);
  const done = await client.receive(msg => msg.method === "turn/completed" &&
    msg.params.threadId === threadId && msg.params.turn.id === params.turnId, "pwd turn");
  assert.equal(done.params.turn.status, "completed");
  return params.item.aggregatedOutput.trim();
}

await isolated(async ({ a, b, connect }) => {
  const source = path.join(a.env.HOME, "code", "demo");
  const dest = path.join(b.env.HOME, "code", "different checkout");
  const other = path.join(b.env.HOME, "code", "demo");
  const sub = path.join("packages", "api");
  const next = path.join("packages", "ui");
  const git = (dir, ...args) => execFileSync("git",
    ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args],
    { cwd: dir, env: a.env, stdio: "pipe" });
  for (const name of [sub, next]) {
    fs.mkdirSync(path.join(source, name), { recursive: true });
    fs.writeFileSync(path.join(source, name, "file.txt"), "test");
  }
  git(source, "init", "-q", "-b", "main");
  git(source, "add", ".");
  git(source, "commit", "-qm", "first");
  git(source, "remote", "add", "origin", "https://example.invalid/org/demo.git");
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  for (const repo of [dest, other]) {
    git(path.dirname(dest), "clone", "--no-local", "-q", source, repo);
    git(repo, "remote", "set-url", "origin", "git@example.invalid:" + (repo === other ? "another" : "org") + "/demo.git");
  }
  git(dest, "commit", "-qm", "one commit ahead", "--allow-empty");
  const first = await connect(a);
  const id = await first.start(path.join(source, sub));
  await first.turn(id, "A1");
  await first.close();
  const original = a.bytes(id);
  transfer(a, b);
  fs.renameSync(source, source + ".offline");

  function pull(d) {
    const result = d.run("pull");
    assert.equal(result.conversationConflicts, 0);
    assert.equal(result.conversationErrors, 0);
    assert.equal(result.conversationsPulled, 1, JSON.stringify(result));
    assert.equal(result.projectsPending, 0);
  }
  pull(b);
  assert.equal(b.run("status").pendingProjects.length, 0);
  const projectIds = new Map();
  async function inspect(device, root, expected, labels, followup) {
    const c = await connect(device);
    const cwd = path.join(root, sub);
    const all = await c.list("thread/list");
    assert.deepEqual(all.map(t => t.id), [id]);
    assert.equal(all[0].cwd, cwd);
    assert.deepEqual((await c.list("thread/list", { cwd })).map(t => t.id), [id]);
    if (device === b) {
      const projects = (await c.list("project/list")).filter(p => p.roots.some(r => r.path === dest));
      assert.equal(projects.length, 1);
      const projectId = projects[0].id;
      if (projectIds.has(device)) assert.equal(projectId, projectIds.get(device));
      projectIds.set(device, projectId);
      assert.deepEqual((await c.list("thread/list", { projectId })).map(t => t.id), [id]);
    }
    const result = await c.resume(id);
    assert.equal(result.cwd, path.join(root, expected));
    assert.deepEqual(await c.history(id), history(labels));
    // A shell command writes its own events. Complete a normal turn after it
    // on the writing device so those events are inside the export boundary.
    if (followup === "B2") {
      assert.equal(await workingDirectory(c, id), cwd);
      await c.rpc("thread/settings/update", { threadId: id, cwd: path.join(root, next) });
    }
    if (expected === next || followup) assert.equal(await workingDirectory(c, id), path.join(root, next));
    if (followup) assert.deepEqual(await c.turn(id, followup), [...history(labels), "LAB_ASK_" + followup]);
    await c.close();
  }

  await inspect(b, dest, sub, ["A1"]);
  await inspect(b, dest, sub, ["A1"], "B2");
  transfer(b, a);
  const shared = () => fs.readFileSync(path.join(a.vault, "conversations", id, "canonical.jsonl"));
  const afterB = shared();
  assert.ok(afterB.subarray(0, original.length).equals(original));
  assert.ok(afterB.includes(path.join(source, next)), "B's new settings were not translated back");
  fs.renameSync(dest, dest + ".offline");
  fs.renameSync(source + ".offline", source);
  pull(a);
  await inspect(a, source, next, ["A1", "B2"], "A3");
  await inspect(a, source, next, ["A1", "B2", "A3"]);
  transfer(a, b);
  assert.ok(shared().subarray(0, afterB.length).equals(afterB));
  fs.renameSync(source, source + ".offline");
  fs.renameSync(dest + ".offline", dest);
  pull(b);
  await inspect(b, dest, next, ["A1", "B2", "A3"]);
  assert.equal(b.run("sync").conversationConflicts, 0);
  assert.ok(!fs.existsSync(path.join(b.vault, "conversations", id, "conflict.json")));
  console.log("Mapped project handoff passed listing, project membership, resume, pwd, restart and return sync.");
});

// Upgrade a pre-existing byte-identical copy whose paginated history has
// already been loaded. Then change an established binding a second time.
await isolated(async ({ a, b, connect }) => {
  const source = path.join(a.env.HOME, "original");
  const longer = path.join(b.env.HOME, "longer checkout name");
  const shorter = path.join(b.env.HOME, "new");
  for (const dir of [source, longer, shorter]) fs.mkdirSync(dir);
  const writer = await connect(a);
  const id = await writer.start(source);
  await writer.turn(id, "A1");
  await writer.turn(id, "A2");
  await writer.close();
  const original = a.bytes(id);
  transfer(a, b);
  for (const root of [source, longer, shorter]) {
    b.run("project", "map", "--from", source, "--to", root);
    assert.equal(b.run("pull").conversationsPulled, 1);
    const c = await connect(b);
    assert.deepEqual((await c.list("thread/list", { cwd: root })).map(t => t.id), [id]);
    assert.equal((await c.resume(id)).cwd, root);
    assert.deepEqual(await c.history(id), history(["A1", "A2"]));
    if (root === shorter) assert.deepEqual(await c.turn(id, "B3"), [...history(["A1", "A2"]), "LAB_ASK_B3"]);
    await c.close();
    if (root === source) fs.renameSync(source, source + ".offline");
  }
  transfer(b, a);
  fs.renameSync(source + ".offline", source);
  const result = a.run("pull");
  assert.equal(result.conversationConflicts, 0);
  assert.ok(a.bytes(id).subarray(0, original.length).equals(original));
  const verify = await connect(a);
  assert.equal((await verify.resume(id)).cwd, source);
  assert.deepEqual(await verify.history(id), history(["A1", "A2", "B3"]));
  await verify.close();
  console.log("Existing paginated history survived re-binding to longer and shorter paths.");
});

await isolated(async ({ a, b, connect }) => {
  const source = path.join(a.env.HOME, "repo");
  const dest = path.join(b.env.HOME, "renamed checkout");
  for (const dir of [source, dest]) fs.mkdirSync(dir);
  const writer = await connect(a);
  const id = await writer.start(source);
  await writer.turn(id, "P1");
  const child = (await writer.rpc("thread/fork", { threadId: id, cwd: source, excludeTurns: true })).thread.id;
  await writer.turn(child, "F2");
  await writer.close();
  const original = a.bytes(child);
  const base = a.events(child)[0].payload.history_base;
  assert.equal(base.end_byte_offset, a.bytes(id).length);
  b.run("project", "map", "--from", source, "--to", dest);
  transfer(a, b);
  const initial = b.run("pull");
  assert.equal(initial.conversationsPulled, 1, JSON.stringify(initial));
  assert.equal(initial.conversationsSkipped, 1, JSON.stringify(initial));
  const localSize = b.bytes(id).length;
  assert.notEqual(localSize, base.end_byte_offset);
  const parentReader = await connect(b);
  assert.deepEqual((await parentReader.list("thread/list")).map(t => t.id), [id]);
  await parentReader.resume(id);
  assert.deepEqual(await parentReader.history(id), history(["P1"]));
  const other = (await parentReader.rpc("thread/fork", { threadId: id, cwd: dest, excludeTurns: true })).thread.id;
  await parentReader.turn(other, "G2");
  await parentReader.close();
  const otherOriginal = b.bytes(other);
  assert.equal(b.events(other)[0].payload.history_base.end_byte_offset, localSize);

  const retry = b.run("pull");
  assert.equal(retry.conversationsPulled, 1, JSON.stringify(retry));
  assert.deepEqual(b.events(child)[0].payload.history_base, { ...base, end_byte_offset: localSize });
  const reader = await connect(b);
  assert.equal((await reader.resume(child)).cwd, dest);
  assert.deepEqual(await reader.history(child), history(["P1", "F2"]));
  assert.deepEqual(await reader.turn(child, "B3"), [...history(["P1", "F2"]), "LAB_ASK_B3"]);
  await reader.close();
  transfer(b, a);
  a.run("project", "map", "--from", dest, "--to", source);
  const back = a.run("pull");
  assert.equal(back.conversationConflicts, 0, JSON.stringify(back));
  assert.equal(back.conversationsPulled, 2, JSON.stringify(back));
  assert.ok(a.bytes(child).subarray(0, original.length).equals(original));
  assert.deepEqual(a.events(other)[0].payload.history_base, base);
  const verify = await connect(a);
  assert.equal((await verify.resume(child)).cwd, source);
  assert.deepEqual(await verify.history(child), history(["P1", "F2", "B3"]));
  assert.equal((await verify.resume(other)).cwd, source);
  assert.deepEqual(await verify.history(other), history(["P1", "G2"]));
  assert.deepEqual(await verify.turn(other, "A3"), [...history(["P1", "G2"]), "LAB_ASK_A3"]);
  await verify.close();
  transfer(a, b);
  const last = b.run("pull");
  assert.equal(last.conversationsPulled, 1, JSON.stringify(last));
  assert.ok(b.bytes(other).subarray(0, otherOriginal.length).equals(otherOriginal));
  const finalReader = await connect(b);
  assert.deepEqual((await finalReader.resume(other)).cwd, dest);
  assert.deepEqual(await finalReader.history(other), history(["P1", "G2", "A3"]));
  await finalReader.close();

  const moved = path.join(b.env.HOME, "a longer project name after initial import");
  fs.renameSync(dest, moved);
  for (const from of [source, dest]) b.run("project", "map", "--from", from, "--to", moved);
  const before = b.bytes(id);
  const completeChild = b.bytes(other);
  fs.appendFileSync(b.rollout(other), '{"type":');
  const blocked = b.run("pull");
  assert.match(blocked.warnings.join(" "), /dependent fork/);
  assert.ok(b.bytes(id).equals(before), "An unfinished child must block a parent prefix change");
  assert.ok(b.bytes(other).length > completeChild.length);
  fs.writeFileSync(b.rollout(other), completeChild);
  const rebound = b.run("pull");
  assert.equal(rebound.conversationsPulled, 3, JSON.stringify(rebound));
  const movedSize = b.bytes(id).length;
  assert.notEqual(movedSize, localSize);
  const afterMove = await connect(b);
  for (const [fork, labels] of [[child, ["P1", "F2", "B3"]], [other, ["P1", "G2", "A3"]]]) {
    assert.equal(b.events(fork)[0].payload.history_base.end_byte_offset, movedSize);
    assert.equal((await afterMove.resume(fork)).cwd, moved);
    assert.deepEqual(await afterMove.history(fork), history(labels));
  }
  await afterMove.close();
  assert.equal(b.run("sync").conversationConflicts, 0);
  console.log("Mapped fork retained the parent boundary, inherited turns and original shared prefix.");
});

await isolated(async ({ a, b, connect, mock }) => {
  const source = path.join(a.env.HOME, "code", "demo");
  const dest = path.join(b.env.HOME, "outside", "hidden-checkout");
  for (const dir of [source, dest]) {
    fs.mkdirSync(dir, { recursive: true });
    const git = (...args) => execFileSync("git", args, { cwd: dir, env: a.env, stdio: "pipe" });
    git("init", "-q", "-b", "main");
    git("remote", "add", "origin", "https://example.invalid/org/demo.git");
  }
  const writer = await connect(a);
  const id = await writer.start(source);
  await writer.turn(id, "A1");
  await writer.close();
  transfer(a, b);
  assert.equal(b.run("pull", "--no-agent").projectsPending, 1);
  // Use the real CLI with the pinned loopback provider even though discovery
  // skips the user's config. No real login or external model is involved.
  const bin = path.join(b.env.HOME, "bin");
  fs.mkdirSync(bin);
  const wrapper = path.join(bin, "codex");
  const args = ['model="gpt-5.4"', 'model_provider="lab"', 'model_providers.lab.name="Lab"',
    'model_providers.lab.base_url="http://127.0.0.1:' + mock.server.address().port + '/v1"',
    'model_providers.lab.wire_api="responses"', 'model_providers.lab.requires_openai_auth=false',
    'model_providers.lab.supports_websockets=false'];
  fs.writeFileSync(wrapper, [
    "#!/bin/sh", 'set -eu', '[ "$1" = exec ]', 'shift', 'export PATH="$LAB_PATH"',
    "exec codex exec " + args.map(arg => "-c '" + arg + "'").join(" ") + ' "$@"', "",
  ].join("\n"), { mode: 0o700 });
  b.env.LAB_PATH = b.env.PATH;
  b.env.PATH = bin + path.delimiter + b.env.PATH;
  b.env.CODEX_SYNC_NO_AGENT = "0";
  mock.respondOnce(body => {
    assert.equal(body.text.format.type, "json_schema");
    const text = body.input.find(item => item.role === "user" &&
      item.content.some(c => c.text?.includes("Locate local development workspaces"))).content.at(-1).text;
    assert.ok(!text.includes("LAB_ASK") && !text.includes("example.invalid") && !text.includes(id));
    const { projects } = JSON.parse(text.trim().split("\n").at(-1));
    assert.deepEqual(projects.map(p => p.name), ["demo"]);
    return JSON.stringify({ matches: [{ key: projects[0].key, paths: [dest] }] });
  });
  const result = await b.runAsync("pull");
  mock.check();
  assert.equal(result.conversationsPulled, 1, JSON.stringify(result));
  assert.equal(b.events(id)[0].payload.cwd, dest);
  assert.equal(mock.requests.length, 2);
  assert.equal(b.run("pull").projectsPending, 0);
  console.log("Real ephemeral Codex CLI returned a candidate that passed local Git verification.");
});
