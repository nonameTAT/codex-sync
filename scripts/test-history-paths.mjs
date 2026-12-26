import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { checkWorkspace, HistoryDeferred, makeView, restoreShared, translateHistory } from "./history-paths.mjs";

function lab(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codex-history-paths-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const to = path.join(root, "local");
  fs.mkdirSync(to);
  return { root, rule: { from: "D:\\project", to, cwd: to } };
}

const header = (cwd, roots = [cwd]) => JSON.stringify({
  type: "session_meta", payload: { id: "chat", cwd, runtime_workspace_roots: roots },
}).replace("session_meta", "session\\u005fmeta") + "\r\n";
const settings = cwd => JSON.stringify({
  type: "event_msg", payload: { type: "thread_settings_applied", thread_settings: { cwd, runtime_workspace_roots: [cwd] } },
}).replace("thread_settings_applied", "thread_settings\\u005fapplied") + "\r\n";

test("escaped event names map both ways while the original extended Windows prefix survives publication", t => {
  const { root, rule } = lab(t);
  const source = "\\\\?\\D:\\PROJECT";
  const message = '{"type":"response_item","payload":{"text":"session\\u005fmeta","n":9007199254740993}}\r\n';
  const shared = Buffer.from(header(source) + settings(source) + message);
  const local = translateHistory(shared, rule.from, rule.to);
  assert.equal(local.toString(), header(rule.to) + settings(rule.to) + message);
  checkWorkspace(rule, local);
  fs.writeFileSync(path.join(root, "canonical.jsonl"), shared);
  const view = makeView("chat", rule, shared, local);
  const updated = Buffer.concat([local, Buffer.from(settings(path.join(rule.to, "sub")))]);
  assert.equal(restoreShared(root, updated, view).toString(), shared.toString() + settings("D:\\project\\sub"));
});

test("the rendered header must match the resolved cwd even when both directories exist", t => {
  const { rule } = lab(t);
  const other = path.join(rule.to, "other");
  fs.mkdirSync(other);
  assert.throws(() => checkWorkspace(rule, Buffer.from(header(other))), /resolved project/);
});

test("header roots cannot be missing or escape the project through a symlink", t => {
  const { rule, root } = lab(t);
  const nested = path.join(rule.to, "nested");
  const bytes = Buffer.from(header(rule.to, [rule.to, nested]));
  assert.throws(() => checkWorkspace(rule, bytes), HistoryDeferred);
  fs.symlinkSync(root, nested, process.platform === "win32" ? "junction" : "dir");
  assert.throws(() => checkWorkspace(rule, bytes), HistoryDeferred);
  assert.throws(() => checkWorkspace(rule, Buffer.concat([bytes, Buffer.from(settings(rule.to))])), HistoryDeferred);
});

test("validate the final escaped settings but allow superseded directories to be absent", t => {
  const { rule } = lab(t);
  const initial = header(rule.to) + settings(path.join(rule.to, "gone"));
  assert.throws(() => checkWorkspace(rule, Buffer.from(initial)), /active workspace/);
  checkWorkspace(rule, Buffer.from(initial + settings(rule.to)));
});
