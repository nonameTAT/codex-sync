// Real app-server processes, disposable stores, and a loopback-only Responses stub.
import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import zlib from "node:zlib";

const cli = fileURLToPath(new URL("../codexsync.mjs", import.meta.url));
const markers = data => JSON.stringify(data).match(/LAB_(?:ASK|REPLY)_[A-Za-z0-9]+/g) ?? [];
export const history = labels => labels.flatMap(label => ["LAB_ASK_" + label, "LAB_REPLY_" + label]);

export async function until(condition, message) {
  const end = Date.now() + 15000;
  while (Date.now() < end) {
    if (await condition()) return;
    await delay(30);
  }
  throw new Error("Timed out waiting for " + message);
}

function recorder() {
  const requests = [];
  let pause, release;
  let fault, reply;
  const server = http.createServer(async (req, res) => {
    try {
      if (req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end('{"data":[],"models":[]}');
        return;
      }
      assert.equal(req.method, "POST");
      assert.equal(req.url, "/v1/responses");
      const chunks = [];
      for await (const part of req) chunks.push(part);
      const bytes = Buffer.concat(chunks);
      const body = JSON.parse(req.headers["content-encoding"] === "zstd" ? zlib.zstdDecompressSync(bytes) : bytes);
      assert.ok(!body.previous_response_id, "A delta request cannot prove which turns were supplied.");
      assert.ok(Array.isArray(body.input), "The fixture requires full request input.");
      const input = markers(body.input);
      if (!reply) assert.match(input.at(-1) ?? "", /^LAB_ASK_[A-Za-z0-9]+$/);
      const n = requests.push(input);
      if (pause) await pause;
      const text = reply ? reply(body) : input.at(-1).replace("LAB_ASK_", "LAB_REPLY_");
      reply = undefined;
      const item = {
        id: "msg_" + n, type: "message", role: "assistant", status: "completed", phase: "final_answer",
        content: [{ type: "output_text", text, annotations: [] }],
      };
      const response = { id: "resp_" + n, object: "response", model: body.model, status: "in_progress", output: [] };
      const events = [
        { type: "response.created", response },
        { type: "response.output_item.added", output_index: 0, item: { ...item, status: "in_progress", content: [] } },
        { type: "response.output_text.delta", item_id: item.id, output_index: 0, content_index: 0, delta: text },
        { type: "response.output_item.done", output_index: 0, item },
        { type: "response.completed", response: { ...response, status: "completed", output: [item],
          usage: { input_tokens: 43, output_tokens: 5, total_tokens: 48 } } },
      ];
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(events.map((e, i) => "event: " + e.type + "\ndata: " +
        JSON.stringify({ ...e, sequence_number: i }) + "\n\n").join(""));
    } catch (err) {
      fault = err;
      res.writeHead(400).end("Invalid synthetic request");
    }
  });
  return {
    server, requests, check() { if (fault) throw fault; },
    respondOnce(fn) { reply = fn; },
    hold() {
      assert.ok(!pause);
      pause = new Promise(resolve => { release = resolve; });
    },
    resume() { release?.(); pause = release = undefined; },
  };
}

function profile(root, name, cwd, port) {
  const home = path.join(root, name);
  const vault = path.join(home, "vault");
  const env = {
    PATH: process.env.PATH, LANG: "C.UTF-8", TZ: "UTC", GIT_CONFIG_NOSYSTEM: "1",
    HOME: home, USERPROFILE: home, TMPDIR: path.join(home, "tmp"),
    CODEX_HOME: path.join(home, ".codex"), CODEX_SYNC_HOME: path.join(home, ".codex-sync"), CODEX_SYNC_NO_AGENT: "1",
    XDG_CONFIG_HOME: path.join(home, ".config"), XDG_CACHE_HOME: path.join(home, ".cache"),
    XDG_DATA_HOME: path.join(home, ".local", "share"),
    HTTP_PROXY: "http://127.0.0.1:9", HTTPS_PROXY: "http://127.0.0.1:9",
    NO_PROXY: "127.0.0.1,localhost,::1", DO_NOT_TRACK: "1", RUST_LOG: "warn",
  };
  for (const dir of [cwd, vault, env.TMPDIR, env.CODEX_HOME, env.CODEX_SYNC_HOME,
    env.XDG_CONFIG_HOME, env.XDG_CACHE_HOME, env.XDG_DATA_HOME]) fs.mkdirSync(dir, { recursive: true });
  const config = [
    'model = "gpt-5.4"', 'model_provider = "lab"', 'approval_policy = "on-request"',
    'sandbox_mode = "read-only"', 'check_for_update_on_startup = false',
    '[analytics]', 'enabled = false', '[feedback]', 'enabled = false',
    '[model_providers.lab]', 'name = "Synthetic recording stub"',
    'base_url = "http://127.0.0.1:' + port + '/v1"', 'wire_api = "responses"',
    'requires_openai_auth = false', 'supports_websockets = false',
    '[projects.' + JSON.stringify(cwd) + ']', 'trust_level = "trusted"', '',
  ].join("\n");
  fs.writeFileSync(path.join(env.CODEX_HOME, "config.toml"), config);
  const command = args => ["--no-warnings", cli, ...args, "--json"];
  const options = { env, cwd, encoding: "utf8", timeout: 20000 };
  const run = (...args) => JSON.parse(execFileSync(process.execPath, command(args), options));
  // Let the loopback server answer a discovery agent launched by the CLI.
  const runAsync = async (...args) => JSON.parse((await promisify(execFile)(process.execPath, command(args), options)).stdout);
  const rollout = id => {
    const sessions = path.join(env.CODEX_HOME, "sessions");
    const matches = fs.readdirSync(sessions, { recursive: true }).filter(p => p.endsWith(id + ".jsonl"));
    assert.equal(matches.length, 1, "Expected exactly one rollout for " + id);
    return path.join(sessions, matches[0]);
  };
  const bytes = id => fs.readFileSync(rollout(id));
  const events = id => {
    const text = bytes(id).toString("utf8");
    return text.slice(0, text.lastIndexOf("\n") + 1).split("\n").filter(Boolean).map(line => JSON.parse(line));
  };
  const messages = id => markers(events(id).filter(e => e.type === "response_item" &&
    e.payload.type === "message" && ["user", "assistant"].includes(e.payload.role)).map(e => e.payload.content));
  return { name, env, cwd, vault, run, runAsync, rollout, bytes, events, messages };
}

class Client {
  constructor(device, mock) {
    this.device = device;
    this.mock = mock;
    this.next = 0;
    this.inbox = [];
    this.log = "";
    this.proc = spawn("codex", ["app-server", "--listen", "stdio://"], { cwd: device.cwd, env: device.env });
    this.closed = new Promise(resolve => {
      this.proc.on("error", err => { this.failure = err; });
      this.proc.once("close", (code, signal) => { this.done = true; resolve({ code, signal }); });
    });
    this.proc.stdin.on("error", err => { this.failure = err; });
    this.proc.stderr.on("data", bytes => { this.log = (this.log + bytes).slice(-1800); });
    readline.createInterface({ input: this.proc.stdout }).on("line", line => {
      try {
        const m = JSON.parse(line);
        if (m.method && m.id != null) throw new Error("Unexpected app-server request " + m.method);
        if (m.id != null || m.method === "turn/completed"
          || (m.method === "item/completed" && m.params.item.type === "commandExecution")) this.inbox.push(m);
      } catch (err) { this.failure = err; }
    });
  }
  async receive(predicate, label) {
    let index;
    await until(() => {
      this.mock.check();
      if (this.failure) throw this.failure;
      if (this.done) throw new Error("app-server closed unexpectedly. " + this.log);
      index = this.inbox.findIndex(predicate);
      return index !== -1;
    }, label);
    return this.inbox.splice(index, 1)[0];
  }
  send(message) {
    this.proc.stdin.write(JSON.stringify(message) + "\n");
  }
  async rpc(method, params = {}) {
    const id = ++this.next;
    this.send({ id, method, params });
    const msg = await this.receive(m => m.id === id, method);
    if (msg.error) throw new Error(method + " " + JSON.stringify(msg.error));
    return msg.result;
  }
  async open() {
    await this.rpc("initialize", {
      clientInfo: { name: "codex_cli_rs", title: "Sync regression", version: "0.1.0" },
      capabilities: { experimentalApi: true },
    });
    this.send({ method: "initialized", params: {} });
    return this;
  }
  async close() {
    if (this.closing) return this.closing;
    this.closing = (async () => {
      this.proc.stdin.end();
      const timer = setTimeout(() => this.proc.kill("SIGKILL"), 8000);
      const status = await this.closed;
      clearTimeout(timer);
      assert.equal(status.code, 0, "Test app-server failed to exit cleanly " + JSON.stringify(status) + " " + this.log);
    })();
    return this.closing;
  }
  async list(method, params = {}) {
    const data = [], cursors = new Set();
    let cursor = null;
    do {
      const page = await this.rpc(method, { ...params, cursor, limit: 1 });
      data.push(...page.data);
      cursor = page.nextCursor;
      if (cursor) {
        assert.ok(!cursors.has(cursor) && cursors.size < 100, "Broken or repeated pagination cursor.");
        cursors.add(cursor);
      }
    } while (cursor);
    return data;
  }
  async assertLoadedIdle(threadId) {
    assert.ok((await this.list("thread/loaded/list")).includes(threadId), "Thread must still be loaded.");
    const { thread } = await this.rpc("thread/read", { threadId });
    assert.equal(thread.status.type, "idle");
  }
  async start(cwd = this.device.cwd) {
    const { thread } = await this.rpc("thread/start", { cwd, historyMode: "paginated",
      approvalPolicy: "on-request", sandbox: "read-only", ephemeral: false });
    assert.equal(thread.historyMode, "paginated");
    return thread.id;
  }
  async resume(threadId) {
    const response = await this.rpc("thread/resume", { threadId, excludeTurns: true });
    assert.equal(response.thread.id, threadId);
    return response;
  }
  async history(threadId) {
    const turns = await this.list("thread/turns/list", { threadId, itemsView: "full", sortDirection: "asc" });
    assert.equal(new Set(turns.map(t => t.id)).size, turns.length, "Duplicate turn IDs");
    return markers(turns.map(t => t.items));
  }
  async turn(threadId, label) {
    const n = this.mock.requests.length;
    const { turn } = await this.rpc("turn/start", { threadId, input: [{ type: "text", text: "LAB_ASK_" + label }] });
    const done = await this.receive(m => m.method === "turn/completed" && m.params.threadId === threadId &&
      m.params.turn.id === turn.id, "turn " + label);
    assert.equal(done.params.turn.status, "completed", JSON.stringify(done.params.turn.error));
    assert.equal(this.mock.requests.length, n + 1, "Expected exactly one full request.");
    return this.mock.requests[n];
  }
}

export function transfer(source, target) {
  const result = source.run("push");
  assert.equal(result.conversationErrors, 0);
  assert.equal(result.conversationConflicts, 0);
  assert.ok(result.conversationsPushed > 0);
  fs.cpSync(source.vault, target.vault, { recursive: true, force: true });
}

export async function isolated(test) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codex-sync-app-server-"));
  const mock = recorder();
  const clients = new Set();
  try {
    mock.server.listen(0, "127.0.0.1");
    await once(mock.server, "listening");
    const port = mock.server.address().port;
    const common = path.join(root, "project");
    const a = profile(root, "a", common, port);
    const b = profile(root, "b", common, port);
    const version = execFileSync("codex", ["--version"], {
      env: a.env, cwd: a.cwd, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8", timeout: 10000,
    }).trim();
    assert.match(version, /\b0\.178\.0$/, "This diagnostic is pinned to Codex CLI 0.178.0.");
    const connect = device => {
      const client = new Client(device, mock);
      clients.add(client);
      return client.open();
    };
    const bootstrap = await connect(b);
    assert.equal((await bootstrap.list("thread/list")).length, 0);
    await bootstrap.close();
    for (const d of [a, b]) {
      d.run("init", "--vault", d.vault, "--device", d.name, "--transport", "folder");
    }
    const result = await test({ root, a, b, connect, mock });
    mock.check();
    return result;
  } finally {
    mock.resume();
    const exits = await Promise.allSettled([...clients].map(c => c.close()));
    mock.server.closeAllConnections();
    mock.server.close();
    fs.rmSync(root, { recursive: true, force: true });
    const bad = exits.find(e => e.status === "rejected");
    if (bad) throw bad.reason;
  }
}
