// The HTTP API. Local only: the host and origin checks stop any other website from driving the assistants.
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { AGENTS, CLAUDE_MODELS, EFFORTS, checkFolder, cleanModels, listAgyModels, locateTool, toolStatus } from "./agents.mjs";
import { cleanUp, mergeIntoProject, repoOf, suggestSplit } from "./build.mjs";
import { CONFIG_FILE, getConfig, mergeSettings, saveConfig } from "./config.mjs";
import { HttpError, download, fail, json, readBody, staticFiles } from "./http.mjs";
import { PUBLIC } from "./paths.mjs";
import { toMarkdown } from "./store.mjs";

const MAX_ROUNDS = 12;
// Build stages that still hold worktrees and branches (anything but merged or discarded).
const OPEN_BUILD = ["starting", "details", "parallel", "check", "merge", "review", "turns", "stopped", "ready", "failed"];

const rounds = (value, fallback) => Math.min(Math.max(Number(value) || fallback, 1), MAX_ROUNDS);
/** A title is one line: line breaks and runs of spaces become single spaces. */
const cleanTitle = (value) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, 120);
const fileList = (v) => String(v ?? "").split(/[\n,]+/).map((s) => s.trim().replace(/\\/g, "/")).filter(Boolean).slice(0, 50);

export function createRouter({ store, live, runner, port, version, shutdown }) {
  const origins = new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`]);
  const serveStatic = staticFiles(PUBLIC);
  const started = Date.now();

  const hasOpenBuild = (room) => Boolean(room.build && OPEN_BUILD.includes(room.build.stage));
  const notBusy = (id) => live.room(id).running && fail(409, "They're busy. Stop them first.");
  const roomView = (room) => ({ ...room, ...live.status(room.id) });
  /** The settings in force, where they are stored, and where each program was found (or why it wasn't). */
  const settingsView = () => ({
    ...getConfig(),
    file: CONFIG_FILE,
    tools: toolStatus(),
    // Private folders that aren't on the PC right now. Still refused as written, but worth a second look: a
    // mistyped path protects nothing.
    missingFolders: getConfig().blockedFolders.filter((folder) => !existsSync(folder)),
  });
  /** Checked again before every talk and build, not only when the room was made: the blocked list, or the folder, may have changed since. */
  const folderStillAllowed = (id) => {
    const error = checkFolder(store.readMeta(id).folder);
    if (error) fail(400, error);
  };

  // ---- app-wide ----
  const app = {
    "GET /api/health": () => {
      // Which assistants can be run. The reasons are kept to the start-up log: they name folders on this PC.
      const tools = Object.fromEntries(Object.entries(toolStatus()).map(([speaker, tool]) => [speaker, tool.ok]));
      return [200, { ok: true, version, uptime: Math.round((Date.now() - started) / 1000), running: live.runningIds(), tools }];
    },

    "GET /api/rooms": ({ url }) => [
      200,
      { rooms: store.list(url.searchParams.get("q") ?? "").map(roomView), agents: Object.fromEntries(Object.entries(AGENTS).map(([k, a]) => [k, a.name])) },
    ],

    "GET /api/models": async () => [200, { claude: CLAUDE_MODELS, efforts: EFFORTS, antigravity: await listAgyModels() }],

    // ---- the Settings window ----
    "GET /api/settings": () => [200, settingsView()],

    // The most sensitive call here: it can empty the private list, turn Claude's lock-down off, and choose which
    // program is run. So it is taken only from this app's own page (a browser always sends Origin with a POST);
    // a command-line caller, which sends none, is refused.
    "POST /api/settings": async ({ req, body }) => {
      if (!origins.has(req.headers.origin)) fail(403, "Settings can only be changed in the Consult Room window.");
      const next = mergeSettings(await body());
      if (JSON.stringify(next) === JSON.stringify(getConfig())) return [200, settingsView()]; // nothing to store
      // A new program path is tried before it is stored (with no environment, so it is the typed path that is tried).
      // One that was already stored is left alone: if its program has since gone, that must not block other saves.
      for (const [speaker, { setting }] of Object.entries(AGENTS)) {
        if (next[setting] && next[setting] !== getConfig()[setting]) locateTool(speaker, {}, next);
      }
      saveConfig(next);
      return [200, settingsView()];
    },

    "POST /api/rooms": async ({ body }) => {
      const b = await body();
      const title = cleanTitle(b.title);
      const task = String(b.task ?? "").trim().slice(0, 8000);
      if (!title || !task) fail(400, "Give the room a title and a task.");
      const folderError = checkFolder(b.folder);
      if (folderError) fail(400, folderError);
      const first = b.first === "antigravity" ? "antigravity" : "claude";
      const room = store.create({ title, task, folder: resolve(String(b.folder).trim()), first, ...(await cleanModels(b)) });
      live.roomsChanged();
      return [201, room];
    },

    // One stream per page: app-wide events, plus the room named in ?room=.
    "GET /api/events": ({ req, res, url }) => {
      const id = url.searchParams.get("room");
      live.connect(req, res, id && store.has(id) ? id : null);
    },

    "POST /api/shutdown": () => {
      setImmediate(shutdown);
      return [200, { stopping: true }];
    },
  };

  // ---- one room: "<METHOD> <action>" ----
  const room = {
    "GET ": ({ id }) => [200, { room: store.readMeta(id), messages: store.readMessages(id), ...live.status(id) }],

    "GET /events": ({ req, res, id }) => live.connect(req, res, id),

    "GET /export": ({ res, id }) => download(res, `${id}.md`, "text/markdown; charset=utf-8", toMarkdown(store.readMeta(id), store.readMessages(id))),

    "POST /messages": async ({ id, body }) => {
      const b = await body();
      const from = ["owner", "claude", "antigravity"].includes(b.from) ? b.from : "owner";
      const text = String(b.text ?? "").trim().slice(0, 8000);
      if (!text) fail(400, "Empty message.");
      return [201, runner.addMessage(id, from, text)];
    },

    "POST /run": async ({ id, body }) => {
      const n = rounds((await body()).rounds, 4);
      folderStillAllowed(id);
      if (live.room(id).running) fail(409, "Already talking.");
      runner.talk(id, n);
      return [202, { started: true, rounds: n }];
    },

    "POST /stop": ({ id }) => [200, { stopping: runner.stop(id) }],

    "POST /settings": async ({ id, body }) => {
      const meta = store.updateMeta(id, await cleanModels(await body()));
      runner.announce(id);
      return [200, meta];
    },

    "POST /rename": async ({ id, body }) => {
      const title = cleanTitle((await body()).title);
      if (!title) fail(400, "A room needs a title.");
      const meta = store.updateMeta(id, { title });
      runner.announce(id);
      return [200, meta];
    },

    "POST /archive": async ({ id, body }) => {
      const meta = store.updateMeta(id, { archived: (await body()).archived !== false });
      runner.announce(id);
      return [200, meta];
    },

    "POST /delete": ({ id }) => {
      notBusy(id);
      if (hasOpenBuild(store.readMeta(id))) fail(409, "This room has an open build. Merge or discard it first.");
      store.remove(id);
      live.toRoom(id, "gone", {});
      live.roomsChanged();
      return [200, { deleted: true }];
    },

    // ---- build mode ----
    // In each handler below, the checks and the step that marks the room busy run together, after anything that
    // waits (reading the request, asking git). Two quick presses can then never both get through.
    "POST /build/split": ({ id }) => {
      folderStillAllowed(id);
      notBusy(id);
      return runner.hold(id, async (watch) => [200, await suggestSplit(store.readMeta(id), store.readMessages(id), watch)]);
    },

    "POST /build/start": async ({ id, body }) => {
      const b = await body();
      const kind = b.kind === "turns" ? "turns" : "parallel";
      const own = { claude: fileList(b.claude), antigravity: fileList(b.antigravity) };
      if (kind === "parallel" && (!own.claude.length || !own.antigravity.length)) fail(400, "Working in parallel needs each of them to own some files.");
      if (own.claude.some((g) => own.antigravity.includes(g))) fail(400, "A file can't be owned by both.");
      folderStillAllowed(id);
      const repo = await repoOf(store.readMeta(id).folder);
      notBusy(id);
      if (hasOpenBuild(store.readMeta(id))) fail(409, "A build is already open in this room: merge or discard it first.");
      store.updateMeta(id, { build: { kind, own, ...repo, stage: "starting", started: new Date().toISOString() } });
      runner.build(id, { rounds: rounds(b.rounds, 6) });
      return [202, { started: true }];
    },

    "POST /build/continue": async ({ id, body }) => {
      const n = rounds((await body()).rounds, 4);
      folderStillAllowed(id);
      notBusy(id);
      const { build } = store.readMeta(id);
      if (!["check", "stopped", "ready"].includes(build?.stage) || build.stoppedAt === "parallel") {
        fail(409, "This build can't go on from here. Discard it and start again.");
      }
      runner.build(id, { resume: true, rounds: n });
      return [202, { started: true }];
    },

    "POST /build/merge": ({ id }) => {
      notBusy(id);
      const meta = store.readMeta(id);
      if (meta.build?.stage !== "ready") fail(409, "Nothing finished to merge yet.");
      return runner.hold(id, async () => {
        await mergeIntoProject(meta.build, meta.title);
        await cleanUp(meta.build);
        const next = store.updateMeta(id, { build: { ...meta.build, stage: "merged", paths: {}, branches: {} } });
        runner.addMessage(id, "system", `Merged into your project (${meta.build.branch}).`);
        runner.announce(id);
        return [200, next];
      });
    },

    "POST /build/discard": ({ id }) => {
      notBusy(id);
      const meta = store.readMeta(id);
      if (!hasOpenBuild(meta)) fail(409, "No open build.");
      return runner.hold(id, async () => {
        await cleanUp(meta.build);
        const next = store.updateMeta(id, { build: { ...meta.build, stage: "discarded", paths: {}, branches: {} } });
        runner.addMessage(id, "system", "Build discarded. Your project was not changed.");
        runner.announce(id);
        return [200, next];
      });
    },
  };

  return async function handle(req, res) {
    // Only this machine, only this page: blocks other websites from driving the agents.
    const host = req.headers.host ?? "";
    if (!origins.has(`http://${host}`)) return json(res, 403, { error: "wrong host" });
    if (req.method !== "GET" && req.headers.origin && !origins.has(req.headers.origin)) return json(res, 403, { error: "wrong origin" });

    const url = new URL(req.url, `http://${host}`);
    const path = url.pathname;
    const ctx = { req, res, url, body: () => readBody(req) };
    try {
      if (req.method === "GET" && serveStatic(path, res)) return;
      let handler = app[`${req.method} ${path}`];
      const m = !handler && path.match(/^\/api\/rooms\/([a-z0-9-]+)(\/[a-z]+(?:\/[a-z]+)?)?$/);
      if (m) {
        if (!store.has(m[1])) return json(res, 404, { error: "No such room." });
        ctx.id = m[1];
        handler = room[`${req.method} ${m[2] ?? ""}`];
      }
      if (!handler) return json(res, 404, { error: "Not found." });
      const reply = await handler(ctx);
      if (reply) json(res, reply[0], reply[1]);
    } catch (e) {
      if (res.headersSent) return void res.end();
      json(res, e instanceof HttpError ? e.code : 400, { error: e.message });
    }
  };
}
