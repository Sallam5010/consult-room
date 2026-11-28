// Gives the checks their own settings file, so they never read this PC's config.local.json.
// Import it before anything from lib/ (settings are read once, when lib/config.mjs loads).
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** A fresh throwaway folder, by its real long name (a temp folder is sometimes given in the short 8.3 form). */
export const temp = (name) => realpathSync.native(mkdtempSync(join(tmpdir(), `consult-${name}-`)));

export const HOME = temp("settings");
export const VAULT = join(HOME, "private-vault"); // a blocked folder
export const SIDE_DOOR = join(HOME, "side-door"); // a shortcut folder (junction) that leads into it
export const OPEN = join(HOME, "open-project"); // an ordinary folder beside it
export const BLOCKED_NAME = "secret-keys";
export const BLOCKED_PAIR = "clients/records"; // a blocked name written with a slash

mkdirSync(join(VAULT, "app"), { recursive: true });
mkdirSync(OPEN);
symlinkSync(VAULT, SIDE_DOOR, "junction");

export const SETTINGS = join(HOME, "settings.json");
writeFileSync(SETTINGS, JSON.stringify({ blockedFolders: [VAULT], blockedNames: [BLOCKED_NAME, BLOCKED_PAIR] }));
process.env.CONSULT_CONFIG = SETTINGS;
// The checks never run the real programs, and must pass on a PC that has neither.
delete process.env.CLAUDE_BIN;
delete process.env.AGY_BIN;
