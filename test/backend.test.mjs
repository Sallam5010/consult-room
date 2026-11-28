// Checks for storage, live reply reading and restart recovery. Run: node --test "test/*.test.mjs"
import "./setup.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { appendFileSync, existsSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildPrompt } from "../lib/agents.mjs";
import { agreedDetails, detailsPrompt, recoverBuild, settingsTouched } from "../lib/build.mjs";
import { createLive } from "../lib/live.mjs";
import { createStore, toMarkdown } from "../lib/store.mjs";
import { createParser, describeTool, lineBuffer } from "../lib/stream.mjs";

const tempStore = () => {
  const dir = mkdtempSync(join(tmpdir(), "consult-test-"));
  return { dir, store: createStore(dir) };
};
const room = { title: "Pick a hash", task: "argon2id or PBKDF2?", folder: "C:\\x", first: "claude" };

// ---- storage ----
test("a room is saved, read back, changed and listed", () => {
  const { store } = tempStore();
  const made = store.create(room);
  assert.match(made.id, /^\d{4}-\d\d-\d\d-pick-a-hash-[0-9a-f]{4}$/);
  assert.equal(store.has(made.id), true);
  store.addMessage(made.id, "claude", "argon2id", { model: "default" });
  assert.equal(store.updateMeta(made.id, { title: "Hashing" }).task, room.task);
  assert.equal(store.updateMeta(made.id, (m) => ({ archived: !m.archived })).archived, true);
  const [listed] = store.list();
  assert.deepEqual([listed.title, listed.count, listed.archived], ["Hashing", 1, true]);
});

test("a message line cut short by a crash is skipped, the rest still load", () => {
  const { dir, store } = tempStore();
  const { id } = store.create(room);
  store.addMessage(id, "claude", "one");
  appendFileSync(join(dir, id, "messages.jsonl"), '{"id":"x","from":"antigr');
  assert.deepEqual(store.readMessages(id).map((m) => m.text), ["one"]);
});

test("search looks in the title, the task and the messages", () => {
  const { store } = tempStore();
  const a = store.create(room);
  const b = store.create({ ...room, title: "Camera pipeline", task: "audit it" });
  store.addMessage(b.id, "antigravity", "the Drizzle kernel is isotropic");
  assert.deepEqual(store.list("DRIZZLE").map((r) => r.id), [b.id]);
  assert.deepEqual(store.list("pbkdf2").map((r) => r.id), [a.id]);
  assert.equal(store.list("nothing-like-this").length, 0);
  assert.equal(store.list("").length, 2);
  // Only the words are searched, not how the file stores them: field names and dates match nothing.
  for (const noise of ["antigravity", "from", '"text"', new Date().toISOString().slice(0, 4)]) assert.equal(store.list(noise).length, 0, noise);
  store.addMessage(a.id, "claude", 'line one\nsays "quoted"');
  assert.deepEqual(store.list('says "quoted"').map((r) => r.id), [a.id]);
});

test("ids that could leave the rooms folder are never rooms; a broken room doesn't break the list", () => {
  const { dir, store } = tempStore();
  const { id } = store.create(room);
  for (const bad of ["..", "../x", "a/b", "A", "", null, ".trash"]) assert.equal(store.has(bad), false);
  writeFileSync(join(dir, id, "meta.json"), "{not json");
  assert.deepEqual(store.list(), []);
});

test("deleting moves the room aside instead of destroying it", () => {
  const { dir, store } = tempStore();
  const { id } = store.create(room);
  store.remove(id);
  assert.equal(store.has(id), false);
  assert.equal(store.list().length, 0);
  assert.equal(readdirSync(join(dir, ".trash")).length, 1);
  assert.equal(existsSync(join(dir, id)), false);
});

test("a room exports as Markdown, diffs fenced even when they contain backticks", () => {
  const md = toMarkdown({ ...room, created: "2026-11-28T15:00:00.000Z" }, [
    { from: "claude", text: "Use argon2id.", model: "claude-haiku-5-5", ts: "2026-11-28T15:01:00.000Z" },
    { from: "owner", text: "And PINs?", ts: "2026-11-28T15:02:00.000Z" },
    { from: "system", kind: "diff", who: "antigravity", text: "+const s = ```x```;", ts: "2026-11-28T15:03:00.000Z" },
  ]);
  assert.match(md, /^# Pick a hash\n/);
  assert.match(md, /### Claude \(claude-haiku-5-5\) \(2026-11-28 15:01\)\n\nUse argon2id\./);
  assert.match(md, /### Owner \(2026-11-28 15:02\)/);
  assert.match(md, /### Changes by Antigravity[^\n]*\n\n````diff\n\+const s = ```x```;\n````/);
});

// ---- restart recovery ----
test("a build interrupted by a restart is marked so the owner can continue or discard", () => {
  const shared = { paths: { shared: "C:\\w\\shared" } };
  assert.deepEqual(recoverBuild({ stage: "review", ...shared }), { stage: "stopped", stoppedAt: "review", ...shared });
  assert.equal(recoverBuild({ stage: "turns", ...shared }).stoppedAt, "turns");
  assert.equal(recoverBuild({ stage: "turns", paths: {} }).stage, "failed"); // no shared copy yet: can't go on
  for (const stage of ["starting", "parallel", "merge"]) assert.equal(recoverBuild({ stage, ...shared }).stage, "failed");
  for (const stage of ["check", "stopped", "ready", "failed", "merged", "discarded"]) assert.equal(recoverBuild({ stage }), null);
  assert.equal(recoverBuild(undefined), null);
});

// ---- settling the details before a build ----
const msg = (from, text, extra = {}) => ({ from, text, ts: "2026-11-28T00:00:00Z", ...extra });

test("a plain talk is never asked for the details list; the step before a build always is", () => {
  const room = { folder: "C:\\x", task: "Add a shout helper" };
  assert.doesNotMatch(buildPrompt(room, "claude", []), /Agreed details|settle the details/);
  const parallel = detailsPrompt(room, "claude", [msg("owner", "keep greet as it is")], { kind: "parallel", own: { claude: ["lib.mjs"], antigravity: ["cli.mjs"] } });
  assert.match(parallel, /You are Claude[\s\S]*Do not edit anything yet/);
  assert.match(parallel, /you edit lib\.mjs; Antigravity edits cli\.mjs/);
  assert.match(parallel, /\[Owner\] keep greet as it is/);
  // Both halves of the rule: follow what exists, decide exactly what doesn't.
  assert.match(parallel, /What the project already decides, you follow[\s\S]*Do not invent a second way/);
  assert.match(parallel, /does not already decide, you decide now, exactly\. In a new or empty project that is everything/);
  for (const topic of ["Names:", "Words:", "Shapes:", "Files and folders:", "Who does what", "Method:", "Checks:"]) assert.ok(parallel.includes(topic), topic);
  assert.match(parallel, /a line that says only: Agreed details[\s\S]*end with a line containing only: AGREED/);
  assert.match(detailsPrompt(room, "antigravity", [], { kind: "turns" }), /You are Antigravity[\s\S]*take turns editing one shared copy/);
});

test("the list carried into the build is the one both accepted, from this build only", () => {
  const talk = [
    msg("claude", "Agreed details\n- an old list from an earlier build\nAGREED"),
    msg("system", "Build started", { kind: "start" }),
    msg("claude", "Agreed details\n- shout(name) in lib.mjs"),
    msg("antigravity", "Agreed details\n- shout(name) in lib.mjs\n- cli.mjs prints shout(...)"),
    msg("claude", "That list stands.\nAGREED"),
    msg("antigravity", "**AGREED**"),
  ];
  assert.equal(agreedDetails(talk), "Agreed details\n- shout(name) in lib.mjs\n- cli.mjs prints shout(...)");
  // What really happened in a live run: the list came after a few words of preamble, and the other side accepted it
  // in a sentence that itself says "agreed details". The list is kept, from its heading on; the sentence is not it.
  const live = [
    msg("system", "Build started", { kind: "start" }),
    msg("claude", "Read both files. The project is tiny.\n\n**Agreed details**\n\n- farewell(name) in lib.mjs\n\nAccept this unchanged or post a corrected list."),
    msg("antigravity", "I accept Claude's agreed details list without any changes.\n\nAGREED"),
    msg("claude", "Verified.\nAGREED"),
  ];
  assert.match(agreedDetails(live), /^\*\*Agreed details\*\*\n\n- farewell\(name\) in lib\.mjs/);
  // They agreed without using the heading: the fullest message is used rather than nothing.
  assert.equal(agreedDetails([msg("system", "s", { kind: "start" }), msg("claude", "use shout(name), in lib.mjs, exported"), msg("antigravity", "ok\nAGREED")]), "use shout(name), in lib.mjs, exported");
  assert.ok(agreedDetails([msg("system", "s", { kind: "start" }), msg("claude", `Agreed details\n${"- x\n".repeat(2000)}`)]).length < 3100);
  assert.equal(agreedDetails([]), "");
  assert.deepEqual(recoverBuild({ stage: "details", paths: {} }), { stage: "stopped", stoppedAt: "details", paths: {} }); // nothing edited yet: can go on
});

test("a build stops if an assistant touches git or tool settings (a way to run commands without a shell)", () => {
  const status = [" M lib.mjs", "?? src/new.js", "?? .claude/", "!! .vscode/", " M .husky/pre-commit", "A  sub/.git/config", '?? "my dir/.mcp.json"', " M .gitignore", "?? docs/claude.md", " M src/.github-notes.txt"].join("\n");
  assert.deepEqual(settingsTouched(status), [".claude/", ".vscode/", ".husky/pre-commit", "sub/.git/config", '"my dir/.mcp.json"']);
  assert.deepEqual(settingsTouched("M lib.mjs\n?? notes.txt"), []);
  assert.deepEqual(settingsTouched(""), []);
});

// ---- reading replies as they are written ----
test("lines are rebuilt from chunks split anywhere, with Windows line ends", () => {
  const got = [];
  const buf = lineBuffer((l) => got.push(l));
  for (const chunk of ['{"a":', '1}\r\n{"b"', ":2}\n\n", '{"c":3}']) buf.push(chunk);
  assert.deepEqual(got, ['{"a":1}', '{"b":2}']);
  buf.end();
  assert.deepEqual(got.at(-1), '{"c":3}');
});

const claudeLine = (o) => JSON.stringify({ session_id: "s", parent_tool_use_id: null, ...o });
const delta = (text) => claudeLine({ type: "stream_event", event: { type: "content_block_delta", index: 1, delta: { type: "text_delta", text } } });

test("Claude's stream: text, a new message, tool use, and the final reply", () => {
  const parse = createParser("claude");
  assert.deepEqual(parse(claudeLine({ type: "stream_event", event: { type: "message_start" } })), [{ type: "reset" }]);
  assert.deepEqual(parse(delta("Tea:")), [{ type: "delta", text: "Tea:" }]);
  assert.deepEqual(parse(claudeLine({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "hm" } } })), []);
  const toolUse = { type: "assistant", message: { content: [{ type: "thinking" }, { type: "tool_use", name: "Read", input: { file_path: "C:\\p\\lib.mjs" } }] } };
  assert.deepEqual(parse(claudeLine(toolUse)), [{ type: "activity", text: "Read lib.mjs" }]);
  assert.deepEqual(parse(claudeLine({ type: "result", subtype: "success", is_error: false, result: "Done." })), [{ type: "result", text: "Done." }]);
  assert.deepEqual(parse(claudeLine({ type: "system", subtype: "hook_started" })), []);
  assert.deepEqual(parse(claudeLine({ type: "something_new" })), []);
});

test("Claude's stream: failures, sub-agent chatter and plain text", () => {
  const parse = createParser("claude");
  assert.deepEqual(parse(claudeLine({ type: "result", subtype: "error_during_execution", is_error: true, result: "" })), [{ type: "error", text: "error_during_execution" }]);
  assert.deepEqual(parse(claudeLine({ type: "result", subtype: "success", is_error: true, result: "Credit balance is too low" })), [{ type: "error", text: "Credit balance is too low" }]);
  assert.deepEqual(parse(JSON.stringify({ type: "stream_event", parent_tool_use_id: "toolu_1", event: { type: "content_block_delta", delta: { type: "text_delta", text: "sub" } } })), []);
  assert.equal(parse("Error: not logged in"), null);
  assert.equal(parse("42"), null);
});

const step = (s) => JSON.stringify({ event: "step_update", step_update: { conversation_id: "c", ...s } });

test("Antigravity's stream: each numbered step is a new message; tools show as activity", () => {
  const parse = createParser("antigravity");
  assert.deepEqual(parse(JSON.stringify({ event: "init", init: { model: "m" } })), []);
  assert.deepEqual(parse(step({ step_index: 0, state: "DONE", step_type: "user_input" })), []);
  assert.deepEqual(parse(step({ step_index: 2, state: "DONE", step_type: "agent_response" })), [{ type: "reset" }]);
  const tool = { step_index: 3, step_type: "tool", tool_name: "read_file", tool_info: { name: "read_file", parameters: { Path: "C:\\p\\lib.mjs" } } };
  assert.deepEqual(parse(step({ ...tool, state: "ACTIVE" })), [{ type: "activity", text: "read file lib.mjs" }]);
  assert.deepEqual(parse(step({ ...tool, state: "DONE" })), []);
  assert.deepEqual(parse(step({ step_index: 4, state: "ACTIVE", step_type: "agent_response", text_delta: "`greet" })), [{ type: "reset" }, { type: "delta", text: "`greet" }]);
  assert.deepEqual(parse(step({ step_index: 4, state: "DONE", step_type: "agent_response", text_delta: "` returns" })), [{ type: "delta", text: "` returns" }]);
  assert.deepEqual(parse(JSON.stringify({ event: "result", result: { status: "SUCCESS", response: "`greet` returns\n" } })), [{ type: "result", text: "`greet` returns\n" }]);
  assert.deepEqual(parse(JSON.stringify({ event: "result", result: { status: "ERROR", error: "quota" } })), [{ type: "error", text: "quota" }]);
  assert.deepEqual(parse(JSON.stringify({ event: "result", result: { status: "TIMEOUT" } })), [{ type: "error", text: "TIMEOUT" }]);
});

test("tool descriptions are short and name only the file, not its whole path", () => {
  assert.equal(describeTool("Grep", { pattern: "bothAgreed" }), "Grep bothAgreed");
  assert.equal(describeTool("WebSearch", { query: "argon2 params" }), "WebSearch argon2 params");
  assert.equal(describeTool("view_file", { AbsolutePath: "C:/a/b/server.mjs" }), "view file server.mjs");
  assert.equal(describeTool("Task"), "Task");
  assert.ok(describeTool("Read", { file_path: `C:\\${"x".repeat(300)}.js` }).length <= 80);
});

// ---- live state ----
test("a page that connects mid-reply is sent what was written so far, once", async () => {
  const live = createLive();
  live.setStatus("r1", { running: true, speaker: "claude" });
  live.stream("r1", "claude", { type: "reset" });
  live.stream("r1", "claude", { type: "delta", text: "Hello " });
  live.stream("r1", "claude", { type: "delta", text: "there" });
  live.stream("r1", "claude", { type: "activity", text: "Read lib.mjs" });
  const sent = [];
  const res = { writeHead() {}, write: (s) => sent.push(s), end() {} };
  let onClose;
  live.connect({ on: (_e, fn) => (onClose = fn) }, res, "r1");
  const text = sent.join("");
  assert.match(text, /event: status\ndata: {"running":true,"speaker":"claude"}/);
  assert.match(text, /event: stream\ndata: {"speaker":"claude","text":"Hello there","activity":"Read lib.mjs"}/);
  assert.deepEqual(live.runningIds(), ["r1"]);
  // Text that was still waiting to go out is in that snapshot already, so it must not arrive a second time.
  await new Promise((r) => setTimeout(r, 150));
  assert.doesNotMatch(sent.join(""), /event: delta/);
  live.stream("r1", "claude", { type: "delta", text: "!" });
  await new Promise((r) => setTimeout(r, 150));
  assert.match(sent.join(""), /event: delta\ndata: {"speaker":"claude","text":"!"}/);
  live.setStatus("r1", { running: false, speaker: null }); // the turn ended: nothing half-written is kept
  assert.deepEqual(live.room("r1").partial, {});
  onClose();
});
