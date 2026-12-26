// See docs/app-server-tests.md for the two controls and the known failure on 0.3.0.
import assert from "node:assert/strict";
import { history, isolated, transfer, until } from "./app-server-fixture.mjs";

const args = process.argv.slice(2);
const baseline = args[0] === "--baseline";
assert.deepEqual(args, baseline ? ["--baseline"] : [], "The only supported option is --baseline.");

function pull(a, b, id) {
  const result = b.run("pull");
  assert.equal(result.conversationErrors, 0);
  assert.equal(result.conversationConflicts, 0);
  assert.equal(result.conversationsPulled, 1, "If import is now deferred, replace this baseline with a wait/release/retry test.");
  assert.ok(a.bytes(id).equals(b.bytes(id)), "Imported bytes differ.");
}

async function scenario(name) {
  return isolated(async ({ a, b, connect }) => {
    const sender = await connect(a);
    const id = await sender.start();
    assert.deepEqual(await sender.turn(id, "A1"), ["LAB_ASK_A1"]);
    await until(() => a.events(id).some(e => e.payload.type === "task_complete"), "A1 persisted");
    a.run("conversation", "select", id);
    transfer(a, b);
    pull(a, b, id);
    let receiver = await connect(b);
    await receiver.resume(id);
    await receiver.assertLoadedIdle(id);
    assert.deepEqual(await receiver.history(id), history(["A1"]));
    const shared = b.bytes(id);
    assert.deepEqual(await sender.turn(id, "A2"), [...history(["A1"]), "LAB_ASK_A2"]);
    await sender.close();
    assert.deepEqual(a.messages(id), history(["A1", "A2"]));
    transfer(a, b);
    await receiver.assertLoadedIdle(id);
    if (name === "released") await receiver.close();
    if (name !== "no-import") pull(a, b, id);
    else assert.ok(b.bytes(id).equals(shared));
    const before = b.messages(id);
    assert.deepEqual(before, history(name === "no-import" ? ["A1"] : ["A1", "A2"]));
    if (name === "released") {
      receiver = await connect(b);
      await receiver.resume(id);
    }
    await receiver.assertLoadedIdle(id);
    const request = await receiver.turn(id, "B3");
    await receiver.close();
    const saved = b.messages(id);
    const fresh = await connect(b);
    await fresh.resume(id);
    const paginated = await fresh.history(id);
    assert.deepEqual((await fresh.list("thread/list")).map(t => t.id), [id]);
    await fresh.close();
    assert.deepEqual(b.messages(id), saved, "Restart changed the saved turns.");
    const observed = { name, before, request, saved, paginated };
    console.log(JSON.stringify(observed));
    return observed;
  });
}

function expect(result, requestContext, savedHistory) {
  assert.deepEqual(result.request, [...history(requestContext), "LAB_ASK_B3"], result.name + " model context");
  assert.deepEqual(result.saved, history(savedHistory), result.name + " rollout after B exits");
  assert.deepEqual(result.paginated, history(savedHistory), result.name + " paginated history after restart");
}

expect(await scenario("released"), ["A1", "A2"], ["A1", "A2", "B3"]);
expect(await scenario("no-import"), ["A1"], ["A1", "B3"]);
const loaded = await scenario("loaded");
if (baseline) {
  expect(loaded, ["A1"], ["A1", "A2"]);
  console.log("REPRODUCED #1 (0.3.0 baseline). Both controls passed. The loaded import is unsafe.");
} else {
  expect(loaded, ["A1", "A2"], ["A1", "A2", "B3"]);
  console.log("The loaded import preserved the next request and saved history.");
}
