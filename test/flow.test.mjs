// Whole talks and builds, run through the real server and real git, with a stand-in script in place of the two
// assistants (test/fake-agent.mjs). Nothing here reaches a model. Run: node --test "test/*.test.mjs"
import { SETTINGS, temp } from "./setup.mjs";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { execFileSync, spawn } from "node:child_process";
import { copyFileSync, existsSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const PORT = 4900 + Math.floor(Math.random() * 90);
const BASE = `http://127.0.0.1:${PORT}`;
const worktrees = temp("worktrees");
const repo = temp("repo");
const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
let server;

async function call(path, body) {
  const res = await fetch(BASE + path, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {});
  return { status: res.status, data: await res.json() };
}

/** Wait until the room has finished what it is doing, then return it. */
async function settle(id, seconds = 40) {
  for (let i = 0; i < seconds * 10; i++) {
    const { data } = await call(`/api/rooms/${id}`);
    if (!data.running) return data;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("the room never finished");
}

async function newRoom(title, task, first = "claude") {
  const { status, data } = await call("/api/rooms", { title, task, folder: repo, first });
  assert.equal(status, 201, JSON.stringify(data));
  return data.id;
}

const texts = (room) => room.messages.map((m) => `${m.from}${m.kind ? `/${m.kind}` : ""}: ${m.text}`);

before(async () => {
  git("init", "-q", "-b", "main");
  writeFileSync(join(repo, "README.md"), "a project\n");
  git("add", "-A");
  git("-c", "user.name=test", "-c", "user.email=test@localhost", "commit", "-q", "-m", "start");
  // Its own settings file: one check here saves settings, and the other check files must not see that.
  const settings = join(temp("flow-settings"), "settings.json");
  copyFileSync(SETTINGS, settings);
  const env = { ...process.env, PORT: String(PORT), CONSULT_ROOMS: temp("rooms"), CONSULT_WORKTREES: worktrees, CONSULT_AGENT_SCRIPT: join(HERE, "fake-agent.mjs"), CONSULT_CONFIG: settings };
  server = spawn(process.execPath, [join(HERE, "..", "server.mjs")], { env, stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((ok, reject) => {
    server.stdout.on("data", (d) => String(d).includes("consult room on") && ok());
    server.on("exit", (code) => reject(new Error(`server exited early (${code})`)));
  });
});
after(async () => {
  // Asked to close rather than killed, so it leaves the way it does in real use (and its coverage is recorded).
  const gone = new Promise((ok) => server.on("exit", ok));
  await call("/api/shutdown", {}).catch(() => server.kill());
  await gone;
});

test("a talk alternates, starting with the chosen side, and stops as soon as both agree", async () => {
  const id = await newRoom("Talk", "Decide something. FAKE:agree", "antigravity");
  assert.equal((await call(`/api/rooms/${id}/run`, { rounds: 8 })).status, 202);
  const room = await settle(id);
  assert.deepEqual(room.messages.map((m) => [m.from, m.model, m.text.endsWith("AGREED")]), [["antigravity", "default", true], ["claude", "default", true]]);

  // The owner speaking reopens it: both must agree again.
  await call(`/api/rooms/${id}/messages`, { text: "One more thing." });
  await call(`/api/rooms/${id}/run`, { rounds: 8 });
  assert.deepEqual((await settle(id)).messages.map((m) => m.from), ["antigravity", "claude", "owner", "antigravity", "claude"]);

  // The model lists come from the programs themselves, and a room only keeps models that are on them.
  const models = (await call("/api/models")).data;
  assert.deepEqual(models.antigravity, [["", "Default"], ["fake-fast", "Fake Fast"], ["fake-big", "Fake Big"]]);
  const set = (await call(`/api/rooms/${id}/settings`, { claudeModel: "claude-haiku-5-5", claudeEffort: "low", agyModel: "fake-big" })).data;
  assert.deepEqual([set.claudeModel, set.claudeEffort, set.agyModel], ["claude-haiku-5-5", "low", "fake-big"]);
  assert.equal((await call(`/api/rooms/${id}/settings`, { agyModel: "--dangerous" })).data.agyModel, "");
});

test("the lock-down switch in Settings reaches Claude's very next turn, with no restart", async () => {
  const save = (body) => fetch(`${BASE}/api/settings`, { method: "POST", headers: { "content-type": "application/json", origin: BASE }, body: JSON.stringify(body) });
  const said = async (id) => (await settle(id)).messages.at(-1).text;
  const id = await newRoom("Flags", "Say how you were started. FAKE:flags");
  await call(`/api/rooms/${id}/run`, { rounds: 1 });
  assert.equal(await said(id), "claude ran locked down.");

  assert.equal((await save({ claudeRestricted: false })).status, 200);
  await call(`/api/rooms/${id}/messages`, { text: "Again." });
  await call(`/api/rooms/${id}/run`, { rounds: 1 });
  assert.equal(await said(id), "antigravity ran open."); // Antigravity never gets Claude's flag
  await call(`/api/rooms/${id}/run`, { rounds: 1 });
  assert.equal(await said(id), "claude ran open.");

  assert.equal((await save({ claudeRestricted: true })).status, 200);
  await call(`/api/rooms/${id}/run`, { rounds: 2 });
  assert.equal((await settle(id)).messages.at(-1).text, "claude ran locked down.");
});

test("a talk under way stops before its next turn when its folder is made private", async () => {
  const save = (body) => fetch(`${BASE}/api/settings`, { method: "POST", headers: { "content-type": "application/json", origin: BASE }, body: JSON.stringify(body) });
  const { blockedFolders } = (await call("/api/settings")).data;
  const id = await newRoom("Closing", "Keep talking. Never agree.");
  await call(`/api/rooms/${id}/run`, { rounds: 12 });
  assert.equal((await save({ blockedFolders: [...blockedFolders, repo] })).status, 200);
  try {
    const room = await settle(id);
    assert.match(room.messages.at(-1).text, /private/);
    assert.equal(room.messages.at(-1).from, "system");
    assert.ok(room.messages.length < 12, `stopped early, after ${room.messages.length - 1} turn(s)`);
    assert.equal((await call(`/api/rooms/${id}/run`, { rounds: 2 })).status, 400); // and it can't be started again
  } finally {
    assert.equal((await save({ blockedFolders })).status, 200);
  }
  assert.equal((await call(`/api/rooms/${id}/run`, { rounds: 1 })).status, 202); // open again once it is taken off the list
  await settle(id);
});

test("Stop ends a turn that is under way: nothing is said, and the room is free again", async () => {
  const id = await newRoom("Stop", "Think for a long time. FAKE:claude:slow");
  await call(`/api/rooms/${id}/run`, { rounds: 4 });
  await new Promise((r) => setTimeout(r, 500));
  const during = (await call(`/api/rooms/${id}`)).data;
  assert.deepEqual([during.running, during.speaker], [true, "claude"]);
  assert.equal((await call(`/api/rooms/${id}/run`, { rounds: 2 })).status, 409);
  assert.equal((await call(`/api/rooms/${id}/delete`, {})).status, 409);
  assert.equal((await call(`/api/rooms/${id}/stop`, {})).data.stopping, true);
  const room = await settle(id, 10);
  assert.deepEqual(room.messages, []);
  assert.deepEqual((await call("/api/health")).data.running, []);
});

test("parallel build: each builds its own files on a copy, the parts are merged and reviewed, then merged into the project", async () => {
  const id = await newRoom("Parallel build", "Add two files. FAKE:agree FAKE:claude:write=a.txt FAKE:antigravity:write=b.txt");
  const start = { kind: "parallel", claude: "a.txt", antigravity: "b.txt", rounds: 6 };
  const [one, two] = await Promise.all([call(`/api/rooms/${id}/build/start`, start), call(`/api/rooms/${id}/build/start`, start)]);
  assert.deepEqual([one.status, two.status].sort(), [202, 409]); // two quick presses start one build, not two
  const room = await settle(id);
  const said = texts(room).join("\n");
  assert.equal(room.room.build.stage, "ready", said);

  // Before anyone edits, they settle one written list of details; both then build with that list in hand.
  assert.deepEqual(room.messages.filter((m) => m.from !== "system").slice(0, 3).map((m) => [m.from, m.text.split("\n")[0]]), [["claude", "Agreed details"], ["antigravity", "That list stands."], ["claude", "That list stands."]]);
  assert.match(room.room.build.details, /^Agreed details\n- fake-list from claude/);
  assert.match(said, /Details settled[\s\S]*claude: claude wrote a\.txt \(details seen\)/);
  assert.match(said, /antigravity: antigravity wrote b\.txt \(details seen\)/);
  assert.deepEqual(room.messages.filter((m) => m.kind === "start").map((m) => m.text.split(".")[0]), ["Build started (in parallel) from main @ " + git("rev-parse", "--short=7", "HEAD"), "Details settled"]);
  assert.equal(room.messages.filter((m) => m.kind === "diff").length, 2);
  assert.match(said, /Both parts merged[\s\S]*Both say it's done\. 2 file\(s\) changed/);

  // Until Merge, the project itself is untouched.
  assert.equal(existsSync(join(repo, "a.txt")), false);
  assert.equal(git("status", "--porcelain"), "");
  assert.equal((await call(`/api/rooms/${id}/delete`, {})).status, 409);

  const merged = await call(`/api/rooms/${id}/build/merge`, {});
  assert.equal(merged.data.build?.stage, "merged", JSON.stringify(merged.data));
  assert.equal(existsSync(join(repo, "a.txt")) && existsSync(join(repo, "b.txt")), true);
  assert.equal(git("log", "-1", "--format=%s"), "Consult room: Parallel build");
  assert.equal(git("branch", "--format=%(refname:short)"), "main"); // the build's branches are gone
  assert.deepEqual(readdirSync(worktrees), []); // and so are its copies
  assert.equal((await call(`/api/rooms/${id}/build/merge`, {})).status, 409);
});

test("a file edited outside what was agreed pauses the build until the owner decides", async () => {
  const id = await newRoom("Ownership", "Add a file. FAKE:agree FAKE:claude:write=elsewhere.txt");
  await call(`/api/rooms/${id}/build/start`, { kind: "parallel", claude: "mine/**", antigravity: "b.txt", rounds: 4 });
  let room = await settle(id);
  assert.equal(room.room.build.stage, "check", texts(room).join("\n"));
  assert.match(texts(room).join("\n"), /outside what was agreed:\nClaude: elsewhere\.txt/);
  assert.match(texts(room).join("\n"), /system\/diff: \(no changes\)/); // Antigravity's part was empty

  assert.equal((await call(`/api/rooms/${id}/build/continue`, { rounds: 4 })).status, 202);
  room = await settle(id);
  assert.equal(room.room.build.stage, "ready", texts(room).join("\n"));

  assert.equal((await call(`/api/rooms/${id}/build/discard`, {})).data.build.stage, "discarded");
  assert.equal(existsSync(join(repo, "elsewhere.txt")), false);
  assert.equal(git("branch", "--format=%(refname:short)"), "main");
  assert.deepEqual(readdirSync(worktrees), []);
  assert.equal((await call(`/api/rooms/${id}/delete`, {})).status, 200); // nothing open any more
});

test("taking turns: the build ends when both have nothing left to change", async () => {
  const id = await newRoom("Turns", "Add a file. FAKE:agree FAKE:antigravity:write=notes/c.txt", "antigravity");
  await call(`/api/rooms/${id}/build/start`, { kind: "turns", rounds: 8 });
  const room = await settle(id);
  assert.equal(room.room.build.stage, "ready", texts(room).join("\n"));
  // Three messages settle the details; then the room's first speaker builds, and it ends when both change nothing.
  assert.deepEqual(room.messages.filter((m) => m.from !== "system").map((m) => m.from), ["antigravity", "claude", "antigravity", "antigravity", "claude", "antigravity"]);
  assert.match(texts(room).join("\n"), /antigravity: antigravity wrote notes\/c\.txt \(details seen\)/);
  assert.equal(room.messages.filter((m) => m.kind === "diff").length, 1);
  await call(`/api/rooms/${id}/build/discard`, {});
  assert.deepEqual(readdirSync(worktrees), []);
});

test("a build stops at once if an assistant writes git or tool settings", async () => {
  const id = await newRoom("Settings", "FAKE:claude:write=.vscode/tasks.json");
  await call(`/api/rooms/${id}/build/start`, { kind: "turns", rounds: 4 });
  const room = await settle(id);
  assert.equal(room.room.build.stage, "failed", texts(room).join("\n"));
  assert.match(room.messages.at(-1).text, /Claude changed git or tool settings \(\.vscode\/\)/);
  assert.equal(room.messages.some((m) => m.kind === "diff"), false); // it was never committed
  assert.equal((await call(`/api/rooms/${id}/build/continue`, {})).status, 409);
  assert.equal((await call(`/api/rooms/${id}/build/discard`, {})).data.build.stage, "discarded");
  assert.equal(existsSync(join(repo, ".vscode")), false);
  assert.deepEqual(readdirSync(worktrees), []);
});

test("no one edits until the details are settled: if they can't agree, the build waits for the owner", async () => {
  const id = await newRoom("Details", "Build a thing. FAKE:nodetails FAKE:claude:write=early.txt");
  await call(`/api/rooms/${id}/build/start`, { kind: "turns", rounds: 4 });
  let room = await settle(id);
  assert.deepEqual([room.room.build.stage, room.room.build.stoppedAt], ["stopped", "details"], texts(room).join("\n"));
  assert.equal(room.messages.filter((m) => m.from !== "system").length, 6); // they had their turns
  assert.match(room.messages.at(-1).text, /haven't settled the details yet, so nothing has been edited/);
  assert.deepEqual(readdirSync(worktrees), []); // no copy was even made
  assert.equal(git("branch", "--format=%(refname:short)"), "main");
  assert.equal(room.messages.some((m) => m.kind === "diff"), false);

  // The owner can step in and let them go on from the same step.
  await call(`/api/rooms/${id}/messages`, { text: "Use early.txt." });
  assert.equal((await call(`/api/rooms/${id}/build/continue`, {})).status, 202);
  room = await settle(id);
  assert.equal(room.room.build.stoppedAt, "details");
  assert.equal((await call(`/api/rooms/${id}/build/discard`, {})).data.build.stage, "discarded");
  assert.equal(existsSync(join(repo, "early.txt")), false);
});

test("build mode needs a git repository", async () => {
  const { data } = await call("/api/rooms", { title: "No git", task: "x", folder: temp("plain") });
  const started = await call(`/api/rooms/${data.id}/build/start`, { kind: "turns" });
  assert.equal(started.status, 400);
  assert.match(started.data.error, /git repository/);

  // A brand-new repository with nothing saved yet gets a plain reason, not a git error.
  const fresh = temp("fresh");
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: fresh });
  const room = await call("/api/rooms", { title: "Fresh", task: "x", folder: fresh });
  assert.match((await call(`/api/rooms/${room.data.id}/build/start`, { kind: "turns" })).data.error, /no commit yet/);
});
