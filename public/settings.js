// The Settings window: which folders are private, how locked down Claude runs, and where the two programs are.
// It reads and saves through /api/settings; a save is used from the next turn, with no restart.
import { NAMES } from "./room.js";
import { $, api, confirmDialog, toast } from "./ui.js";

const NOTE_KEY = "consult-room-note"; // a notice to show after the page reloads itself
const SAVED = "Settings saved. They are used from the next turn.";
const form = $("#settings-form");
const PROGRAMS = { claude: "claudePath", antigravity: "agyPath" };

// The same tidying the server does, so what is compared here is what will be stored: no spaces or quotes around an
// entry (Explorer's "Copy as path" adds quotes), no blank or repeated lines.
const tidy = (entry) => entry.trim().replace(/^"(.*)"$/, "$1").trim();
const lines = (text) => [...new Set(text.split("\n").map(tidy).filter(Boolean))];
// For telling whether an entry is still on a list: slashes and capitals don't matter to the folder check.
const same = (entry) => entry.replaceAll("/", "\\").toLowerCase();

function show(settings) {
  const f = form.elements;
  f.blockedFolders.value = settings.blockedFolders.join("\n");
  f.blockedNames.value = settings.blockedNames.join("\n");
  f.claudeRestricted.checked = settings.claudeRestricted;
  f.claudePath.value = settings.claudePath;
  f.agyPath.value = settings.agyPath;
  for (const [who, tool] of Object.entries(settings.tools)) {
    const line = $(`#found-${who}`);
    line.textContent = tool.ok ? `In use: ${tool.path}` : tool.error;
    line.classList.toggle("missing", !tool.ok);
  }
  $("#settings-file").textContent = settings.file;
}

export async function openSettings() {
  $("#settings-error").textContent = "";
  show(await api("/api/settings"));
  $("#settings-dialog").showModal();
}

/** What a save would loosen, set against the settings in force, in plain words. "" when it loosens nothing. */
function loosened(now, next) {
  // Each list on its own: a folder moved to the names list is no longer protected the way a folder is.
  const gone = (before, after) => before.filter((entry) => !after.map(same).includes(same(entry)));
  const dropped = [...gone(now.blockedFolders, next.blockedFolders), ...gone(now.blockedNames, next.blockedNames)];
  const parts = [];
  if (dropped.length) parts.push(`No longer private: ${dropped.join(", ")}.`);
  if (now.claudeRestricted && !next.claudeRestricted) parts.push("Claude will run with your own Claude settings, and with whatever a project sets up for it.");
  for (const [who, key] of Object.entries(PROGRAMS)) {
    if (next[key] && next[key] !== now[key]) parts.push(`${NAMES[who]} will be run from ${next[key]}.`);
  }
  return parts.join(" ");
}

let saving = false; // one save at a time, however often Save is pressed
form.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (saving) return;
  saving = true;
  $("#settings-error").textContent = "";
  try {
    const f = form.elements;
    const next = {
      blockedFolders: lines(f.blockedFolders.value),
      blockedNames: lines(f.blockedNames.value),
      claudeRestricted: f.claudeRestricted.checked,
      claudePath: tidy(f.claudePath.value),
      agyPath: tidy(f.agyPath.value),
    };
    // Compared with what is in force this moment, not with what this window showed when it opened: another
    // window may have saved since.
    const now = await api("/api/settings");
    const risk = loosened(now, next);
    if (risk && !(await confirmDialog({ title: "Loosen these protections?", body: risk, action: "Save anyway", danger: true }))) return;
    const after = await api("/api/settings", next);
    $("#settings-dialog").close();
    // Only the folders this save added: one that was already listed has been pointed out before.
    const had = now.blockedFolders.map(same);
    const unseen = after.missingFolders.filter((folder) => !had.includes(same(folder)));
    if (unseen.length) toast(`Saved. Not on this PC right now, so check the spelling: ${unseen.join(", ")}`, "error");
    if (next.claudePath === now.claudePath && next.agyPath === now.agyPath) return void toast(SAVED);
    // Another program may offer other models: start the page afresh so every list is read again.
    sessionStorage.setItem(NOTE_KEY, SAVED);
    location.reload();
  } catch (err) {
    $("#settings-error").textContent = err.message;
  } finally {
    saving = false;
  }
});

const note = sessionStorage.getItem(NOTE_KEY);
if (note) {
  sessionStorage.removeItem(NOTE_KEY);
  toast(note);
}
