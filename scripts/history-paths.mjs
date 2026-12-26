// The vault compares exact byte prefixes. A local Codex rollout can instead
// contain the receiving device's paths. Never publish that view as a new head.
import fs from "node:fs";
import path from "node:path";
import { availableDirectory, beneath, digest, mappedPath, pathKey } from "./project-paths.mjs";

export class HistoryDeferred extends Error {}

export function viewFile(config, id) {
  return path.join(path.dirname(config._configFile), "views", config.deviceId, digest(id) + ".json");
}

function matchesLocal(record, local) {
  return local && local.length >= record.localBytes && digest(local.subarray(0, record.localBytes)) === record.localHash;
}

export function readView(config, id, local) {
  const file = viewFile(config, id);
  if (!fs.existsSync(file)) return null;
  const record = JSON.parse(fs.readFileSync(file, "utf8"));
  if (record.id !== id || record.version !== 1) throw new HistoryDeferred("Invalid local path record.");
  // A crash between writing the new receipt and replacing the rollout can
  // leave the old version on disk. Only accept the exact pre-import bytes.
  if (record.previousHash && local && digest(local) === record.previousHash) return record.previous;
  return record;
}

export function makeView(id, rule, shared, local) {
  return {
    version: 1, id, from: rule.from, to: rule.to, key: rule.key,
    sharedBytes: shared.length, sharedHash: digest(shared),
    localBytes: local.length, localHash: digest(local),
  };
}

// Replace only the named tokens at the known paths. Preserve whitespace,
// numeric precision, escapes elsewhere, record order, CRLFs and messages.
function translateLine(line, keys, from, to, parentOffset) {
  const tokens = /"(?:[^"\\]|\\.)*"|[{}\[\]]|[^\s,:{}\[\]"]+/g;
  let result = "", start = 0;
  const next = () => tokens.exec(line)?.[0];
  function walk(token, field) {
    if (token === "{") {
      for (let key = next(); key && key !== "}"; key = next()) {
        const name = JSON.parse(key);
        // A literal key like "payload.cwd" is not a nested settings field.
        const part = !name || /[.\[\]]/.test(name) ? "?" : name;
        walk(next(), field ? field + "." + part : part);
      }
    } else if (token === "[") {
      for (let item = next(); item && item !== "]"; item = next()) walk(item, field + "[]");
    } else if (parentOffset != null && field === "payload.history_base.end_byte_offset") {
      if (Number(token) !== parentOffset) {
        result += line.slice(start, tokens.lastIndex - token.length) + String(parentOffset);
        start = tokens.lastIndex;
      }
    } else if (keys.has(field) && from !== to) {
      const value = JSON.parse(token);
      if (!beneath(from, value)) throw new HistoryDeferred("Workspace settings fall outside the mapped root.");
      const mapped = mappedPath(value, from, to);
      if (mapped !== value) {
        result += line.slice(start, tokens.lastIndex - token.length) + JSON.stringify(mapped);
        start = tokens.lastIndex;
      }
    }
  }
  walk(next(), "");
  return start ? result + line.slice(start) : line;
}

const header = new Set(["payload.cwd", "payload.runtime_workspace_roots[]"]);
const settings = new Set(["payload.thread_settings.cwd", "payload.thread_settings.runtime_workspace_roots[]"]);

// Translation and validation must agree even when JSON escapes a type name.
function* workspaceEvents(bytes) {
  for (let offset = 0; offset < bytes.length;) {
    const lf = bytes.indexOf(10, offset);
    const end = lf < 0 ? bytes.length : lf;
    const line = bytes.toString("utf8", offset, end);
    if (line.includes("session_meta") || line.includes("thread_settings_applied") || line.includes("\\u")) {
      const event = JSON.parse(line);
      if (event.type === "session_meta") {
        yield { line, offset, end, keys: header, workspace: event.payload };
      } else if (event.type === "event_msg" && event.payload?.type === "thread_settings_applied") {
        yield { line, offset, end, keys: settings, workspace: event.payload.thread_settings };
      }
    }
    offset = end + 1;
  }
}

export function translateHistory(bytes, from, to, parentOffset) {
  if (!bytes.length || (from === to && parentOffset == null)) return bytes;
  const chunks = [];
  let start = 0;
  for (const { line, offset, end, keys } of workspaceEvents(bytes)) {
    const local = translateLine(line, keys, from, to, keys === header ? parentOffset : null);
    if (line !== local) {
      chunks.push(bytes.subarray(start, offset), Buffer.from(local));
      start = end;
    }
  }
  return start ? Buffer.concat([...chunks, bytes.subarray(start)]) : bytes;
}

function verifiedPrefix(root, view) {
  const files = [path.join(root, "canonical.jsonl")];
  const heads = path.join(root, "heads");
  if (fs.existsSync(heads)) {
    for (const f of fs.readdirSync(heads)) if (f.endsWith(".jsonl")) files.push(path.join(heads, f));
  }
  for (const file of files) {
    if (!fs.existsSync(file)) continue;
    const original = fs.readFileSync(file).subarray(0, view.sharedBytes);
    if (original.length === view.sharedBytes && digest(original) === view.sharedHash) return original;
  }
  throw new HistoryDeferred("Shared prefix is unavailable or changed. Kept the local copy.");
}

export function restoreShared(root, local, view) {
  if (!view) return local;
  if (!matchesLocal(view, local)) {
    throw new HistoryDeferred("Mapped local history changed inside its verified prefix.");
  }
  const original = verifiedPrefix(root, view);
  if (local.length === view.localBytes) return original;
  const appended = local.subarray(view.localBytes);
  const wire = translateHistory(appended, view.to, view.from);
  if (!translateHistory(wire, view.from, view.to).equals(appended)) {
    throw new HistoryDeferred("New workspace settings cannot round-trip without data loss.");
  }
  return Buffer.concat([original, wire]);
}

export function checkWorkspace(rule, bytes) {
  // The client can use the header before applying the latest settings.
  // Earlier settings may legitimately reference directories that are gone.
  let initial, last;
  for (const { keys, workspace } of workspaceEvents(bytes)) {
    if (keys === header) initial ??= workspace;
    else last = workspace;
  }
  if (!initial?.cwd || !rule.cwd || pathKey(initial.cwd) !== pathKey(rule.cwd)) {
    throw new HistoryDeferred("The rendered working directory does not match the resolved project.");
  }
  const dirs = new Set();
  for (const workspace of [initial, last]) {
    if (workspace?.cwd != null) dirs.add(workspace.cwd);
    const roots = workspace?.runtime_workspace_roots ?? [];
    if (!Array.isArray(roots)) throw new HistoryDeferred("Invalid workspace roots.");
    for (const root of roots) dirs.add(root);
  }
  for (const dir of dirs) {
    if (!beneath(rule.to, dir) || !availableDirectory(rule.to, dir)) {
      throw new HistoryDeferred("The active workspace directory is unavailable.");
    }
  }
}
