// Starts the real server on a spare port with a throwaway rooms folder and drives the HTTP API.
// No assistant is ever asked here. Run: node --test "test/*.test.mjs"
import { BLOCKED_NAME, BLOCKED_PAIR, OPEN, SETTINGS, VAULT, temp } from "./setup.mjs";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { spawn } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 4600 + Math.floor(Math.random() * 300);
const BASE = `http://127.0.0.1:${PORT}`;
const rooms = mkdtempSync(join(tmpdir(), "consult-server-"));
// PATH holds only Node's own folder: the server must start, and everything here must work, with neither assistant installed.
// Its own settings file too: one check here saves settings, and the other check files must not see that.
const settingsFile = join(temp("server-settings"), "settings.json");
copyFileSync(SETTINGS, settingsFile);
const env = { ...process.env, PORT: String(PORT), CONSULT_ROOMS: rooms, PATH: dirname(process.execPath), CONSULT_CONFIG: settingsFile };
delete env.Path;
let server;

const start = () => spawn(process.execPath, [join(ROOT, "server.mjs")], { env, stdio: ["ignore", "pipe", "pipe"] });
const exited = (child) => new Promise((ok) => child.on("exit", (code) => ok(code)));

async function call(path, body, headers = {}) {
  const res = await fetch(BASE + path, body ? { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) } : { headers });
  const text = await res.text();
  let data = text;
  try {
    data = JSON.parse(text);
  } catch {}
  return { status: res.status, data, headers: res.headers };
}

/** fetch() won't let a Host header be forged, so the raw client is used for that one check. */
const rawGet = (path, host) =>
  new Promise((ok, reject) => {
    request({ host: "127.0.0.1", port: PORT, path, headers: { host } }, (res) => {
      res.resume();
      res.on("end", () => ok(res.statusCode));
    }).on("error", reject).end();
  });

// A half-done build left by an "earlier run", to prove start-up recovery.
const STALE = "2026-01-01-stale-build-aaaa";
const OLD_PRIVATE = "2026-01-01-old-private-bbbb";
const OLD_GONE = "2026-01-01-old-gone-cccc";
before(async () => {
  mkdirSync(join(rooms, STALE));
  writeFileSync(join(rooms, STALE, "messages.jsonl"), "");
  writeFileSync(
    join(rooms, STALE, "meta.json"),
    JSON.stringify({ id: STALE, title: "Stale", task: "t", folder: "C:\\x", first: "claude", created: "2026-01-01T00:00:00.000Z", build: { kind: "parallel", stage: "parallel", paths: {}, branches: {} } }),
  );
  // A room made before its folder was marked private (or before the folder was removed).
  for (const [id, folder] of [[OLD_PRIVATE, join(VAULT, "app")], [OLD_GONE, join(rooms, "no-such-project")]]) {
    mkdirSync(join(rooms, id));
    writeFileSync(join(rooms, id, "messages.jsonl"), "");
    writeFileSync(join(rooms, id, "meta.json"), JSON.stringify({ id, title: id, task: "t", folder, first: "claude", created: "2026-01-01T00:00:00.000Z" }));
  }
  server = start();
  await new Promise((ok, reject) => {
    server.stdout.on("data", (d) => String(d).includes("consult room on") && ok());
    server.on("exit", (code) => reject(new Error(`server exited early (${code})`)));
  });
});
after(() => server?.kill());

test("health, and the page is served with a strict content policy", async () => {
  const health = await call("/api/health");
  assert.equal(health.status, 200);
  assert.equal(health.data.ok, true);
  assert.deepEqual(health.data.running, []);
  assert.deepEqual(health.data.tools, { claude: false, antigravity: false }); // neither is installed here, and it still runs
  assert.deepEqual((await call("/api/models")).data.antigravity, [["", "Default"]]);
  const page = await call("/");
  assert.equal(page.status, 200);
  const csp = page.headers.get("content-security-policy");
  assert.match(csp, /default-src 'self'/);
  assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval|https?:|\*/);
  assert.equal(page.headers.get("x-content-type-options"), "nosniff");
});

test("only the page's own files are served: nothing outside public/", async () => {
  for (const path of ["/server.mjs", "/../server.mjs", "/..%2fserver.mjs", "/%2e%2e/lib/agents.mjs", "/lib/agents.mjs", "/rooms", "/app.js/../../server.mjs"]) {
    assert.equal(await rawGet(path, `127.0.0.1:${PORT}`), 404, path);
  }
});

test("other websites can't drive it: wrong host and wrong origin are refused", async () => {
  assert.equal(await rawGet("/api/rooms", "evil.example"), 403);
  assert.equal(await rawGet("/api/rooms", `evil.example:${PORT}`), 403);
  assert.equal(await rawGet("/api/rooms", `127.0.0.1:${PORT}`), 200);
  const cross = await call("/api/rooms", { title: "x", task: "y", folder: ROOT }, { origin: "https://evil.example" });
  assert.equal(cross.status, 403);
  assert.equal((await call("/api/shutdown", {}, { origin: "https://evil.example" })).status, 403);
});

test("a build interrupted by an earlier run was marked failed at start-up, with a note", async () => {
  const { data } = await call(`/api/rooms/${STALE}`);
  assert.equal(data.room.build.stage, "failed");
  assert.match(data.messages.at(-1).text, /closed while they were building/);
});

test("the folder is checked again before every talk and build, not only when the room is made", async () => {
  for (const path of ["/run", "/build/start", "/build/continue", "/build/split"]) {
    const refused = await call(`/api/rooms/${OLD_PRIVATE}${path}`, { kind: "turns" });
    assert.equal(refused.status, 400, path);
    assert.match(refused.data.error, /private/, path);
  }
  assert.match((await call(`/api/rooms/${OLD_GONE}/run`, {})).data.error, /doesn't exist/);
  assert.deepEqual((await call("/api/health")).data.running, []);
  assert.deepEqual((await call(`/api/rooms/${OLD_PRIVATE}`)).data.messages, []); // the old room can still be opened and read
});

test("settings: read by the page, saved only from the page, checked before anything is written, in force at once", async () => {
  const page = { origin: BASE };
  const onDisk = () => JSON.parse(readFileSync(settingsFile, "utf8"));
  const start = onDisk();

  const shown = (await call("/api/settings")).data;
  assert.deepEqual(shown.blockedFolders, [VAULT]);
  assert.deepEqual(shown.blockedNames, [BLOCKED_NAME, BLOCKED_PAIR]);
  assert.equal(shown.claudeRestricted, true);
  assert.equal(shown.file, settingsFile);
  assert.equal(shown.tools.claude.ok, false);
  assert.match(shown.tools.claude.error, /isn't installed/);

  // Only the app's own page may save: a caller with no Origin (a script, a command line) or another site's is refused.
  const emptied = { blockedFolders: [], blockedNames: [], claudeRestricted: false };
  assert.equal((await call("/api/settings", emptied)).status, 403);
  assert.equal((await call("/api/settings", emptied, { origin: "https://evil.example" })).status, 403);
  assert.equal((await call("/api/settings", emptied, { origin: "null" })).status, 403);
  assert.deepEqual(onDisk(), start);

  // A save that can't be understood changes nothing, on disk or in force.
  for (const [bad, why] of [
    [{ blockedFolders: ["backups"] }, /Private folders must be/],
    [{ blockedFolders: [OPEN], blockedFolder: [] }, /is not a setting/],
    [{ claudeRestricted: "no" }, /must be on or off/],
    [{ claudePath: join(OPEN, "no-such-claude.exe") }, /Claude isn't at/],
    [{ agyPath: "agy.exe" }, /Antigravity program must be the program's full path/],
  ]) {
    const refused = await call("/api/settings", bad, page);
    assert.equal(refused.status, 400, JSON.stringify(bad));
    assert.match(refused.data.error, why);
  }
  assert.deepEqual(onDisk(), start);
  assert.equal((await call("/api/rooms", { title: "x", task: "y", folder: OPEN })).status, 201); // still an ordinary folder

  // A good save: only what was sent changes, it is on disk, and the folder is refused from that moment.
  const saved = await call("/api/settings", { blockedFolders: [VAULT, `"${OPEN}"`, ""] }, page);
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.data.blockedFolders, [VAULT, OPEN]);
  assert.deepEqual(onDisk(), { ...start, claudePath: "", agyPath: "", claudeRestricted: true, blockedFolders: [VAULT, OPEN] });
  assert.match((await call("/api/rooms", { title: "x", task: "y", folder: OPEN })).data.error, /private/);
  assert.match((await call("/api/rooms", { title: "x", task: "y", folder: join(VAULT, "app") })).data.error, /private/);

  // A save that changes nothing (an empty one included) stores nothing.
  const before = readFileSync(settingsFile, "utf8");
  assert.equal((await call("/api/settings", {}, page)).status, 200);
  assert.equal(readFileSync(settingsFile, "utf8"), before);

  // A private folder that isn't on the PC is still stored, and pointed out: it may be a spelling mistake.
  const typo = join(OPEN, "not-here");
  assert.deepEqual((await call("/api/settings", { blockedFolders: [VAULT, typo] }, page)).data.missingFolders, [typo]);

  // A program path: tried before it is stored, found at once, and no bar to later saves if the program goes away.
  const program = join(temp("server-program"), process.platform === "win32" ? "claude.exe" : "claude");
  writeFileSync(program, "");
  const pointed = await call("/api/settings", { claudePath: `"${program}"` }, page);
  assert.deepEqual(pointed.data.tools.claude, { ok: true, path: program });
  assert.equal((await call("/api/health")).data.tools.claude, true);
  rmSync(program);
  const later = await call("/api/settings", { blockedNames: [BLOCKED_NAME, BLOCKED_PAIR, "another"] }, page);
  assert.equal(later.status, 200);
  assert.equal(later.data.tools.claude.ok, false);
  if (process.platform === "win32") {
    const network = await call("/api/settings", { agyPath: "\\\\localhost\\c$\\Windows\\System32\\cmd.exe" }, page);
    assert.equal(network.status, 400);
  }

  // Put back, for the checks that follow.
  assert.equal((await call("/api/settings", { ...start, claudePath: "", agyPath: "", claudeRestricted: true }, page)).status, 200);
  assert.deepEqual((await call("/api/health")).data.tools, { claude: false, antigravity: false });
  assert.equal((await call("/api/rooms", { title: "x", task: "y", folder: OPEN })).status, 201);
  assert.match((await call("/api/rooms", { title: "x", task: "y", folder: VAULT })).data.error, /private/);
});

test("room life: create, validate, message, rename, archive, search, export, delete", async () => {
  assert.equal((await call("/api/rooms", { title: "", task: "y", folder: ROOT })).status, 400);
  assert.match((await call("/api/rooms", { title: "x", task: "y", folder: join(VAULT, "app") })).data.error, /private/);
  assert.match((await call("/api/rooms", { title: "x", task: "y", folder: join(ROOT, "no-such-folder") })).data.error, /doesn't exist/);

  const made = await call("/api/rooms", { title: "Pick a hash", task: "argon2id or PBKDF2?", folder: ROOT, first: "antigravity", claudeModel: "not-a-model" });
  assert.equal(made.status, 201);
  const { id } = made.data;
  assert.deepEqual([made.data.first, made.data.claudeModel], ["antigravity", ""]); // unknown models are dropped

  assert.equal((await call(`/api/rooms/${id}/messages`, { text: "  " })).status, 400);
  const said = await call(`/api/rooms/${id}/messages`, { from: "owner", text: "What about PINs?" });
  assert.equal(said.status, 201);
  assert.equal(said.data.from, "owner");

  assert.equal((await call(`/api/rooms/${id}/rename`, { title: " " })).status, 400);
  assert.equal((await call(`/api/rooms/${id}/rename`, { title: "Hashing staff passwords" })).data.title, "Hashing staff passwords");
  assert.equal((await call(`/api/rooms/${id}/archive`, { archived: true })).data.archived, true);

  const opened = await call(`/api/rooms/${id}`);
  assert.deepEqual([opened.data.room.title, opened.data.messages.length, opened.data.running, opened.data.speaker], ["Hashing staff passwords", 1, false, null]);

  const found = await call("/api/rooms?q=pins");
  assert.deepEqual(found.data.rooms.map((r) => r.id), [id]);
  assert.deepEqual(Object.keys(found.data.agents), ["claude", "antigravity"]);
  const listed = found.data.rooms[0];
  assert.deepEqual([listed.count, listed.running, listed.archived], [1, false, true]);

  const md = await call(`/api/rooms/${id}/export`);
  assert.match(md.headers.get("content-type"), /text\/markdown/);
  assert.match(md.headers.get("content-disposition"), new RegExp(`${id}\\.md`));
  assert.match(md.data, /# Hashing staff passwords[\s\S]*### Owner[\s\S]*What about PINs\?/);

  assert.equal((await call(`/api/rooms/${id}/build/merge`, {})).status, 409);
  assert.equal((await call(`/api/rooms/${id}/build/discard`, {})).status, 409);
  assert.equal((await call(`/api/rooms/${id}/build/start`, { kind: "parallel", claude: "a.js" })).status, 400);
  assert.equal((await call(`/api/rooms/${id}/stop`, {})).data.stopping, false);

  assert.equal((await call(`/api/rooms/${STALE}/delete`, {})).status, 409); // an open build must be discarded first
  assert.equal((await call(`/api/rooms/${id}/delete`, {})).status, 200);
  assert.equal((await call(`/api/rooms/${id}`)).status, 404);
  assert.equal((await call("/api/rooms/NOPE")).status, 404);
  assert.equal((await call("/api/nothing")).status, 404);
});

test("a page's event stream opens with the room's status", async () => {
  const made = await call("/api/rooms", { title: "Stream", task: "t", folder: ROOT });
  const res = await fetch(`${BASE}/api/events?room=${made.data.id}`);
  assert.match(res.headers.get("content-type"), /text\/event-stream/);
  const reader = res.body.getReader();
  const { value } = await reader.read();
  assert.match(new TextDecoder().decode(value), /event: status\ndata: {"running":false,"speaker":null}/);
  await reader.cancel();
});

test("a second copy leaves at once and doesn't touch any room", async () => {
  const before = readFileSync(join(rooms, STALE, "meta.json"), "utf8");
  const second = start();
  assert.equal(await exited(second), 1);
  assert.equal(readFileSync(join(rooms, STALE, "meta.json"), "utf8"), before);
  assert.equal((await call("/api/health")).status, 200);
});

test("shutdown stops the server cleanly", async () => {
  const gone = exited(server);
  assert.equal((await call("/api/shutdown", {})).status, 200);
  assert.equal(await gone, 0);
});
