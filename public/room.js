// The conversation as a table with two sides: Claude's messages fall on the left, Antigravity's on the right, and the
// line between them counts the turns. The owner's words, system notes and diffs cross the whole table.
import { diffTotals, renderDiff } from "./diff.js";
import { render as renderMarkdown } from "./markdown.js";
import { $, h, timeOf } from "./ui.js";

export const NAMES = { claude: "Claude", antigravity: "Antigravity", owner: "You", system: "Room" };
const isAgent = (from) => from === "claude" || from === "antigravity";
const SPLIT_KEY = "consult-room-diff-split";

/** A reply ends the discussion for its side when its last line is AGREED. Returns the text without that line, or null. */
export function agreedBody(text) {
  const lines = text.trimEnd().split(/\r?\n/);
  return lines.at(-1).trim().replace(/[*_.`]/g, "") === "AGREED" ? lines.slice(0, -1).join("\n").trimEnd() : null;
}

/** Walks the messages and says, for each, its turn number and whether it completes an agreement between both sides. */
export function annotate(messages) {
  let turn = 0;
  let sinceReopen = []; // agent messages since the owner last spoke or a build began
  return messages.map((m) => {
    if (m.from === "owner" || m.kind === "start") sinceReopen = [];
    if (!isAgent(m.from)) return { m };
    turn++;
    const agreed = agreedBody(m.text) !== null;
    const prev = sinceReopen.at(-1);
    const accord = Boolean(agreed && prev && prev.from !== m.from && prev.agreed);
    sinceReopen.push({ from: m.from, agreed });
    return { m, turn, agreed, accord };
  });
}

function diffRow(m) {
  const totals = diffTotals(m.text);
  const view = h("div", { class: "diff-view" });
  const draw = () => view.replaceChildren(renderDiff(m.text, localStorage.getItem(SPLIT_KEY) === "1"));
  const mode = (split, label) =>
    h("button", {
      type: "button", class: "seg", "aria-pressed": String((localStorage.getItem(SPLIT_KEY) === "1") === split),
      onclick: (e) => {
        localStorage.setItem(SPLIT_KEY, split ? "1" : "0");
        for (const b of e.target.parentElement.children) b.setAttribute("aria-pressed", String(b === e.target));
        draw();
      },
    }, label);
  const box = h("details", { class: "diff-box", ontoggle: (e) => e.target.open && !view.firstChild && draw() },
    h("summary", {},
      h("span", { class: `who ${m.who ?? ""}` }, totals.files ? `${NAMES[m.who] ?? "They"} changed ${totals.files} ${totals.files === 1 ? "file" : "files"}` : `${NAMES[m.who] ?? "They"} changed nothing`),
      h("span", { class: "plus" }, `+${totals.added}`),
      h("span", { class: "minus" }, `−${totals.removed}`),
      h("time", { dateTime: m.ts }, timeOf(m.ts)),
    ),
    h("div", { class: "seg-group", role: "group", "aria-label": "Diff layout" }, mode(false, "One column"), mode(true, "Side by side")),
    view,
  );
  return h("div", { class: "row wide" }, h("article", { class: `diff ${m.who ?? ""}` }, box));
}

function rowFor({ m, turn, agreed }) {
  if (m.kind === "diff") return diffRow(m);
  if (m.from === "system") return h("div", { class: "row wide" }, h("p", { class: `note${m.kind === "start" ? " start" : ""}` }, m.text));
  if (!isAgent(m.from)) {
    return h("div", { class: "row wide" },
      h("article", { class: "msg owner" },
        h("header", {}, h("span", { class: "name" }, NAMES[m.from] ?? m.from), h("time", { dateTime: m.ts }, timeOf(m.ts))),
        renderMarkdown(m.text),
      ),
    );
  }
  const body = agreed ? agreedBody(m.text) : m.text;
  return h("div", { class: `row ${m.from}` },
    h("span", { class: "tick", title: `Turn ${turn}` }, String(turn)),
    h("article", { class: `msg ${m.from}${agreed ? " agreed" : ""}` },
      h("header", {},
        h("span", { class: "name" }, NAMES[m.from]),
        m.model && m.model !== "default" && h("span", { class: "model" }, m.model),
        h("time", { dateTime: m.ts }, timeOf(m.ts)),
      ),
      body ? renderMarkdown(body) : null,
      agreed && h("p", { class: "seal" }, "Agrees"),
    ),
  );
}

const accordRow = () => h("div", { class: "row wide" }, h("p", { class: "accord" }, h("span", { class: "accord-mark", "aria-hidden": "true" }), "Both agree"));

function liveRow(speaker, turn) {
  return h("div", { class: `row ${speaker} live`, data: { speaker } },
    h("span", { class: "tick" }, String(turn)),
    h("article", { class: `msg ${speaker}`, "aria-label": `${NAMES[speaker]} is writing` },
      h("header", {}, h("span", { class: "name" }, NAMES[speaker]), h("span", { class: "activity" }, "thinking")),
      h("p", { class: "live-text", "aria-hidden": "true" }), // read aloud once, when the finished message arrives
    ),
  );
}

/** The log view. `messages` is the room's list; live rows show replies while they are written. */
export function createLog(log) {
  let messages = [];
  const nearBottom = () => log.scrollHeight - log.scrollTop - log.clientHeight < 160;
  const toBottom = () => (log.scrollTop = log.scrollHeight);
  const turns = () => messages.filter((m) => isAgent(m.from)).length;
  const live = (speaker) => log.querySelector(`.live[data-speaker="${speaker}"]`);

  function draw(list) {
    messages = list;
    const rows = [];
    for (const a of annotate(messages)) {
      rows.push(rowFor(a));
      if (a.accord) rows.push(accordRow());
    }
    log.replaceChildren(...rows);
    toBottom();
  }

  /** Add one message. Returns false if it was already there (a reconnect can replay one). */
  function add(m) {
    if (messages.some((x) => x.id === m.id)) return false;
    const stick = nearBottom();
    messages.push(m);
    const a = annotate(messages).at(-1);
    const before = log.querySelector(".live");
    for (const row of [rowFor(a), a.accord && accordRow()]) if (row) log.insertBefore(row, before);
    if (stick) toBottom();
    return true;
  }

  /** Show a live row for each assistant now working, and drop the rest. */
  function setSpeakers(speakers) {
    for (const row of log.querySelectorAll(".live")) if (!speakers.includes(row.dataset.speaker)) row.remove();
    const stick = nearBottom();
    speakers.forEach((s, i) => live(s) || log.append(liveRow(s, turns() + 1 + i)));
    if (stick) toBottom();
  }

  function setStream(speaker, text, activity) {
    const row = live(speaker);
    if (!row) return;
    const stick = nearBottom();
    $(".live-text", row).textContent = text;
    $(".activity", row).textContent = activity || (text ? "writing" : "thinking");
    if (stick) toBottom();
  }

  function appendDelta(speaker, text) {
    const row = live(speaker);
    if (!row) return;
    const stick = nearBottom();
    $(".live-text", row).append(text); // a string is appended as text, never parsed
    $(".activity", row).textContent = "writing";
    if (stick) toBottom();
  }

  const setActivity = (speaker, text) => {
    const row = live(speaker);
    if (row) $(".activity", row).textContent = text;
  };

  return { draw, add, setSpeakers, setStream, appendDelta, setActivity };
}

// ---- build progress ----
const STEPS = {
  parallel: [["details", "Agree the details"], ["parallel", "Build in parallel"], ["check", "Check the files"], ["merge", "Merge both parts"], ["review", "Review in turns"], ["ready", "Ready for you"]],
  turns: [["details", "Agree the details"], ["turns", "Build in turns"], ["ready", "Ready for you"]],
};
const STAGE_TEXT = {
  starting: "Getting ready.",
  details: "Before anyone edits, they are settling the names, files and method they will both use.",
  parallel: "Each is building its own files, on its own copy.",
  check: "Someone edited files outside what was agreed. Look at the diffs, then continue or discard.",
  merge: "Putting both parts together.",
  review: "They are checking the whole change in turns.",
  turns: "They are building in turns on one copy.",
  stopped: "Stopped. Continue when you're ready, or discard.",
  ready: "Finished. Look it over, then merge it into your project or discard it.",
  failed: "The build couldn't finish. Discard it, then start again.",
};
export const OPEN_BUILD = Object.keys(STAGE_TEXT);

/** Draws the build bar from the room's saved build and whether they are working right now. */
export function showBuild(room, running) {
  const b = room?.build;
  const open = Boolean(b && OPEN_BUILD.includes(b.stage));
  $("#build").hidden = !open;
  $("#build-open").hidden = running || open;
  if (!open) return;
  const steps = STEPS[b.kind] ?? STEPS.turns;
  const at = b.stage === "stopped" || b.stage === "failed" ? b.stoppedAt ?? steps[0][0] : b.stage;
  const index = Math.max(0, steps.findIndex(([key]) => key === at));
  $("#build").dataset.stage = b.stage;
  $("#build-steps").replaceChildren(
    ...steps.map(([, label], i) => {
      const state = i < index || b.stage === "ready" ? "done" : i === index ? (b.stage === "failed" ? "failed" : b.stage === "stopped" || b.stage === "check" ? "waiting" : "now") : "next";
      return h("li", { class: state, "aria-current": i === index ? "step" : null }, label);
    }),
  );
  const branch = b.branches?.shared ? ` Branch ${b.branches.shared}.` : "";
  const waitingOnDetails = b.stage === "stopped" && b.stoppedAt === "details";
  $("#build-text").textContent = waitingOnDetails ? "The details aren't settled yet, so nothing has been edited. Continue to give them more turns, or tell them what to use first." : `${STAGE_TEXT[b.stage]}${branch}`;
  const canContinue = ["check", "ready"].includes(b.stage) || (b.stage === "stopped" && b.stoppedAt !== "parallel");
  $("#build-continue").hidden = running || !canContinue;
  $("#build-continue").textContent = b.stage === "check" ? "Continue and merge both parts" : b.stage === "ready" ? "More review turns" : "Continue";
  $("#build-merge").hidden = running || b.stage !== "ready";
  $("#build-discard").hidden = running;
}
