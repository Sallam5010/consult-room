// Build mode: Claude and Antigravity change the project's files, each in its own git worktree (a separate copy on its own
// branch), so the owner's folder and branch are untouched until the owner presses Merge.
//
//   parallel: each builds the files it owns at the same time -> ownership check -> both parts merged -> review turns
//   turns:    they take turns on one shared copy
// Every turn is committed, the diff is shown in the room, and the talk ends when both say AGREED without changing anything.
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join, matchesGlob, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { AGENTS, OTHER, ask, bothAgreed, transcript } from "./agents.mjs";
import { WORKTREES } from "./paths.mjs";

const pexec = promisify(execFile);
const DIFF_LIMIT = 12_000; // characters of diff in a prompt (Antigravity's prompt rides on a ~32k command line)
const STAT_LIMIT = 3_000; // a change touching hundreds of files would otherwise push the prompt past that line
const TALK_LIMIT = 10_000;

export async function git(cwd, ...args) {
  const { stdout } = await pexec("git", args, { cwd, windowsHide: true, maxBuffer: 50_000_000 });
  return stdout.trim();
}

/** The git repo holding the room's folder: its root, current commit, and the folder's path inside it. */
export async function repoOf(folder) {
  let root;
  try {
    root = resolve(await git(folder, "rev-parse", "--show-toplevel"));
  } catch {
    throw new Error("Build mode needs the project folder to be in a git repository.");
  }
  // A brand-new project has a repository but nothing saved in it yet, and a copy can only be made from a saved state.
  const base = await git(root, "rev-parse", "--verify", "HEAD").catch(() => {
    throw new Error("This project has no commit yet. Make a first commit (an empty README is enough), then start building.");
  });
  const branch = await git(root, "rev-parse", "--abbrev-ref", "HEAD");
  return { root, base, branch, sub: relative(root, resolve(folder)) };
}

/** Files (repo-relative, forward slashes) that one agent changed but doesn't own. Globs are relative to the project folder. */
export function outsideOwnership(files, globs, sub = "") {
  const prefix = sub ? `${sub.split(sep).join("/")}/` : "";
  return files.filter((f) => {
    if (prefix && !f.startsWith(prefix)) return true;
    const rel = f.slice(prefix.length);
    return !globs.some((g) => matchesGlob(rel, g.trim()));
  });
}

async function commitAll(cwd, who, message) {
  await git(cwd, "add", "-A");
  if (!(await git(cwd, "status", "--porcelain"))) return false;
  await git(cwd, "-c", `user.name=${who} (consult room)`, "-c", "user.email=consult-room@localhost", "commit", "-q", "-m", message);
  return true;
}

async function diffOf(cwd, from, to = "HEAD", limit = DIFF_LIMIT) {
  let stat = await git(cwd, "diff", "--stat", from, to);
  if (stat.length > STAT_LIMIT) stat = `… (earlier files left out)\n${stat.slice(-STAT_LIMIT)}`; // the summary line is last
  let diff = await git(cwd, "diff", from, to);
  if (diff.length > limit) diff = `${diff.slice(0, limit)}\n… (diff cut short; read the files for the rest)`;
  // --no-renames: a moved file is listed under both names, so moving someone else's file can't slip past the ownership check
  return { stat, diff, files: (await git(cwd, "diff", "--name-only", "--no-renames", from, to)).split("\n").filter(Boolean) };
}

const worktreeDir = (id, name) => join(WORKTREES, id, name);

// Folders and files that can make git, an editor or an assistant run commands. The assistants may not touch them:
// they have no shell, and a hook or a settings file would be a way around that.
const SETTINGS = /(^|[\s"/])(\.claude|\.git|\.husky|\.vscode|\.gemini|\.antigravity|\.agy|\.cursor)(\/|"|$)|(^|[\s"/])\.mcp\.json("|$)/;

/** From `git status --porcelain --ignored`: the changed paths that are git or tool settings. */
export function settingsTouched(status) {
  return status.split("\n").map((line) => line.trimEnd()).filter((line) => SETTINGS.test(line)).map((line) => line.replace(/^.{0,2}\s+/, ""));
}

/** The small `.git` file that ties a worktree to the owner's repository. */
function gitLink(path) {
  try {
    return readFileSync(join(path, ".git"), "utf8");
  } catch {
    return null;
  }
}

/**
 * Run before the room uses git in a copy an assistant has worked in. Stops the build if the copy's link to the
 * repository was rewritten (checked first, without git, since git would follow it) or settings were added or changed.
 */
async function guard(b, name, who) {
  const path = b.paths[name];
  const relinked = b.links?.[name] !== undefined && gitLink(path) !== b.links[name];
  const touched = relinked ? [".git"] : settingsTouched(await git(path, "status", "--porcelain", "--ignored"));
  if (!touched.length) return;
  const culprit = who ? AGENTS[who].name : "An assistant";
  throw new Error(`${culprit} changed git or tool settings (${touched.slice(0, 5).join(", ")}). Those can make commands run, so the build was stopped. Discard it; your project was not changed.`);
}

/** Stages where the assistants are at work. One of these on disk at start-up means the app closed mid-build. */
const WORKING = ["starting", "details", "parallel", "merge", "review", "turns"];

/**
 * A build left mid-work by a restart: null if it wasn't, else how it should be marked. Settling the details (nothing
 * is edited yet) and the review and turn stages (from the shared copy) can go on; anything else is marked failed so
 * the owner can discard it cleanly.
 */
export function recoverBuild(build) {
  if (!build || !WORKING.includes(build.stage)) return null;
  const resumable = build.stage === "details" || (["review", "turns"].includes(build.stage) && build.paths?.shared);
  return resumable ? { ...build, stage: "stopped", stoppedAt: build.stage } : { ...build, stage: "failed" };
}

async function addWorktree(root, path, branch, from) {
  mkdirSync(join(path, ".."), { recursive: true });
  await git(root, "worktree", "add", "-q", "-b", branch, path, from);
}

/** Remove every worktree and branch a build made (after a merge, or when the owner discards it). */
export async function cleanUp(build) {
  // Only folders inside this app's worktrees folder are ever deleted, whatever a room's saved details say.
  const home = `${resolve(WORKTREES)}${sep}`.toLowerCase(); // Windows paths don't care about case
  const paths = Object.values(build.paths ?? {}).filter((p) => typeof p === "string" && resolve(p).toLowerCase().startsWith(home));
  for (const path of paths) {
    if (existsSync(path)) await git(build.root, "worktree", "remove", "--force", path).catch(() => rmSync(path, { recursive: true, force: true }));
  }
  await git(build.root, "worktree", "prune").catch(() => {});
  const roomDir = paths[0] && resolve(paths[0], "..");
  if (roomDir && roomDir.toLowerCase() !== resolve(WORKTREES).toLowerCase()) rmSync(roomDir, { recursive: true, force: true });
  for (const branch of Object.values(build.branches ?? {})) await git(build.root, "branch", "-D", branch).catch(() => {});
}

/** Merge the finished build into the branch the owner's folder is on. Refuses if that folder has uncommitted changes. */
export async function mergeIntoProject(build, title) {
  if (await git(build.root, "status", "--porcelain", "--untracked-files=no")) {
    throw new Error("Your project has uncommitted changes. Commit or put them aside first, then press Merge again.");
  }
  // No git name set (common on a fresh PC): sign the merge as the room, the same way its commits are signed.
  const named = (await git(build.root, "config", "user.name").catch(() => "")) && (await git(build.root, "config", "user.email").catch(() => ""));
  const who = named ? [] : ["-c", "user.name=Consult room", "-c", "user.email=consult-room@localhost"];
  try {
    await git(build.root, ...who, "merge", "--no-ff", "-m", `Consult room: ${title}`, build.branches.shared);
  } catch (e) {
    const clashed = await git(build.root, "diff", "--name-only", "--diff-filter=U").catch(() => "");
    await git(build.root, "merge", "--abort").catch(() => {});
    const why = clashed ? `it clashed with changes in your project (${clashed.split("\n").join(", ")})` : (e.stderr || e.message).trim().split("\n")[0];
    throw new Error(`Nothing was merged: ${why}`);
  }
}

// ---- prompts ----
const RULES = [
  "You may read and edit files in this folder. You cannot run commands (no builds, tests, installs or git); the room commits your changes for you.",
  "Never write patient or other personal data, passwords, API keys or other secrets into files.",
];

// ---- settling the details: the step before anyone edits ----
// A plain talk never asks for this. It happens once the owner presses Start building: the two must first hold one
// written list of the small things (names, files, shapes, method), so their work fits together.
export const DETAILS_HEADING = "Agreed details";
const DETAILS_ROUNDS = 6; // turns they get to settle it, each time the owner starts or continues
const DETAILS_LIMIT = 3_000; // characters of the list carried into every build prompt
const BUILD_TALK_LIMIT = 4_000; // once that list exists, less of the talk needs to ride along with it

export function detailsPrompt(room, speaker, messages, build) {
  const me = AGENTS[speaker].name;
  const other = AGENTS[OTHER[speaker]].name;
  const split = build.kind === "parallel"
    ? [`The owner has split the files: you edit ${build.own[speaker].join(", ")}; ${other} edits ${build.own[OTHER[speaker]].join(", ")}. You will build at the same time, each on your own copy, without seeing each other's work until it is merged.`]
    : ["You will take turns editing one shared copy."];
  return [
    `You are ${me}, an AI coding assistant, about to build a change together with ${other} for the owner of this project.`,
    `Project folder: ${room.folder}. Read what is there before you answer. Do not edit anything yet.`,
    "Never include or ask for patient or other personal data, passwords, API keys or other secrets.",
    ...split,
    `Before either of you writes a line, you two must settle the details, so that what each of you builds fits the other's exactly.`,
    "",
    "Task from the owner:",
    room.task,
    "",
    "Conversation so far (oldest first):",
    transcript(messages, TALK_LIMIT) || "(nothing yet)",
    "",
    "How to settle them:",
    "1. What the project already decides, you follow. Look at how its files and folders are named and laid out, its naming style, the functions and data shapes that exist, the libraries it uses, how it handles errors, how it is tested. Do not invent a second way of doing something it already does. For each habit you rely on, name the file that shows it.",
    "2. What this task needs and the project does not already decide, you decide now, exactly. In a new or empty project that is everything:",
    "   - Names: every new function, variable, class, constant, setting, route and event, spelled exactly as it will be written.",
    "   - Words: one word for each thing, used by both of you.",
    "   - Shapes: the exact inputs, outputs and data passed between your parts.",
    "   - Files and folders: where each new or changed file goes and what it is called.",
    "   - Who does what, and in what order.",
    "   - Method: the approach, step by step. No new library unless you both accept it.",
    "   - Checks: how you will both know it works.",
    "",
    `Reply with the whole list under a line that says only: ${DETAILS_HEADING}`,
    `Keep it a tight list, not an essay (under 350 words). If ${other} has already posted a list, post the complete corrected list, not just your changes.`,
    `Only when the latest list stands exactly as it is for both of you (${other} posted it and you would change nothing, or you posted it and ${other} accepted it unchanged), reply with one short line instead, and end with a line containing only: AGREED`,
  ].join("\n");
}

/** The list both accepted: the newest message since the build began that carries the heading, without its AGREED line. */
export function agreedDetails(messages) {
  const since = messages.slice(messages.findLastIndex((m) => m.kind === "start") + 1).filter((m) => m.from in AGENTS);
  const strip = (text) => text.trim().replace(/\n?\s*[*_`]*AGREED[*_.`]*\s*$/, "").trim();
  // The heading on a line of its own marks a list. The words alone don't: "I accept your agreed details" is not one.
  const heading = new RegExp(`^[\\s#*_>-]*${DETAILS_HEADING}[\\s*_:#]*$`, "im");
  const withList = since.findLast((m) => heading.test(m.text));
  // No heading anywhere: fall back to the fullest thing either of them said, rather than building on nothing.
  const raw = withList ? withList.text.slice(withList.text.search(heading)) : since.toSorted((a, b) => b.text.length - a.text.length)[0]?.text ?? "";
  const text = strip(raw);
  return text.length > DETAILS_LIMIT ? `${text.slice(0, DETAILS_LIMIT)}\n(list cut short)` : text;
}

/** The lines every build prompt carries once the details are settled. */
const detailsLines = (details, other) =>
  details
    ? [
        "",
        `The details you and ${other} agreed before building. Follow them exactly: the same names, the same files, the same shapes. Where they are silent, copy what the project already does, and tell ${other} what you chose:`,
        details,
      ]
    : [];

function partPrompt(room, speaker, messages, own, cwd, details) {
  const me = AGENTS[speaker].name;
  const other = AGENTS[OTHER[speaker]].name;
  return [
    `You are ${me}, an AI coding assistant, building your part of a change together with ${other}, for the owner of this project.`,
    `Work in this folder (your own copy of the project): ${cwd}`,
    ...RULES,
    `Your files (globs, relative to that folder): ${own[speaker].join(", ")}`,
    `${other} owns: ${own[OTHER[speaker]].join(", ")}. ${other} is editing those at the same time, so do not touch them, or any other file.`,
    "",
    "Task from the owner:",
    room.task,
    ...detailsLines(details, other),
    "",
    "The plan you two agreed (conversation, oldest first):",
    transcript(messages, details ? BUILD_TALK_LIMIT : TALK_LIMIT) || "(no talk yet: follow the task)",
    "",
    `Build your part now. Then reply with a short note for ${other} (under 200 words): what you changed, and the names, routes or data shapes ${other} relies on. Do not write AGREED.`,
  ].join("\n");
}

function reviewPrompt(room, speaker, messages, changes, cwd, fresh, details) {
  const me = AGENTS[speaker].name;
  const other = AGENTS[OTHER[speaker]].name;
  return [
    `You are ${me}, an AI coding assistant, working on a change together with ${other} for the owner of this project. You take turns on the same files.`,
    `Work in this folder: ${cwd}`,
    ...RULES,
    "",
    "Task from the owner:",
    room.task,
    ...detailsLines(details, other),
    "",
    "Conversation (oldest first):",
    transcript(messages, details ? BUILD_TALK_LIMIT : TALK_LIMIT) || "(nothing yet)",
    "",
    changes.stat ? `Changes so far, against the start:\n${changes.stat}\n\n${changes.diff}` : "No changes yet: you start the work.",
    "",
    fresh
      ? `Build the agreed plan, as much as you can this turn. Then reply briefly to ${other}: what you did and what is left.`
      : `Check the whole change against the plan${details ? " and the agreed details (every name, file and shape)" : ""}, especially where the parts meet. Fix what is wrong or missing by editing the files. Then reply briefly to ${other}: what you checked and what you changed.`,
    `Only if the whole change is complete and correct and you changed nothing this turn, end with a line containing only: AGREED`,
  ].join("\n");
}

// ---- the flow ----
/**
 * Runs a build. ctx: { id, room (meta), build, readMessages(), addMessage(from, text, extra), setStatus(speaker),
 * saveBuild(build), watch(child), onEvent(who) -> listener for that assistant's live output, state: { stop } }.
 */
export async function runBuild(ctx, options = {}) {
  try {
    return await buildSteps(ctx, options);
  } catch (e) {
    // Anything unexpected (a git error, a crash): mark it failed so the owner can Discard it cleanly.
    ctx.saveBuild({ ...ctx.build, stage: "failed" });
    throw e;
  }
}

/** Whose turn it is inside a build: the other side of the last one to speak since it began, else the room's first speaker. */
function nextBuilder(messages, first) {
  const last = messages.slice(messages.findLastIndex((m) => m.kind === "start") + 1).findLast((m) => m.from in AGENTS);
  return last ? OTHER[last.from] : first;
}

/**
 * The step before any edit. They take turns, reading only, until both accept one written list of details.
 * Returns true once they have; otherwise the build is left stopped at this step, to be continued or discarded.
 */
async function settleDetails(ctx, b) {
  const { room, state, watch } = ctx;
  const pause = () => void ctx.saveBuild({ ...b, stage: "stopped", stoppedAt: "details" });
  for (let i = 0; i < DETAILS_ROUNDS && !state.stop; i++) {
    const messages = ctx.readMessages();
    if (bothAgreed(messages)) break;
    const speaker = nextBuilder(messages, room.first);
    ctx.setStatus(speaker);
    try {
      const reply = await ask(speaker, detailsPrompt(room, speaker, messages, b), room, watch, { onEvent: ctx.onEvent?.(speaker) });
      if (state.stop) break;
      ctx.addMessage(speaker, reply, { model: AGENTS[speaker].model(room) });
    } catch (e) {
      if (!state.stop) ctx.addMessage("system", e.message);
      return pause();
    }
  }
  if (state.stop) return pause();
  const messages = ctx.readMessages();
  if (!bothAgreed(messages)) {
    ctx.addMessage("system", "They haven't settled the details yet, so nothing has been edited. Press Continue to give them more turns, or tell them what to use and then press Continue.");
    return pause();
  }
  b.details = agreedDetails(messages);
  b.stage = b.kind === "parallel" ? "parallel" : "turns";
  ctx.saveBuild(b);
  // Marked like the build's start: agreeing on the list is not agreeing that the work is done, so the next
  // "both agree" has to be earned again, on the finished change.
  ctx.addMessage("system", "Details settled. Now they build to that list.", { kind: "start" });
  return true;
}

async function buildSteps(ctx, { rounds = 6, resume = false } = {}) {
  const { room, id, state, watch } = ctx;
  const b = ctx.build;
  const live = (who) => ctx.onEvent?.(who);

  if (resume) {
    if (b.stage === "stopped") b.stage = b.stoppedAt;
    if (b.stage === "ready") b.stage = b.kind === "parallel" ? "review" : "turns";
    ctx.saveBuild(b); // so the room shows them at work again, not "stopped"
  } else {
    b.paths = {};
    b.branches = {};
    b.links = {};
    b.stage = "details";
    ctx.saveBuild(b);
    ctx.addMessage("system", `Build started (${b.kind === "parallel" ? "in parallel" : "taking turns"}) from ${b.branch} @ ${b.base.slice(0, 7)}. First they settle the details. Your folder is not touched until you press Merge.`, { kind: "start" });
  }

  if (b.stage === "details" && !(await settleDetails(ctx, b))) return;

  if (b.kind === "parallel" && b.stage === "parallel") {
    for (const who of ["claude", "antigravity"]) {
      b.branches[who] = `consult/${id}/${who}`;
      b.paths[who] = worktreeDir(id, who);
      await addWorktree(b.root, b.paths[who], b.branches[who], b.base);
      b.links[who] = gitLink(b.paths[who]);
    }
    ctx.saveBuild(b);
    ctx.setStatus("both");
    const messages = ctx.readMessages();
    const results = await Promise.allSettled(
      ["claude", "antigravity"].map((who) => {
        const cwd = join(b.paths[who], b.sub);
        return ask(who, partPrompt(room, who, messages, b.own, cwd, b.details), room, watch, { edit: true, cwd, onEvent: live(who) });
      }),
    );
    if (state.stop) return ctx.saveBuild({ ...b, stage: "stopped", stoppedAt: b.stage });
    const outside = {};
    for (const [i, who] of ["claude", "antigravity"].entries()) {
      const r = results[i];
      if (r.status === "rejected") {
        ctx.addMessage("system", r.reason.message);
        return ctx.saveBuild({ ...b, stage: "failed" });
      }
      ctx.addMessage(who, r.value, { model: AGENTS[who].model(room) });
      await guard(b, who, who);
      await commitAll(b.paths[who], AGENTS[who].name, `${AGENTS[who].name}: ${room.title} (my part)`);
      const d = await diffOf(b.paths[who], b.base);
      ctx.addMessage("system", d.diff || "(no changes)", { kind: "diff", who, stat: d.stat || "no changes" });
      outside[who] = outsideOwnership(d.files, b.own[who], b.sub);
    }
    const flagged = Object.entries(outside).filter(([, f]) => f.length);
    if (flagged.length) {
      ctx.addMessage("system", `Files edited outside what was agreed:\n${flagged.map(([w, f]) => `${AGENTS[w].name}: ${f.join(", ")}`).join("\n")}\nCheck them, then press Continue to merge both parts, or Discard.`);
      return ctx.saveBuild({ ...b, stage: "check" });
    }
    b.stage = "merge";
  }

  if (b.kind === "parallel" && b.stage === "check") b.stage = "merge"; // owner pressed Continue

  if (!b.paths.shared) {
    b.branches.shared = `consult/${id}/shared`;
    b.paths.shared = worktreeDir(id, "shared");
    await addWorktree(b.root, b.paths.shared, b.branches.shared, b.base);
    b.links = { ...b.links, shared: gitLink(b.paths.shared) };
    ctx.saveBuild(b);
  }

  if (b.kind === "parallel" && b.stage === "merge") {
    for (const who of ["claude", "antigravity"]) {
      try {
        await git(b.paths.shared, "-c", "user.name=Consult room", "-c", "user.email=consult-room@localhost", "merge", "--no-ff", "-q", "-m", `Merge ${AGENTS[who].name}'s part`, b.branches[who]);
      } catch {
        const clash = await git(b.paths.shared, "diff", "--name-only", "--diff-filter=U").catch(() => "");
        await git(b.paths.shared, "merge", "--abort").catch(() => {});
        ctx.addMessage("system", `The two parts clash in: ${clash || "(unknown files)"}. Discard, or start again with a cleaner file split.`);
        return ctx.saveBuild({ ...b, stage: "failed" });
      }
    }
    ctx.addMessage("system", "Both parts merged. Now they review the whole change in turns.");
    b.stage = "review";
    ctx.saveBuild(b);
  }

  const cwd = join(b.paths.shared, b.sub);
  for (let i = 0; i < rounds && !state.stop; i++) {
    const messages = ctx.readMessages();
    if (i > 0 && bothAgreed(messages)) break;
    const speaker = nextBuilder(messages, room.first);
    ctx.setStatus(speaker);
    await guard(b, "shared"); // a turn that was stopped half-way may have left edits behind
    const changes = await diffOf(b.paths.shared, b.base);
    const fresh = b.kind === "turns" && !changes.stat;
    let reply;
    try {
      reply = await ask(speaker, reviewPrompt(room, speaker, messages, changes, cwd, fresh, b.details), room, watch, { edit: true, cwd, onEvent: live(speaker) });
    } catch (e) {
      if (!state.stop) ctx.addMessage("system", e.message);
      return ctx.saveBuild(state.stop ? { ...b, stage: "stopped", stoppedAt: b.stage } : { ...b, stage: "failed" });
    }
    if (state.stop) break;
    ctx.addMessage(speaker, reply, { model: AGENTS[speaker].model(room) });
    await guard(b, "shared", speaker);
    const before = await git(b.paths.shared, "rev-parse", "HEAD");
    if (await commitAll(b.paths.shared, AGENTS[speaker].name, `${AGENTS[speaker].name}: ${room.title} (turn)`)) {
      const d = await diffOf(b.paths.shared, before);
      ctx.addMessage("system", d.diff, { kind: "diff", who: speaker, stat: d.stat });
    }
    if (bothAgreed(ctx.readMessages())) break;
  }
  if (state.stop) return ctx.saveBuild({ ...b, stage: "stopped", stoppedAt: b.stage });
  const total = await diffOf(b.paths.shared, b.base);
  const agreed = bothAgreed(ctx.readMessages());
  ctx.addMessage(
    "system",
    `${agreed ? "Both say it's done." : "Out of turns before both agreed."} ${total.files.length} file(s) changed on branch ${b.branches.shared}. Look it over, then Merge into your project or Discard.`,
  );
  return ctx.saveBuild({ ...b, stage: "ready" });
}

/** Ask Claude (read-only) to split the files between the two from the talk. Returns { claude:[], antigravity:[] }. */
export async function suggestSplit(room, messages, onChild) {
  const prompt = [
    "From this plan, split the files that need to change between Claude and Antigravity, so they can edit them at the same time.",
    "No file may be in both lists. Use paths or globs relative to the project folder. Put tightly linked files with the same agent.",
    `Project folder: ${room.folder}`,
    "Task:",
    room.task,
    "Conversation:",
    transcript(messages, TALK_LIMIT) || "(none)",
    'Reply with JSON only, exactly: {"claude": ["..."], "antigravity": ["..."]}',
  ].join("\n");
  const text = await ask("claude", prompt, room, onChild);
  let parsed;
  try {
    parsed = JSON.parse(text.match(/\{[\s\S]*\}/)?.[0] ?? "");
  } catch {
    throw new Error("Claude didn't return a split. Type the files in yourself.");
  }
  const clean = (l) => (Array.isArray(l) ? l.map(String).map((s) => s.trim()).filter(Boolean).slice(0, 50) : []);
  return { claude: clean(parsed.claude), antigravity: clean(parsed.antigravity) };
}
