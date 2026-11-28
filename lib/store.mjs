// Rooms on disk: <dir>/<id>/meta.json (the task and settings) and messages.jsonl (one message per line).
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { label } from "./agents.mjs";

const ID = /^[a-z0-9-]{1,80}$/;
const TRASH = ".trash"; // not a valid room id, so the list never shows it

export function slug(title) {
  const base = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "room";
  return `${new Date().toISOString().slice(0, 10)}-${base}-${randomBytes(2).toString("hex")}`;
}

/** A room as a Markdown document: the task, then every message; diffs as fenced code. */
export function toMarkdown(room, messages) {
  const fence = (text) => "`".repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map((m) => m[0].length + 1)));
  const parts = [`# ${room.title}`, "", `- Project folder: \`${room.folder}\``, `- Created: ${room.created}`, "", "## Task", "", room.task, "", "## Conversation"];
  for (const m of messages) {
    const when = String(m.ts ?? "").replace("T", " ").slice(0, 16);
    if (m.kind === "diff") {
      const f = fence(m.text);
      parts.push("", `### Changes by ${label({ from: m.who })} (${when})`, "", `${f}diff`, m.text, f);
    } else parts.push("", `### ${label(m)}${m.model ? ` (${m.model})` : ""} (${when})`, "", m.text);
  }
  return `${parts.join("\n")}\n`;
}

export function createStore(dir) {
  mkdirSync(dir, { recursive: true });
  const metaPath = (id) => join(dir, id, "meta.json");
  const logPath = (id) => join(dir, id, "messages.jsonl");

  const has = (id) => typeof id === "string" && ID.test(id) && existsSync(metaPath(id));
  const readMeta = (id) => JSON.parse(readFileSync(metaPath(id), "utf8"));

  /** Written to a side file and swapped in, so a crash mid-write never leaves half a meta.json. */
  function writeMeta(id, meta) {
    const tmp = `${metaPath(id)}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(meta, null, 2));
    try {
      renameSync(tmp, metaPath(id));
    } catch {
      writeFileSync(metaPath(id), JSON.stringify(meta, null, 2)); // the swap can be refused while a scanner holds the file
      rmSync(tmp, { force: true });
    }
    return meta;
  }

  /** The one way to change a room's settings: read, apply, write, in a single synchronous step. */
  const updateMeta = (id, change) => {
    const meta = readMeta(id);
    return writeMeta(id, { ...meta, ...(typeof change === "function" ? change(meta) : change) });
  };

  const rawLog = (id) => (existsSync(logPath(id)) ? readFileSync(logPath(id), "utf8") : "");

  /** A line cut short by a crash is skipped instead of breaking the whole room. */
  function readMessages(id) {
    const messages = [];
    for (const line of rawLog(id).split("\n")) {
      if (!line.trim()) continue;
      try {
        messages.push(JSON.parse(line));
      } catch {}
    }
    return messages;
  }

  function addMessage(id, from, text, extra = {}) {
    const m = { id: randomBytes(6).toString("hex"), ts: new Date().toISOString(), from, text, ...extra };
    appendFileSync(logPath(id), `${JSON.stringify(m)}\n`);
    return m;
  }

  function create(fields) {
    const id = slug(fields.title);
    mkdirSync(join(dir, id));
    writeFileSync(logPath(id), "");
    return writeMeta(id, { id, ...fields, created: new Date().toISOString() });
  }

  /** Every room, newest first. `query` keeps rooms whose title, task or messages contain it. */
  function list(query = "") {
    const q = query.trim().toLowerCase();
    const rooms = [];
    for (const id of readdirSync(dir)) {
      if (!has(id)) continue;
      try {
        const meta = readMeta(id);
        // ponytail: a plain scan of every room's messages per search; index it if there are ever thousands of rooms
        const words = q ? [meta.title, meta.task, ...readMessages(id).filter((m) => m.kind !== "diff").map((m) => m.text)] : [];
        if (q && !words.join("\n").toLowerCase().includes(q)) continue;
        rooms.push({ ...meta, count: rawLog(id).split("\n").filter(Boolean).length });
      } catch {} // an unreadable room is left out of the list rather than breaking it
    }
    return rooms.sort((a, b) => String(b.created).localeCompare(String(a.created)));
  }

  /** Deleting moves the room aside (rooms/.trash) so a slip can be undone by hand. */
  function remove(id) {
    mkdirSync(join(dir, TRASH), { recursive: true });
    renameSync(join(dir, id), join(dir, TRASH, `${id}-${Date.now()}`));
  }

  return { has, readMeta, updateMeta, readMessages, addMessage, create, list, remove };
}
