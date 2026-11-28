// Settings that belong to one PC: where the two programs are, which folders stay private, how locked down Claude runs.
// Changed in the app's Settings window, and stored in config.local.json beside server.mjs (never uploaded;
// config.example.json shows the shape), or in the file CONSULT_CONFIG names. No file means the defaults below.
// A file that can't be understood stops the app: carrying on as if nothing were private would be the wrong way to fail.
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { ROOT } from "./paths.mjs";

const DEFAULTS = Object.freeze({ claudePath: "", agyPath: "", blockedFolders: [], blockedNames: [], claudeRestricted: true });

// "C:\temp" in JSON is C:<tab>emp, a folder that doesn't exist, so nothing would be blocked. Control characters are refused.
// A quote mark is refused too: no Windows path holds one, so it means two pasted paths ran together into one entry.
const text = (v) => typeof v === "string" && !/[\u0000-\u001f"]/.test(v);
const list = (v) => Array.isArray(v) && v.every((x) => text(x) && x.trim());
/** A full path on one of this PC's own drives. On Windows that means a drive letter: "\folder" would follow whichever
 *  drive the app was started on, and a network path is never right for a private folder or for a program to run. */
export const fullPath = (v) => isAbsolute(v) && (process.platform !== "win32" || /^[a-z]:[\\/]/i.test(v));
// A program's path must be full: a relative one would be looked up inside whichever project a room is working in.
const program = (v) => text(v) && (v === "" || fullPath(v));
// Each setting: its check; what it must be, in the file's words; its name and what it must be, in the Settings window's.
const RULES = {
  claudePath: [program, 'the full path of the program, or ""', "Claude program", "the program's full path (like C:\\Tools\\claude.exe), or left empty"],
  agyPath: [program, 'the full path of the program, or ""', "Antigravity program", "the program's full path (like C:\\Tools\\agy.exe), or left empty"],
  blockedFolders: [(v) => list(v) && v.every((x) => fullPath(x)), "a list of full folder paths", "Private folders", "full folder paths (like D:\\clients\\records), one per line"],
  blockedNames: [list, "a list of names", "Private names", "one name per line"],
  claudeRestricted: [(v) => typeof v === "boolean", "true or false", "Keep Claude locked down", "on or off"],
};
const SLASHES = 'Write a backslash twice ("C:\\\\folder") or use forward slashes ("C:/folder").';

/** What is wrong with a set of settings, in one sentence, or null. `inWindow` picks the Settings window's wording over the file's. */
export function settingsError(data, inWindow = false) {
  if (!data || typeof data !== "object" || Array.isArray(data)) return "Settings must be one { ... } block.";
  for (const [key, value] of Object.entries(data)) {
    const rule = Object.hasOwn(RULES, key) && RULES[key];
    if (!rule) return `"${key}" is not a setting. The settings are: ${Object.keys(RULES).join(", ")}.`;
    if (!rule[0](value)) return inWindow ? `${rule[2]} must be ${rule[3]}.` : `"${key}" must be ${rule[1]}.`;
  }
  return null;
}

export function readConfig(file, mustExist = false) {
  if (!existsSync(file)) {
    if (mustExist) throw new Error(`Settings file not found: ${file}`);
    return DEFAULTS;
  }
  let data;
  try {
    data = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch (e) {
    throw new Error(`${file} can't be read as JSON (${e.message}). ${SLASHES}`);
  }
  const error = settingsError(data);
  if (error) throw new Error(`${file}: ${error} ${SLASHES}`);
  return Object.freeze({ ...DEFAULTS, ...data });
}

export const CONFIG_FILE = process.env.CONSULT_CONFIG || join(ROOT, "config.local.json");
let current = readConfig(CONFIG_FILE, Boolean(process.env.CONSULT_CONFIG));
/** The settings in force now. A new object after every save, so anything worked out from them can tell they changed. */
export const getConfig = () => current;

// What is typed or pasted into the Settings window: no spaces around it, no quotes around it (Explorer's
// "Copy as path" adds them), no blank or repeated lines.
const tidy = (v) => (typeof v === "string" ? v.trim().replace(/^"(.*)"$/, "$1").trim() : v);
const tidyList = (v) => (Array.isArray(v) ? [...new Set(v.map(tidy).filter((x) => x !== ""))] : v);

/**
 * The settings as they would be after these changes: laid over the ones in force (a setting that isn't sent keeps
 * its value, so a half-filled request never empties the private lists), tidied and checked. Throws with the reason.
 */
export function mergeSettings(changes) {
  if (!changes || typeof changes !== "object" || Array.isArray(changes)) throw new Error(settingsError(changes));
  const tidied = Object.fromEntries(Object.entries(changes).map(([key, value]) => [key, Array.isArray(value) ? tidyList(value) : tidy(value)]));
  const error = settingsError(tidied, true);
  if (error) throw new Error(error);
  return Object.freeze({ ...current, ...tidied });
}

/** Store checked settings and put them in force: written whole to a spare file first, so the real one is never half-written. */
export function saveConfig(next, file = CONFIG_FILE) {
  const error = settingsError(next);
  if (error) throw new Error(error);
  const spare = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(spare, `${JSON.stringify(next, null, 2)}\n`);
    renameSync(spare, file);
  } catch (e) {
    rmSync(spare, { force: true });
    // Nothing is put in force unless it is also on disk: after a restart the two would differ.
    throw new Error(`The settings couldn't be saved (${e.code ?? e.message}). Is ${file} open in another program, or read-only?`);
  }
  current = Object.freeze({ ...next });
  return current;
}
