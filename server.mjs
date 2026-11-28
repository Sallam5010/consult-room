// Consult Room: Claude and Antigravity talk through a task and build it together; the owner watches and joins in.
// Local only (127.0.0.1). Run: node server.mjs   then open http://127.0.0.1:4545
//
//   lib/store.mjs   rooms on disk            lib/agents.mjs  how each assistant is asked, conversation rules
//   lib/live.mjs    live status and events   lib/stream.mjs  reading their replies as they are written
//   lib/runner.mjs  talks, builds, recovery  lib/build.mjs   build mode (git worktrees)
//   lib/routes.mjs  the HTTP API             lib/http.mjs    replies, bodies, the page's files
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { listAgyModels, toolStatus } from "./lib/agents.mjs";
import { CONFIG_FILE, getConfig } from "./lib/config.mjs";
import { createLive } from "./lib/live.mjs";
import { ROOMS, ROOT } from "./lib/paths.mjs";
import { createRouter } from "./lib/routes.mjs";
import { createRunner } from "./lib/runner.mjs";
import { createStore } from "./lib/store.mjs";

const { version: VERSION } = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const PORT = Number(process.env.PORT) || 4545;
const log = (text) => process.stdout.write(`${text}\n`);

const store = createStore(ROOMS);
const live = createLive();
const runner = createRunner({ store, live });

let closing = false;
/** Stop the assistants, let the pages go, then exit. Used by Ctrl+C, the Stop shortcut and POST /api/shutdown. */
function shutdown() {
  if (closing) return;
  closing = true;
  runner.stopAll();
  live.closeAll();
  server.close(() => process.exit(0));
  server.closeAllConnections();
  setTimeout(() => process.exit(0), 2000).unref(); // taskkill needs a moment to end the assistants
}

const server = createServer(createRouter({ store, live, runner, port: PORT, version: VERSION, shutdown }));

server.on("error", (e) => {
  // Another copy already owns the port (the app is open): leave at once, without touching any room.
  log(e.code === "EADDRINUSE" ? `Consult Room is already running on port ${PORT}.` : `Consult Room could not start: ${e.message}`);
  process.exit(1);
});

server.listen(PORT, "127.0.0.1", () => {
  log(`consult room on http://127.0.0.1:${PORT}`);
  // Only now is this the one running copy, so it is safe to mark builds that an earlier run left half-done.
  const recovered = runner.recover();
  if (recovered) log(`marked ${recovered} interrupted build(s)`);
  for (const [speaker, tool] of Object.entries(toolStatus())) log(`${speaker}: ${tool.ok ? tool.path : tool.error}`);
  // Said every time, so a settings file that was misnamed (and so never read) shows up as "none".
  log(`settings: ${existsSync(CONFIG_FILE) ? CONFIG_FILE : "none (defaults)"}`);
  const settings = getConfig();
  log(`private: ${settings.blockedFolders.length} folder(s), ${settings.blockedNames.length} name(s); Claude locked down: ${settings.claudeRestricted ? "yes" : "no"}`);
  listAgyModels(); // warm the model list (agy takes a few seconds)
});

for (const signal of ["SIGINT", "SIGTERM", "SIGBREAK"]) process.on(signal, shutdown);
