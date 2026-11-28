// Consult Room page: the room list, the open room, live updates, and everything the owner can press.
import { NAMES, createLog, showBuild } from "./room.js";
import { openSettings } from "./settings.js";
import { $, api, applyTheme, attempt, confirmDialog, h, toast, toggleTheme } from "./ui.js";

const FOLDER_KEY = "consult-room-folder";
const state = { id: "", room: null, running: false, speaker: null, events: null, rooms: [] };
const log = createLog($("#log"));

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const speakers = () => (!state.running || !state.speaker ? [] : state.speaker === "both" ? ["claude", "antigravity"] : [state.speaker]);

// ---- room list ----
function roomLink(r) {
  const working = r.running ? (r.speaker === "both" ? "Both are building" : r.speaker ? `${NAMES[r.speaker]} is writing` : "Working") : "";
  return h("a", { href: `#${r.id}`, class: r.running ? `working ${r.speaker ?? ""}` : "", "aria-current": r.id === state.id ? "page" : null },
    h("span", { class: "room-title" }, r.title),
    h("small", {}, working || plural(r.count, "message")),
  );
}

async function loadRooms() {
  const q = $("#search").value.trim();
  const { rooms } = await api(`/api/rooms${q ? `?q=${encodeURIComponent(q)}` : ""}`);
  state.rooms = rooms;
  const open = rooms.filter((r) => !r.archived);
  const archived = rooms.filter((r) => r.archived);
  $("#room-list").replaceChildren(...(open.length ? open.map(roomLink) : [h("p", { class: "none" }, q ? "No room matches that." : "No rooms yet.")]));
  $("#archived").hidden = !archived.length;
  $("#archived-count").textContent = archived.length ? `(${archived.length})` : "";
  $("#archived-list").replaceChildren(...archived.map(roomLink));
  if (archived.some((r) => r.id === state.id) || (q && archived.length)) $("#archived").open = true;
}
let roomsTimer = null;
const loadRoomsSoon = (ms = 120) => {
  clearTimeout(roomsTimer);
  roomsTimer = setTimeout(() => attempt(loadRooms), ms);
};

// ---- the open room ----
function showStatus() {
  const { running, speaker } = state;
  const s = $("#status");
  s.className = `status ${running ? (speaker === "both" ? "both" : speaker ?? "busy") : ""}`;
  s.textContent = !running ? "Idle" : speaker === "both" ? "Both are building" : speaker ? `${NAMES[speaker]} is writing` : "Working";
  $("#talk").hidden = running;
  $("#stop").hidden = !running;
  log.setSpeakers(speakers());
  showBuild(state.room, running);
}

function showRoom() {
  const { room } = state;
  document.title = `${room.title} - Consult Room`;
  $("#room-title").textContent = room.title;
  $("#room-folder").textContent = room.folder;
  $("#room-task").textContent = room.task;
  $("#archive").textContent = room.archived ? "Bring back from archive" : "Archive";
  $("#export").href = `/api/rooms/${room.id}/export`;
  showBuild(room, state.running);
}

function listen(id) {
  state.events?.close();
  const events = new EventSource(`/api/events${id ? `?room=${id}` : ""}`);
  state.events = events;
  const on = (name, fn) => events.addEventListener(name, (e) => state.events === events && fn(JSON.parse(e.data)));
  let dropped = false;
  events.onerror = () => (dropped = true);
  events.onopen = () => {
    // Back after a break (the server restarted, the PC slept): reload so nothing said meanwhile is missing.
    if (dropped) attempt(() => openRoom(state.id));
    dropped = false;
  };
  on("rooms", () => loadRoomsSoon());
  on("message", (m) => log.add(m));
  on("status", (status) => {
    Object.assign(state, status);
    showStatus();
    for (const s of speakers()) log.setStream(s, "", ""); // a new turn starts clean; what is half-written follows
  });
  on("room", (room) => {
    state.room = room;
    showRoom();
  });
  on("stream", (s) => log.setStream(s.speaker, s.text, s.activity));
  on("delta", (d) => log.appendDelta(d.speaker, d.text));
  on("activity", (a) => log.setActivity(a.speaker, a.text));
  on("gone", () => {
    toast("This room was deleted.");
    location.hash = "";
  });
}

async function openRoom(id) {
  state.id = id;
  if (!id) {
    state.room = null;
    document.title = "Consult Room";
    $("#stage").hidden = true;
    document.body.classList.remove("has-room");
    $("#empty").hidden = false;
    listen("");
    return loadRooms();
  }
  const data = await api(`/api/rooms/${id}`);
  if (state.id !== id) return; // another room was opened while this one loaded
  Object.assign(state, { room: data.room, running: data.running, speaker: data.speaker });
  $("#empty").hidden = true;
  $("#stage").hidden = false;
  document.body.classList.add("has-room");
  $("#models-saved").textContent = "";
  $("#room-menu").open = false;
  showRoom();
  log.draw(data.messages);
  showStatus();
  modelsReady.then(() => {
    if (state.id === id) for (const sel of document.querySelectorAll("#seats select")) sel.value = state.room[sel.name] ?? "";
  });
  listen(id);
  return loadRooms();
}

// ---- talking ----
/** Sends what is in the box. The box is emptied at once, so a second press can't send it twice. */
async function send() {
  const box = $("#say");
  const text = box.value.trim();
  if (!text || !state.id) return false;
  box.value = "";
  try {
    await api(`/api/rooms/${state.id}/messages`, { from: "owner", text });
  } catch (e) {
    if (!box.value) box.value = text; // it wasn't sent: give the words back
    throw e;
  }
  return true;
}
let starting = false;
const talk = () =>
  attempt(async () => {
    if (!state.id || state.running || starting) return;
    starting = true;
    try {
      await send(); // anything typed goes in first, so they answer it
      await api(`/api/rooms/${state.id}/run`, { rounds: Number($("#rounds").value) });
    } finally {
      starting = false;
    }
  });
const stop = () => state.id && state.running && attempt(() => api(`/api/rooms/${state.id}/stop`, {}));

$("#send").addEventListener("click", () => attempt(send));
$("#talk").addEventListener("click", talk);
$("#stop").addEventListener("click", stop);

// ---- room options ----
const closeMenu = () => ($("#room-menu").open = false);
document.addEventListener("click", (e) => !e.target.closest("#room-menu") && closeMenu());
$("#export").addEventListener("click", closeMenu);

$("#rename").addEventListener("click", () => {
  closeMenu();
  $("#rename-error").textContent = "";
  $("#rename-form").elements.title.value = state.room.title;
  $("#rename-dialog").showModal();
  $("#rename-form").elements.title.select();
});
$("#rename-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    await api(`/api/rooms/${state.id}/rename`, { title: e.target.elements.title.value });
    $("#rename-dialog").close();
  } catch (err) {
    $("#rename-error").textContent = err.message;
  }
});

$("#archive").addEventListener("click", () => {
  closeMenu();
  const archived = !state.room.archived;
  attempt(async () => {
    await api(`/api/rooms/${state.id}/archive`, { archived });
    toast(archived ? "Room archived." : "Room brought back.");
  });
});

$("#delete").addEventListener("click", async () => {
  closeMenu();
  const { id, title } = state.room;
  const yes = await confirmDialog({ title: "Delete this room?", body: `"${title}" and its conversation will be removed from the list. Your project is not touched.`, action: "Delete room", danger: true });
  if (!yes) return;
  attempt(async () => {
    state.events?.close(); // this page asked for it, so it doesn't need telling that the room is gone
    try {
      await api(`/api/rooms/${id}/delete`, {});
    } catch (e) {
      listen(id);
      throw e;
    }
    toast("Room deleted.");
    location.hash = "";
  });
});

// ---- build mode ----
const buildCall = (action, body = {}) => attempt(() => api(`/api/rooms/${state.id}/build/${action}`, body));

$("#build-open").addEventListener("click", () => {
  $("#build-error").textContent = "";
  $("#build-dialog").showModal();
});
$("#build-form").addEventListener("change", (e) => {
  $("#split").hidden = new FormData(e.currentTarget).get("kind") !== "parallel";
});
$("#suggest").addEventListener("click", async () => {
  const btn = $("#suggest");
  btn.disabled = true;
  btn.textContent = "Claude is reading the plan…";
  try {
    const split = await api(`/api/rooms/${state.id}/build/split`, {});
    $("#build-form").elements.claude.value = split.claude.join("\n");
    $("#build-form").elements.antigravity.value = split.antigravity.join("\n");
  } catch (e) {
    $("#build-error").textContent = e.message;
  } finally {
    btn.disabled = false;
    btn.textContent = "Suggest a split from the talk";
  }
});
$("#build-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    await api(`/api/rooms/${state.id}/build/start`, Object.fromEntries(new FormData(e.target)));
    $("#build-dialog").close();
  } catch (err) {
    $("#build-error").textContent = err.message;
  }
});
$("#build-continue").addEventListener("click", () => buildCall("continue", { rounds: Number($("#rounds").value) }));
$("#build-merge").addEventListener("click", async () => {
  const b = state.room.build;
  const yes = await confirmDialog({ title: "Merge into your project?", body: `Branch ${b.branches.shared} will be merged into ${b.branch}, the branch your folder is on.`, action: "Merge" });
  if (yes && (await buildCall("merge"))) toast("Merged into your project.");
});
$("#build-discard").addEventListener("click", async () => {
  const yes = await confirmDialog({ title: "Discard this build?", body: "The copies and their branches are deleted. Your project stays as it was.", action: "Discard build", danger: true });
  if (yes) buildCall("discard");
});

// ---- models: the lists are read once; a change at a seat is saved at once and used from the next turn ----
const modelsReady = api("/api/models")
  .then((lists) => {
    for (const sel of document.querySelectorAll("select[data-models]")) {
      const list = sel.dataset.models === "efforts" ? lists.efforts.map((e) => [e, e ? `Effort: ${e}` : "Effort: default"]) : lists[sel.dataset.models];
      sel.replaceChildren(...list.map(([value, label]) => new Option(label, value)));
    }
  })
  .catch((e) => toast(e.message, "error"));

// Said once, when the page opens: an assistant that isn't installed, before a talk fails because of it.
api("/api/health")
  .then(({ tools = {} }) => {
    for (const [who, ok] of Object.entries(tools)) {
      if (!ok) toast(`${NAMES[who]} wasn't found on this PC. Install it and start the Consult Room again, or say where it is in Settings.`, "error");
    }
  })
  .catch(() => {}); // a server that isn't answering is reported by the room list

for (const sel of document.querySelectorAll("#seats select")) {
  sel.addEventListener("change", () =>
    attempt(async () => {
      const body = Object.fromEntries([...document.querySelectorAll("#seats select")].map((s) => [s.name, s.value]));
      await api(`/api/rooms/${state.id}/settings`, body);
      $("#models-saved").textContent = "Saved for the next turn";
    }),
  );
}

// ---- new room ----
function newRoom() {
  $("#form-error").textContent = "";
  const form = $("#room-form");
  if (!form.elements.folder.value) form.elements.folder.value = localStorage.getItem(FOLDER_KEY) ?? "";
  $("#room-dialog").showModal();
  form.elements.title.focus();
}
$("#new-room").addEventListener("click", newRoom);
$("#empty-new").addEventListener("click", newRoom);
$("#room-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const fields = Object.fromEntries(new FormData(e.target));
  try {
    const room = await api("/api/rooms", fields);
    localStorage.setItem(FOLDER_KEY, fields.folder);
    $("#room-dialog").close();
    e.target.reset();
    location.hash = room.id;
  } catch (err) {
    $("#form-error").textContent = err.message;
  }
});

// ---- dialogs, theme, search, keys ----
document.addEventListener("click", (e) => e.target.closest("[data-close]")?.closest("dialog").close());
$("#confirm-ok").addEventListener("click", () => $("#confirm").close("ok"));
$("#skip").addEventListener("click", () => (state.id ? $("#say") : $("#empty-new")).focus());
$("#theme").addEventListener("click", toggleTheme);
$("#keys").addEventListener("click", () => $("#keys-dialog").showModal());
$("#settings").addEventListener("click", () => attempt(openSettings));
$("#search").addEventListener("input", () => loadRoomsSoon(200));

function stepRoom(by) {
  const ids = state.rooms.filter((r) => !r.archived || r.id === state.id).map((r) => r.id);
  if (!ids.length) return;
  const at = ids.indexOf(state.id);
  location.hash = ids[(at + by + ids.length) % ids.length] ?? ids[0];
}

document.addEventListener("keydown", (e) => {
  const typing = e.target instanceof Element && e.target.closest("input, textarea, select");
  const inDialog = Boolean(document.querySelector("dialog[open]"));
  if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && e.target.id === "say") return void attempt(send);
  if (e.key === "Escape") closeMenu();
  if (inDialog) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
    e.preventDefault();
    $("#search").focus();
    $("#search").select();
  } else if (e.altKey && e.key.toLowerCase() === "n") {
    e.preventDefault();
    newRoom();
  } else if (e.altKey && e.key.toLowerCase() === "t") {
    e.preventDefault();
    talk();
  } else if (e.altKey && e.key.toLowerCase() === "s") {
    e.preventDefault();
    stop();
  } else if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
    e.preventDefault();
    stepRoom(e.key === "ArrowUp" ? -1 : 1);
  } else if (e.key === "?" && !typing) $("#keys-dialog").showModal();
});

// ---- start ----
applyTheme();
const openFromHash = () =>
  openRoom(location.hash.slice(1)).catch((e) => {
    if (state.id) toast(e.message, "error");
    if (location.hash) location.hash = "";
    else openRoom("").catch((err) => toast(err.message, "error"));
  });
window.addEventListener("hashchange", openFromHash);
openFromHash();

