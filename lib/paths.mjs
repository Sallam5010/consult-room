// Where things live on disk. Every module takes its folders from here, so nothing depends on which file asks.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const ROOMS = process.env.CONSULT_ROOMS || join(ROOT, "rooms"); // overridable so tests use a throwaway folder
export const PUBLIC = join(ROOT, "public");
export const WORKTREES = process.env.CONSULT_WORKTREES || join(ROOT, "worktrees");
export const AGY_SAFE_SETTINGS = join(ROOT, "agy-safe-settings.json");
