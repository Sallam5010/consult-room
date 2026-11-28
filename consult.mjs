#!/usr/bin/env node
// Command-line door to the Consult Room, for Antigravity, Claude, or you.
//
//   node consult.mjs --task "Is PBKDF2 enough here?" [--title "..."] [--folder <project>] [--rounds 4]
//                    [--first claude|antigravity] [--claude-model claude-opus-5-5] [--claude-effort high]
//                    [--agy-model gemini-4-neon-high]
//   node consult.mjs --room <id> --say "What about PINs?" [--rounds 2]     continue a room
//   node consult.mjs --list                                                  list rooms
//   node consult.mjs --rule                                                  print the rule to paste into Antigravity
//   --wait-minutes 30   how long to wait for the turns (the talk itself carries on in the room after that)
//
// Starts the server if it isn't running, waits for the turns to finish, prints the new messages, and gives the room id
// so the talk can go on later. The conversation also shows live at http://127.0.0.1:4545/#<room id>.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const BASE = `http://127.0.0.1:${process.env.PORT || 4545}`;
const HERE = dirname(fileURLToPath(import.meta.url));
const NAMES = { claude: "Claude", antigravity: "Antigravity", owner: "Owner", system: "System" };

const { values: o } = parseArgs({
  options: {
    task: { type: "string" }, title: { type: "string" }, folder: { type: "string" }, rounds: { type: "string" },
    first: { type: "string" }, "claude-model": { type: "string" }, "claude-effort": { type: "string" },
    "agy-model": { type: "string" }, room: { type: "string" }, say: { type: "string" }, list: { type: "boolean" },
    "wait-minutes": { type: "string" }, rule: { type: "boolean" },
  },
});

// The rule for Antigravity, with this folder's real path filled in. Needs no server.
if (o.rule) {
  console.log(readFileSync(join(HERE, "ANTIGRAVITY-RULE.md"), "utf8").replaceAll("<consult-room>", HERE));
  process.exit(0);
}

async function call(path, body) {
  const res = await fetch(BASE + path, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {});
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

async function ensureServer() {
  try {
    await call("/api/rooms");
    return;
  } catch (e) {
    if (!/fetch failed|ECONNREFUSED/i.test(String(e.cause ?? e.message))) throw e;
  }
  spawn(process.execPath, [join(HERE, "server.mjs")], { detached: true, stdio: "ignore", windowsHide: true }).unref();
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 250));
    try {
      return void (await call("/api/rooms"));
    } catch {}
  }
  throw new Error("The consult room server did not start.");
}

const print = (m) => console.log(`\n=== ${NAMES[m.from] ?? m.from}${m.model ? ` (${m.model})` : ""} ===\n${m.text}`);

async function main() {
  await ensureServer();
  if (o.list) {
    for (const r of (await call("/api/rooms")).rooms) console.log(`${r.id}  ${r.title}  (${r.count} messages)`);
    return;
  }
  let id = o.room;
  if (!id) {
    if (!o.task) throw new Error('Give --task "..." (or --room <id> to continue one).');
    const room = await call("/api/rooms", {
      title: o.title || o.task.slice(0, 60),
      task: o.task,
      folder: o.folder || process.cwd(),
      first: o.first,
      claudeModel: o["claude-model"],
      claudeEffort: o["claude-effort"],
      agyModel: o["agy-model"],
    });
    id = room.id;
  } else if (o["claude-model"] || o["claude-effort"] || o["agy-model"]) {
    const { room } = await call(`/api/rooms/${id}`);
    await call(`/api/rooms/${id}/settings`, {
      claudeModel: o["claude-model"] ?? room.claudeModel,
      claudeEffort: o["claude-effort"] ?? room.claudeEffort,
      agyModel: o["agy-model"] ?? room.agyModel,
    });
  }
  if (o.say) await call(`/api/rooms/${id}/messages`, { from: "owner", text: o.say });

  const before = (await call(`/api/rooms/${id}`)).messages.length;
  console.log(`Room ${id} — watch live: ${BASE}/#${id}`);
  await call(`/api/rooms/${id}/run`, { rounds: Number(o.rounds) || 4 });
  // Wait for the turns, with a deadline; a failed check is retried a few times before giving up.
  const deadline = Date.now() + (Number(o["wait-minutes"]) || 30) * 60_000;
  let state = null;
  let failures = 0;
  let timedOut = false;
  for (;;) {
    await new Promise((r) => setTimeout(r, 3000));
    try {
      state = await call(`/api/rooms/${id}`);
      failures = 0;
      if (!state.running) break;
    } catch (e) {
      if (++failures >= 5) {
        console.error(`consult: lost the server (${e.message}); showing what was saved.`);
        break;
      }
    }
    if (Date.now() > deadline) {
      timedOut = true;
      break;
    }
  }
  state?.messages.slice(before).forEach(print);
  if (timedOut) console.log("\n(still talking: the time limit ran out; it carries on in the room)");
  console.log(`\n(room id: ${id} — continue with: node consult.mjs --room ${id} --say "...")`);
  if (!state) process.exit(1);
}

main().catch((e) => {
  console.error(`consult: ${e.message}`);
  process.exit(1);
});
