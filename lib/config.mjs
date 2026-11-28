// Settings that belong to one PC: where the two programs are, which folders stay private, how locked down Claude runs.
// Read once from config.local.json beside server.mjs (never uploaded; config.example.json shows the shape), or from
// the file CONSULT_CONFIG names. No file means the defaults below. A file that can't be understood stops the app:
// carrying on as if nothing were private would be the wrong way to fail.
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { ROOT } from "./paths.mjs";

const DEFAULTS = { claudePath: "", agyPath: "", blockedFolders: [], blockedNames: [], claudeRestricted: true };

// "C:\temp" in JSON is C:<tab>emp, a folder that doesn't exist, so nothing would be blocked. Control characters are refused.
const text = (v) => typeof v === "string" && !/[\u0000-\u001f]/.test(v);
const list = (v) => Array.isArray(v) && v.every((x) => text(x) && x.trim());
// A program's path must be full: a relative one would be looked up inside whichever project a room is working in.
const program = (v) => text(v) && (v === "" || isAbsolute(v));
const RULES = {
  claudePath: [program, 'the full path of the program, or ""'],
  agyPath: [program, 'the full path of the program, or ""'],
  blockedFolders: [(v) => list(v) && v.every((x) => isAbsolute(x)), "a list of full folder paths"],
  blockedNames: [list, "a list of names"],
  claudeRestricted: [(v) => typeof v === "boolean", "true or false"],
};
const SLASHES = 'Write a backslash twice ("C:\\\\folder") or use forward slashes ("C:/folder").';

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
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error(`${file} must hold one { ... } block of settings.`);
  for (const [key, value] of Object.entries(data)) {
    const rule = Object.hasOwn(RULES, key) && RULES[key];
    if (!rule) throw new Error(`${file}: "${key}" is not a setting. The settings are: ${Object.keys(RULES).join(", ")}.`);
    if (!rule[0](value)) throw new Error(`${file}: "${key}" must be ${rule[1]}. ${SLASHES}`);
  }
  return { ...DEFAULTS, ...data };
}

export const CONFIG_FILE = process.env.CONSULT_CONFIG || join(ROOT, "config.local.json");
export const config = readConfig(CONFIG_FILE, Boolean(process.env.CONSULT_CONFIG));
