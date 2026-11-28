// Checks for the conversation rules. Run: node --test "test/*.test.mjs"
import assert from "node:assert/strict";
import { test } from "node:test";
import { BLOCKED_NAME, HOME, OPEN, SIDE_DOOR, VAULT } from "./setup.mjs";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { AGENTS, AGY_SAFE_SETTINGS, bothAgreed, buildPrompt, checkFolder, nextSpeaker, transcript } from "../lib/agents.mjs";
import { outsideOwnership } from "../lib/build.mjs";

test("Antigravity's runs always carry settings that refuse shell commands", () => {
  const s = JSON.parse(readFileSync(AGY_SAFE_SETTINGS, "utf8"));
  assert.deepEqual(s.permissions.deny, ["command(*)"]);
  assert.notEqual(s.toolPermission, "always-proceed");
});

test("each room's models reach the command line, and plan mode always stays on", () => {
  const base = ["-p", "--permission-mode", "plan", "--disallowedTools", "Bash,PowerShell", "--restricted", "--strict-mcp-config", "--output-format", "stream-json", "--include-partial-messages", "--verbose"];
  assert.deepEqual(AGENTS.claude.args("p", {}), base);
  assert.deepEqual(AGENTS.claude.args("p", { claudeModel: "claude-haiku-5-5", claudeEffort: "low" }), [...base, "--model", "claude-haiku-5-5", "--effort", "low"]);
  assert.deepEqual(AGENTS.antigravity.args("q", { agyModel: "gemini-3.8-flash-low" }).slice(-2), ["--model", "gemini-3.8-flash-low"]);
  assert.ok(AGENTS.antigravity.args("q", { agyModel: "x" }).includes("plan"));
});

const msg = (from, text) => ({ from, text, ts: "2026-11-28T00:00:00Z" });

test("they stop only when both agents end with AGREED", () => {
  assert.equal(bothAgreed([msg("claude", "ok\nAGREED")]), false);
  assert.equal(bothAgreed([msg("claude", "x\nAGREED"), msg("claude", "y\nAGREED")]), false);
  assert.equal(bothAgreed([msg("claude", "x\nAGREED"), msg("antigravity", "fine but no")]), false);
  assert.equal(bothAgreed([msg("claude", "x\nAGREED"), msg("antigravity", "yes\n**AGREED**")]), true);
});

test("an owner message reopens the talk: an AGREED from before it doesn't count", () => {
  const agreedBefore = [msg("claude", "x\nAGREED"), msg("antigravity", "y\nAGREED"), msg("owner", "what about PINs?")];
  assert.equal(bothAgreed(agreedBefore), false);
  assert.equal(bothAgreed([...agreedBefore, msg("claude", "PINs fine\nAGREED")]), false);
  assert.equal(bothAgreed([...agreedBefore, msg("claude", "PINs fine\nAGREED"), msg("antigravity", "ok\nAGREED")]), true);
});

test("a build start reopens agreement too", () => {
  const talked = [msg("claude", "plan\nAGREED"), msg("antigravity", "ok\nAGREED"), { from: "system", kind: "start", text: "Build started" }];
  assert.equal(bothAgreed(talked), false);
  assert.equal(bothAgreed([...talked, msg("claude", "built it\nAGREED")]), false);
});

test("ownership: each may only touch its own files", () => {
  const own = ["server.mjs", "lib/**"];
  assert.deepEqual(outsideOwnership(["server.mjs", "lib/a/b.js", "public/app.js"], own), ["public/app.js"]);
  assert.deepEqual(outsideOwnership(["app/server.mjs", "app/x.js", "other/y.js"], own, "app"), ["app/x.js", "other/y.js"]);
  assert.deepEqual(outsideOwnership([], own), []);
});

test("build mode edits files but never runs commands", () => {
  const c = AGENTS.claude.args("p", {}, true);
  assert.ok(c.includes("acceptEdits") && c[c.indexOf("--disallowedTools") + 1] === "Bash,PowerShell");
  assert.ok(!c.includes("bypassPermissions") && !c.includes("--dangerously-skip-permissions"));
  assert.ok(AGENTS.claude.args("p", {}, false).includes("plan"));
  const a = AGENTS.antigravity.args("q", {}, true);
  assert.ok(a.includes("accept-edits") && a.includes("--settings"));
  assert.ok(AGENTS.antigravity.args("q", {}, false).includes("plan"));
});

test("turns alternate, starting with the room's first speaker", () => {
  assert.equal(nextSpeaker([], "antigravity"), "antigravity");
  assert.equal(nextSpeaker([msg("claude", "a"), msg("owner", "b")], "claude"), "antigravity");
});

test("the prompt carries the task, the history and the read-only rule", () => {
  const p = buildPrompt({ folder: "C:\\x", task: "Pick a hash" }, "antigravity", [msg("claude", "argon2id?")]);
  assert.match(p, /You are Antigravity/);
  assert.match(p, /Pick a hash/);
  assert.match(p, /\[Claude\] argon2id\?/);
  assert.match(p, /do not edit files/);
});

test("long history keeps the newest messages within the limit", () => {
  const many = Array.from({ length: 50 }, (_, i) => msg(i % 2 ? "claude" : "antigravity", `${i} ${"x".repeat(900)}`));
  const t = transcript(many);
  assert.ok(t.length <= 20_100);
  assert.match(t, /^\(earlier messages left out\)/);
  assert.match(t, /49 x/);
});

test("private folders are refused", () => {
  assert.match(checkFolder(VAULT), /private/);
  assert.match(checkFolder(join(VAULT, "app")), /private/);
  assert.match(checkFolder(join(OPEN, `my-${BLOCKED_NAME.toUpperCase()}`)), /private/); // a blocked name, anywhere in the path
  assert.match(checkFolder(join(OPEN, "clients", "records", "2026")), /private/); // set as "clients/records": either slash matches
  assert.match(checkFolder(""), /Pick/);
  assert.equal(checkFolder(OPEN), null);
});

test("a private folder can't be reached by another spelling, or through a folder that contains it", () => {
  const drive = VAULT.slice(0, 3); // "C:\"
  for (const sneaky of [`\\\\?\\${VAULT}`, `\\\\.\\${VAULT}`, `${VAULT.toUpperCase()}\\`, `${VAULT.replaceAll("\\", "/")}/app`, HOME, drive]) {
    assert.match(String(checkFolder(sneaky)), /private/, sneaky);
  }
  assert.match(String(checkFolder("\\\\localhost\\c$\\Users")), /network|doesn't exist|private/);
});

test("a shortcut folder that leads into a private folder is refused: the check follows it to where it really is", () => {
  assert.match(checkFolder(SIDE_DOOR), /private/);
  assert.match(checkFolder(join(SIDE_DOOR, "app")), /private/);
});
