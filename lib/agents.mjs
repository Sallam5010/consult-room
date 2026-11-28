// The two speakers, how each one is asked, and the rules of the conversation.
import { execFile, spawn } from "node:child_process";
import { existsSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { delimiter, isAbsolute, join, resolve } from "node:path";
import { fullPath, getConfig } from "./config.mjs";
import { AGY_SAFE_SETTINGS } from "./paths.mjs";
import { createParser, lineBuffer } from "./stream.mjs";

export { AGY_SAFE_SETTINGS };

// Antigravity's own settings auto-approve every tool ("toolPermission": "always-proceed"), shell commands included.
// Every run here adds these session-only settings (never saved) so commands are refused; edits follow the mode.
const SAFE = JSON.stringify({ toolPermission: "request-review", permissions: { deny: ["command(*)"] } });
// Written only when it is missing or different, so several copies starting at once never catch it half-written.
if (!existsSync(AGY_SAFE_SETTINGS) || readFileSync(AGY_SAFE_SETTINGS, "utf8") !== SAFE) writeFileSync(AGY_SAFE_SETTINGS, SAFE);

// Claude Code's models and effort levels ("" = the CLI's own default).
export const CLAUDE_MODELS = [
  ["", "Default"],
  ["claude-opus-5-5", "Opus 5.5"],
  ["claude-sonnet-5-5", "Sonnet 5.5"],
  ["claude-haiku-5-5", "Haiku 5.5"],
  ["claude-fable-5-2", "Fable 5.2"],
];
export const EFFORTS = ["", "low", "medium", "high", "xhigh", "max"];

// Both run with `--output-format stream-json` so the reply can be shown while it is written (see stream.mjs).
export const AGENTS = {
  claude: {
    name: "Claude",
    file: "claude", env: "CLAUDE_BIN", setting: "claudePath",
    // The prompt goes in on stdin (no command-line length limit). Talk: plan mode, reads only.
    // Build (edit): edits files in its folder; the shell tools are off either way.
    // Restricted (the default): Claude also ignores the PC's and the project's own Claude settings, plugins, hooks
    // and MCP servers, and its file tools stay inside the project folder.
    args: (_prompt, room = {}, edit = false) => [
      "-p", "--permission-mode", edit ? "acceptEdits" : "plan", "--disallowedTools", "Bash,PowerShell",
      ...(getConfig().claudeRestricted ? ["--restricted", "--strict-mcp-config"] : []),
      "--output-format", "stream-json", "--include-partial-messages", "--verbose",
      ...(room.claudeModel ? ["--model", room.claudeModel] : []),
      ...(room.claudeEffort ? ["--effort", room.claudeEffort] : []),
    ],
    model: (room = {}) => room.claudeModel || "default",
    stdin: true,
  },
  antigravity: {
    name: "Antigravity",
    file: "agy", env: "AGY_BIN", setting: "agyPath",
    args: (prompt, room = {}, edit = false) => [
      "-p", prompt, "--mode", edit ? "accept-edits" : "plan", "--settings", AGY_SAFE_SETTINGS,
      "--print-timeout", edit ? "900s" : "300s", "--output-format", "stream-json",
      ...(room.agyModel ? ["--model", room.agyModel] : []),
    ],
    model: (room = {}) => room.agyModel || "default",
    stdin: false,
  },
};

// The checks in test/ swap both programs for a stand-in script, so talks and builds can be run without a real model:
// CONSULT_AGENT_SCRIPT=<file> runs `node <file> <speaker> …the same arguments` instead.
const STAND_IN = process.env.CONSULT_AGENT_SCRIPT;
const command = (speaker, args) => (STAND_IN ? [process.execPath, [STAND_IN, speaker, ...args]] : [findTool(speaker), args]);

/**
 * Where an assistant's program is: the path set for it (CLAUDE_BIN / AGY_BIN, or in Settings), else the first
 * match on PATH. Looked up when it is first needed, so the app starts without them and says what is missing when asked.
 * Throws with the reason. Only a real program will do: a .cmd or .ps1 wrapper would need a shell, and Antigravity's
 * prompt rides on the command line.
 */
export function locateTool(speaker, env = process.env, settings = getConfig()) {
  const { name, file, env: variable, setting } = AGENTS[speaker];
  const windows = process.platform === "win32";
  const where = "Settings";
  const set = env[variable] || settings[setting];
  const isFile = (path) => {
    try {
      return statSync(path).isFile();
    } catch {
      return false; // not there, or a PATH folder that can't be opened: keep looking in the others
    }
  };
  if (set) {
    // Full paths only. An assistant is started inside the project folder, and a relative path would be looked up
    // there: a project could then bring its own "claude.exe".
    // A network path is turned down before it is even looked at: looking would reach out to that computer.
    if (!fullPath(set) || !isFile(set)) throw new Error(`${name} isn't at ${set}. Give the program's full path in ${env[variable] ? variable : where}.`);
    if (windows && /\.(cmd|bat|ps1)$/i.test(set)) throw new Error(`${set} is a script, not the ${name} program itself. Give the full path of ${file}.exe in ${where}.`);
    return set;
  }
  const dirs = (env.PATH ?? "").split(delimiter).filter((dir) => dir && isAbsolute(dir)); // for the same reason
  const onPath = (fileName) => dirs.map((dir) => join(dir, fileName)).find(isFile);
  const program = onPath(windows ? `${file}.exe` : file);
  if (program) return program;
  const wrapper = windows && (onPath(`${file}.cmd`) || onPath(`${file}.ps1`));
  throw new Error(
    wrapper
      ? `${name} was found only as a script (${wrapper}), which the room can't run. Give the full path of ${file}.exe in ${where}.`
      : `${name} isn't installed, or "${file}" isn't on PATH. Install it, or give its full path in ${where}.`,
  );
}
// Only a hit is remembered, so a program installed while the app is open is picked up. A save in Settings makes a
// new settings object, and everything remembered under the old one is dropped.
let found = {};
let foundUnder = null;
function findTool(speaker) {
  if (foundUnder !== getConfig()) {
    found = {};
    foundUnder = getConfig();
  }
  return (found[speaker] ??= locateTool(speaker));
}

/** For the start-up log and /api/health: which of the two can be run, and why not. */
export function toolStatus() {
  return Object.fromEntries(
    Object.keys(AGENTS).map((speaker) => {
      try {
        return [speaker, { ok: true, path: STAND_IN ? "(stand-in)" : findTool(speaker) }];
      } catch (e) {
        return [speaker, { ok: false, error: e.message }];
      }
    }),
  );
}

/** Antigravity's models, read from `agy models` (lines "id<TAB>name"), cached after the first good read. */
let agyModels = null;
let agyModelsUnder = null; // the settings the list was read under: a save may have pointed at another agy
let agyModelsAsking = null; // one `agy models` at a time, however many callers are waiting
export function listAgyModels() {
  if (agyModelsUnder !== getConfig()) {
    agyModels = null;
    agyModelsAsking = null; // an ask already under way is for the old settings: its answer is not kept
    agyModelsUnder = getConfig();
  }
  if (agyModels) return Promise.resolve(agyModels);
  if (agyModelsAsking) return agyModelsAsking;
  const under = agyModelsUnder;
  const asking = new Promise((ok) => {
    const done = (err, stdout) => {
      const list = String(stdout ?? "")
        .split(/\r?\n/)
        .map((l) => l.split("\t"))
        .filter(([id, name]) => /^[a-z0-9][a-z0-9.-]*$/.test(id ?? "") && name)
        .map(([id, name]) => [id, name.trim()]);
      const models = !err && list.length ? [["", "Default"], ...list] : null;
      if (models && under === agyModelsUnder) agyModels = models;
      ok(models ?? [["", "Default"]]);
    };
    try {
      execFile(...command("antigravity", ["models"]), { windowsHide: true, timeout: 60_000 }, done);
    } catch (e) {
      done(e); // Antigravity isn't installed: only "Default" is offered, and the next ask looks again
    }
  }).finally(() => {
    if (agyModelsAsking === asking) agyModelsAsking = null;
  });
  return (agyModelsAsking = asking);
}

/** The model settings a room may hold; anything not on the lists is dropped. */
export async function cleanModels(input) {
  const agy = await listAgyModels();
  const pick = (v, list) => (list.includes(v) ? v : "");
  return {
    claudeModel: pick(String(input.claudeModel ?? ""), CLAUDE_MODELS.map(([id]) => id)),
    claudeEffort: pick(String(input.claudeEffort ?? ""), EFFORTS),
    agyModel: pick(String(input.agyModel ?? ""), agy.map(([id]) => id)),
  };
}

export const OTHER = { claude: "antigravity", antigravity: "claude" };
export const AGREED = "AGREED";
const TRANSCRIPT_LIMIT = 20_000; // characters of history sent each turn (Windows caps a command line near 32k)
export const TURN_TIMEOUT_MS = 6 * 60_000;
export const BUILD_TIMEOUT_MS = 16 * 60_000;
const EXIT_GRACE_MS = 5_000;

const PRIVATE = "That folder is private and can't be shared with the agents.";

/** A path in one comparable form: no \\?\ prefix, one kind of slash, no trailing slash, lower case ("C:\" becomes "c:"). */
const plain = (path) => path.replace(/^\\\\[?.]\\/, "").replaceAll("/", "\\").replace(/\\+$/, "").toLowerCase();
const inside = (child, parent) => child === parent || child.startsWith(`${parent}\\`);

/**
 * Folders the agents may never be pointed at, from Settings: "blockedFolders" (each one, and everything in it) and
 * "blockedNames" (any path with that text in it). A blocked folder is held both as written and as where it really
 * is, so one that is set through a shortcut folder still matches. Worked out again after every save.
 */
let deny = null;
let denyUnder = null;
function denied() {
  const settings = getConfig();
  if (denyUnder === settings) return deny;
  const roots = settings.blockedFolders.flatMap((folder) => {
    const full = resolve(folder);
    try {
      return [plain(full), plain(realpathSync.native(full))];
    } catch {
      return [plain(full)];
    }
  });
  const names = settings.blockedNames.map((name) => name.trim().replaceAll("/", "\\").toLowerCase()); // slashes as plain() writes them
  denyUnder = settings;
  return (deny = { roots, names });
}

/** Private if it is a blocked folder, sits inside one, or contains one (a drive contains every folder on it). */
function isPrivate(path) {
  const p = plain(path);
  const { roots, names } = denied();
  return names.some((name) => p.includes(name)) || roots.some((root) => inside(p, root) || inside(root, p));
}

export function checkFolder(folder) {
  if (typeof folder !== "string" || !folder.trim()) return "Pick a project folder.";
  const full = resolve(folder.trim());
  if (isPrivate(full)) return PRIVATE;
  if (!existsSync(full) || !statSync(full).isDirectory()) return "That folder doesn't exist.";
  // The same check on where the folder really is: a shortcut folder (junction), a short 8.3 name or a \\?\ path
  // can all spell a blocked folder in a way the first check doesn't recognise.
  let real;
  try {
    real = realpathSync.native(full);
  } catch {
    return "That folder can't be opened.";
  }
  if (isPrivate(real)) return PRIVATE;
  // Anything starting with \\ that isn't the \\?\C:\ form of a local drive is a network or device path.
  if (/^\\\\(?![?.]\\[a-z]:\\)/i.test(real)) return "Pick a folder on this PC's own drives, not a network path.";
  return null;
}

export const label = (m) => (m.from === "owner" ? "Owner" : m.from === "system" ? "System" : AGENTS[m.from]?.name ?? m.from);

/** The newest messages that fit the limit, oldest first. Diffs are left out (the agents get them separately). */
export function transcript(messages, limit = TRANSCRIPT_LIMIT) {
  const lines = [];
  let used = 0;
  const talk = messages.filter((m) => m.kind !== "diff");
  for (let i = talk.length - 1; i >= 0; i--) {
    const line = `[${label(talk[i])}] ${talk[i].text}`;
    if (used + line.length > limit) {
      // The newest message always goes in, cut to fit: without it there would be nothing to answer.
      if (!lines.length) lines.push(`${line.slice(0, limit)}\n(message cut short)`);
      lines.push("(earlier messages left out)");
      break;
    }
    lines.push(line);
    used += line.length;
  }
  if (!talk.length) return "";
  return lines.reverse().join("\n\n");
}

export function buildPrompt(room, speaker, messages) {
  const me = AGENTS[speaker].name;
  const other = AGENTS[OTHER[speaker]].name;
  return [
    `You are ${me}, an AI coding assistant, talking with ${other}, another AI coding assistant, about a task for the owner of this project.`,
    `Project folder: ${room.folder}. You may read files there to ground your answer.`,
    "This is a discussion only: do not edit files, run builds, deploy, or touch any live system.",
    "Never include or ask for patient or other personal data, passwords, API keys or other secrets.",
    "",
    "Task from the owner:",
    room.task,
    "",
    "Conversation so far (oldest first):",
    messages.length ? transcript(messages) : "(nothing yet: you speak first)",
    "",
    `Write your next message to ${other}. Be concrete and brief (under 250 words). Agree where they are right; push back with reasons where they are not. Name files and lines when it helps.`,
    `Only if you accept ${other}'s last message as it stands (you changed or added nothing that ${other} hasn't seen) and nothing is left to settle, end with a line containing only: ${AGREED}`,
  ].join("\n");
}

export const saysAgreed = (text) => text.trim().split(/\r?\n/).pop().trim().replace(/[*_.`]/g, "") === AGREED;

/**
 * Stop when the last two agent messages come from both agents and both end with AGREED. Only messages after the owner's
 * latest one (or the start of a build) count: either reopens the talk, so an older AGREED never ends the next round.
 */
export function bothAgreed(messages) {
  const reopened = messages.findLastIndex((m) => m.from === "owner" || m.kind === "start");
  const agents = messages.slice(reopened + 1).filter((m) => m.from in AGENTS);
  const [a, b] = agents.slice(-2);
  return Boolean(a && b && a.from !== b.from && saysAgreed(a.text) && saysAgreed(b.text));
}

/** Who speaks next: the other side of the last agent message, or the room's first speaker. */
export function nextSpeaker(messages, first) {
  const last = [...messages].reverse().find((m) => m.from in AGENTS);
  return last ? OTHER[last.from] : first;
}

/** Stops an assistant and everything it started. On Windows `child.kill()` leaves its helper processes running. */
export function killTree(child) {
  if (!child?.pid || child.exitCode !== null) return;
  if (process.platform !== "win32") return void child.kill();
  spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }).on("error", () => child.kill());
}

/**
 * Ask one agent with the room's models; resolves with its reply text. `onChild` gets the process so it can be stopped.
 * Talk: read-only in the room's folder. Build: `edit` true and `cwd` set to the agent's own copy of the project.
 * `onEvent` hears the reply as it is written: { type: "delta" | "reset" | "activity", text }.
 */
export function ask(speaker, prompt, room, onChild, { edit = false, cwd = room.folder, onEvent } = {}) {
  const agent = AGENTS[speaker];
  return new Promise((resolveReply, reject) => {
    const child = spawn(...command(speaker, agent.args(prompt, room, edit)), { cwd, windowsHide: true });
    onChild?.(child);
    const parse = createParser(speaker);
    let result = null; // the finished reply, from the final event
    let failure = null;
    let live = ""; // the message being written, used only if no final event arrives
    let stray = ""; // output that isn't JSON (an error printed before the stream starts)
    let err = "";
    let timedOut = false;
    const lines = lineBuffer((line) => {
      const events = parse(line);
      if (!events) return void (stray = `${stray}${line}\n`.slice(-4000));
      for (const e of events) {
        if (e.type === "result") result = e.text;
        else if (e.type === "error") failure = e.text;
        else {
          if (e.type === "reset") live = "";
          if (e.type === "delta") live += e.text;
          onEvent?.(e);
        }
      }
    });
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, edit ? BUILD_TIMEOUT_MS : TURN_TIMEOUT_MS);
    child.stdout.setEncoding("utf8"); // decodes across chunk edges, so a split character is never garbled
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (d) => lines.push(d));
    child.stderr.on("data", (d) => (err = `${err}${d}`.slice(-4000)));
    child.stdin.on("error", () => {}); // the process went away before reading its prompt; "close" reports it
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(new Error(`${agent.name} could not start: ${e.message}`));
    });
    // If the assistant exits but something it started keeps its output open, "close" would never come:
    // give the output a moment to finish, then close it ourselves.
    child.on("exit", () => {
      setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
      }, EXIT_GRACE_MS).unref();
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      lines.end();
      const reply = (result || live).trim();
      if (timedOut) reject(new Error(`${agent.name} took too long and was stopped.`));
      else if (signal || code !== 0 || failure) {
        const tail = (failure || err || stray).trim().split(/\r?\n/).slice(-4).join(" ").slice(0, 400);
        reject(new Error(`${agent.name} stopped (${signal ?? (code !== 0 ? `exit ${code}` : "error")})${tail ? `: ${tail}` : ""}`));
      } else if (!reply) reject(new Error(`${agent.name} gave an empty reply.`));
      else resolveReply(reply);
    });
    if (agent.stdin) child.stdin.end(prompt);
    else child.stdin.end();
  });
}
