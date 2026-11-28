// Checks for the per-PC settings file and for finding the two programs. Run: node --test "test/*.test.mjs"
import { HOME, OPEN, VAULT } from "./setup.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { locateTool } from "../lib/agents.mjs";
import { getConfig, mergeSettings, readConfig, saveConfig } from "../lib/config.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const WINDOWS = process.platform === "win32";
let n = 0;
const file = (text) => {
  const path = join(HOME, `settings-${n++}.json`);
  writeFileSync(path, text);
  return path;
};
const folder = (name) => {
  const path = join(HOME, name);
  mkdirSync(path);
  return path;
};

test("no settings file means the defaults: nothing blocked, Claude locked down", () => {
  assert.deepEqual(readConfig(join(HOME, "none.json")), { claudePath: "", agyPath: "", blockedFolders: [], blockedNames: [], claudeRestricted: true });
  assert.throws(() => readConfig(join(HOME, "none.json"), true), /not found/); // a file that was asked for by name must be there
});

test("a settings file is read over the defaults, with or without a byte-order mark", () => {
  const made = readConfig(file(`\uFEFF${JSON.stringify({ blockedFolders: [VAULT], claudeRestricted: false })}`));
  assert.deepEqual(made.blockedFolders, [VAULT]);
  assert.equal(made.claudeRestricted, false);
  assert.deepEqual(made.blockedNames, []);
});

test("a settings file that can't be understood is refused, never read as 'nothing is private'", () => {
  assert.throws(() => readConfig(file('{ "blockedFolders": ["C:\\vault"] }')), /JSON.*backslash twice/s); // one backslash: not JSON
  assert.throws(() => readConfig(file('{ "blockedFolders": ["C:\\temp"] }')), /blockedFolders.*backslash twice/s); // \t is a tab: a folder that isn't there
  assert.throws(() => readConfig(file('{ "blockedFolder": [] }')), /"blockedFolder" is not a setting/); // a misspelt name would block nothing
  assert.throws(() => readConfig(file('{ "blockedFolders": "C:/x" }')), /list of full folder paths/);
  assert.throws(() => readConfig(file('{ "blockedFolders": ["backups"] }')), /full folder paths/);
  assert.throws(() => readConfig(file('{ "blockedNames": [""] }')), /list of names/); // an empty name would match every folder
  assert.throws(() => readConfig(file('{ "claudeRestricted": "no" }')), /true or false/);
  assert.throws(() => readConfig(file('{ "claudePath": "tools/claude.exe" }')), /"claudePath" must be the full path/);
  assert.throws(() => readConfig(file('{ "__proto__": [] }')), /is not a setting/);
  assert.throws(() => readConfig(file("[]")), /one \{ \.\.\. \} block/);
});

test("what is typed in the Settings window is tidied, checked, and laid over the settings in force", () => {
  const before = getConfig();
  // Quotes from "Copy as path", spaces, blank lines and repeats go; a setting that isn't sent keeps its value.
  const next = mergeSettings({ blockedFolders: [`  "${OPEN}"  `, "", OPEN, VAULT], claudeRestricted: false });
  assert.deepEqual(next.blockedFolders, [OPEN, VAULT]);
  assert.equal(next.claudeRestricted, false);
  assert.deepEqual(next.blockedNames, before.blockedNames); // not sent, so not emptied
  assert.deepEqual(mergeSettings({}), before);
  // Refused, in the window's own words.
  assert.throws(() => mergeSettings({ blockedFolders: ["backups"] }), /^Error: Private folders must be full folder paths \(like D:\\clients\\records\), one per line\.$/);
  assert.throws(() => mergeSettings({ claudePath: "tools\\claude.exe" }), /^Error: Claude program must be the program's full path \(like .*\), or left empty\.$/);
  // Two pasted paths that ran together would be one entry that protects neither folder.
  assert.throws(() => mergeSettings({ blockedFolders: [`"${OPEN}" "${VAULT}"`] }), /Private folders must be/);
  assert.throws(() => mergeSettings({ blockedNames: ['keys"'] }), /Private names must be/);
  if (WINDOWS) {
    // No drive letter: "\folder" would follow whichever drive the app was started on, and a network path is never right.
    assert.throws(() => mergeSettings({ blockedFolders: ["\\clients\\records"] }), /Private folders must be/);
    assert.throws(() => mergeSettings({ blockedFolders: ["\\\\server\\share\\records"] }), /Private folders must be/);
    assert.throws(() => mergeSettings({ agyPath: "\\\\server\\share\\agy.exe" }), /Antigravity program must be/);
  }
  assert.throws(() => mergeSettings({ blockedFolders: "C:/x" }), /Private folders must be/);
  assert.throws(() => mergeSettings({ blockedFolder: [] }), /is not a setting/);
  assert.throws(() => mergeSettings({ claudeRestricted: "false" }), /Keep Claude locked down must be on or off/);
  assert.throws(() => mergeSettings(null), /one \{ \.\.\. \} block/);
  assert.equal(getConfig(), before); // nothing above was put in force
});

test("a save is written whole, put in force, and read back the same after a restart", () => {
  const before = getConfig();
  const path = join(HOME, "saved.json");
  try {
    const next = mergeSettings({ blockedFolders: [VAULT, OPEN], blockedNames: [] });
    assert.equal(saveConfig(next, path), getConfig());
    assert.deepEqual(getConfig().blockedFolders, [VAULT, OPEN]);
    assert.deepEqual(readConfig(path), getConfig()); // what the next start would load
    assert.deepEqual(readdirSync(HOME).filter((name) => name.endsWith(".tmp")), []); // no spare file left behind
    assert.throws(() => saveConfig({ ...next, blockedFolders: ["relative"] }, path), /full folder paths/);
    assert.deepEqual(readConfig(path).blockedFolders, [VAULT, OPEN]); // a refused save leaves the file as it was
    // A file that can't be written: said plainly, nothing put in force, no spare file left behind.
    const inForce = getConfig();
    const nowhere = join(HOME, "no-such-folder", "settings.json");
    assert.throws(() => saveConfig(mergeSettings({ blockedNames: ["x"] }), nowhere), /settings couldn't be saved.*read-only\?/s);
    assert.equal(getConfig(), inForce);
    assert.deepEqual(readdirSync(HOME).filter((name) => name.endsWith(".tmp")), []);
  } finally {
    saveConfig(before, path);
  }
});

test("the server won't start on a broken settings file", () => {
  const run = spawnSync(process.execPath, [join(ROOT, "server.mjs")], { env: { ...process.env, CONSULT_CONFIG: file("{ nope"), PORT: "1" }, encoding: "utf8", timeout: 20_000 });
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /can't be read as JSON/);
  assert.doesNotMatch(run.stdout, /consult room on/);
});

test("turning the lock-down off in the settings file takes the two flags off Claude's command line", () => {
  const print = 'import("./lib/agents.mjs").then((m) => console.log(JSON.stringify(m.AGENTS.claude.args("p", {}, true))))';
  const args = (settings) => {
    const run = spawnSync(process.execPath, ["-e", print], { cwd: ROOT, env: { ...process.env, CONSULT_CONFIG: file(JSON.stringify(settings)) }, encoding: "utf8" });
    return JSON.parse(run.stdout);
  };
  assert.ok(args({}).includes("--restricted") && args({}).includes("--strict-mcp-config"));
  const open = args({ claudeRestricted: false });
  assert.ok(!open.includes("--restricted") && !open.includes("--strict-mcp-config"));
  assert.equal(open[open.indexOf("--disallowedTools") + 1], "Bash,PowerShell"); // the shell tools stay off either way
});

test("the two programs are found on PATH, or where the settings say", () => {
  const program = WINDOWS ? "claude.exe" : "claude";
  const bin = folder("bin");
  writeFileSync(join(bin, program), "");
  assert.equal(locateTool("claude", { PATH: [OPEN, bin].join(WINDOWS ? ";" : ":") }, {}), join(bin, program));
  // Odd PATH entries (a file, a folder that isn't there, an empty one) are passed over, not fatal.
  const odd = [join(bin, program), join(HOME, "no-such-folder"), "", bin].join(WINDOWS ? ";" : ":");
  assert.equal(locateTool("claude", { PATH: odd }, {}), join(bin, program));
  // A set path wins over PATH: the environment variable first, then the settings file.
  const other = join(folder("other"), program);
  writeFileSync(other, "");
  assert.equal(locateTool("claude", { PATH: bin }, { claudePath: other }), other);
  assert.equal(locateTool("claude", { PATH: bin, CLAUDE_BIN: join(bin, program) }, { claudePath: other }), join(bin, program));
});

test("a missing program gets a plain reason that says what to do", () => {
  assert.throws(() => locateTool("antigravity", { PATH: OPEN }, {}), /Antigravity isn't installed, or "agy" isn't on PATH.*full path in Settings/);
  assert.throws(() => locateTool("antigravity", {}, {}), /isn't installed/);
  assert.throws(() => locateTool("claude", { PATH: OPEN }, { claudePath: join(OPEN, "gone.exe") }), /Claude isn't at .*gone\.exe.*full path in Settings/);
  assert.throws(() => locateTool("claude", { PATH: OPEN, CLAUDE_BIN: join(OPEN, "gone.exe") }, {}), /full path in CLAUDE_BIN/);
  assert.throws(() => locateTool("claude", {}, { claudePath: OPEN }), /Claude isn't at/); // a folder is not a program
  if (WINDOWS) assert.throws(() => locateTool("claude", { CLAUDE_BIN: "\\\\localhost\\c$\\Windows\\System32\\cmd.exe" }, {}), /Claude isn't at/); // nor is a network path
});

test("only full paths count: a relative one would be looked up inside the project an assistant is started in", () => {
  const program = WINDOWS ? "claude.exe" : "claude";
  const bin = folder("relative-bin");
  writeFileSync(join(bin, program), "");
  const fromHere = relative(process.cwd(), bin); // the same folder, written relative to where the checks run
  if (isAbsolute(fromHere)) return; // another drive: there is no relative spelling to try
  assert.throws(() => locateTool("claude", { PATH: fromHere }, {}), /isn't installed/);
  assert.throws(() => locateTool("claude", { CLAUDE_BIN: join(fromHere, program) }, {}), /full path in CLAUDE_BIN/);
  assert.equal(locateTool("claude", { PATH: bin }, {}), join(bin, program)); // the full spelling of it is found
});

test("a script wrapper is refused with the reason, not run through a shell", { skip: !WINDOWS }, () => {
  const shims = folder("shims");
  writeFileSync(join(shims, "claude.cmd"), "@echo off\r\n");
  assert.throws(() => locateTool("claude", { PATH: shims }, {}), /found only as a script .*claude\.cmd.*claude\.exe/);
  assert.throws(() => locateTool("claude", {}, { claudePath: join(shims, "claude.cmd") }), /is a script, not the Claude program/);
});
