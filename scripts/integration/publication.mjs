// Hold model responses so the exporter sees a real, persisted in-progress turn.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { history, isolated, until } from "./app-server-fixture.mjs";

function assertAbsent(root, markers) {
  for (const name of fs.readdirSync(root, { recursive: true })) {
    const file = path.join(root, name);
    const content = fs.statSync(file).isFile() ? fs.readFileSync(file) : Buffer.alloc(0);
    for (const marker of markers) {
      assert.ok(!name.includes(marker) && !content.includes(marker), "Excluded marker in " + name);
    }
  }
}

await isolated(async ({ root, a, b, connect, mock }) => {
  const sender = await connect(a);
  const privatePath = path.join(root, "private-marker-dir");
  fs.mkdirSync(privatePath);
  const other = await sender.start(privatePath);
  await sender.turn(other, "PrivateOnly");
  a.run("conversation", "unselect", other);
  const hidden = [other, "private-marker-dir", "LAB_ASK_PrivateOnly", "LAB_REPLY_PrivateOnly"];
  const id = await sender.start();
  const canonical = path.join(a.vault, "conversations", id, "canonical.jsonl");

  async function whilePending(label, assertions) {
    const previous = mock.requests.length;
    mock.hold();
    const pending = sender.turn(id, label);
    try {
      await Promise.race([
        until(() => mock.requests.length > previous && a.bytes(id).includes("LAB_ASK_" + label), "persisted prompt"),
        pending.then(() => assert.fail("The mock must hold the request until the scan completes")),
      ]);
      assertions();
    } finally {
      mock.resume();
      await pending;
    }
    await until(() => a.events(id).at(-1)?.payload.type === "task_complete", "completed turn");
  }

  function transferAndCheck(excluded) {
    assertAbsent(a.vault, excluded);
    fs.cpSync(a.vault, b.vault, { recursive: true });
    for (const args of [["pull"], ["device", "report"], ["sync"]]) {
      b.run(...args);
      assertAbsent(b.vault, excluded);
    }
  }

  await whilePending("First", () => {
    const excluded = [...hidden, id, "LAB_ASK_First"];
    a.run("device", "report");
    assertAbsent(a.vault, excluded);
    a.run("sync");
    transferAndCheck(excluded);
  });
  a.run("sync");
  const completed = fs.readFileSync(canonical);
  assert.ok(completed.includes("LAB_REPLY_First"));
  await whilePending("Second", () => {
    a.run("sync");
    a.run("device", "report");
    assert.ok(fs.readFileSync(canonical).equals(completed));
    transferAndCheck([...hidden, "LAB_ASK_Second"]);
  });
  await sender.close();
  a.run("push");
  assert.ok(fs.readFileSync(canonical).equals(a.bytes(id)));
  transferAndCheck(hidden);
  const receiver = await connect(b);
  await receiver.resume(id);
  const labels = ["First", "Second"];
  assert.deepEqual(await receiver.history(id), history(labels));
  assert.deepEqual(await receiver.turn(id, "Followup"), [...history(labels), "LAB_ASK_Followup"]);
  await receiver.close();
  console.log("Automatic sync delivered completed turns to the next request and respected the excluded chat.");
});
