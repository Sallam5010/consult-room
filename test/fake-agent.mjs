// A stand-in for both assistants, used only by the checks (see CONSULT_AGENT_SCRIPT in lib/agents.mjs).
// Called as: node fake-agent.mjs <claude|antigravity> …the arguments the real program would get.
// It speaks each program's own stream format, and does what the room's task tells it through small markers:
//   FAKE:agree                    end with AGREED once there is nothing left to change
//   FAKE:<speaker>:write=<path>   in build mode, create that file (once)
//   FAKE:<speaker>:slow           take 30 seconds (to test Stop)
//   FAKE:nodetails                never settle the details before a build
//   FAKE:flags                    say whether it was started locked down (--restricted) or open
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const [speaker, ...args] = process.argv.slice(2);
if (args[0] === "models") {
  process.stdout.write("fake-fast\tFake Fast\nfake-big\tFake Big\n");
  process.exit(0);
}

const editing = args.includes("acceptEdits") || args.includes("accept-edits");
const prompt = speaker === "claude" ? readFileSync(0, "utf8") : args[args.indexOf("-p") + 1];
const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);

if (prompt.includes(`FAKE:${speaker}:slow`)) await new Promise((r) => setTimeout(r, 30_000));

const wrote = [];
if (editing) {
  for (const [, path] of prompt.matchAll(new RegExp(`FAKE:${speaker}:write=(\\S+)`, "g"))) {
    if (existsSync(path)) continue;
    if (dirname(path) !== ".") mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `// written by ${speaker}\n`);
    wrote.push(path);
  }
}

const part = prompt.includes("Build your part now");
const done = prompt.includes("FAKE:agree") && !wrote.length && !part;
const hasList = prompt.includes("- fake-list"); // a details list has been posted
const handedOver = hasList && prompt.includes("The details you and"); // and it came with the build instructions
let reply = `${speaker} ${editing ? (wrote.length ? `wrote ${wrote.join(", ")}` : "changed nothing") : "has a view"}${editing && handedOver ? " (details seen)" : ""}.${done ? "\nAGREED" : ""}`;
// The step before a build: post one list, then accept it. FAKE:nodetails never settles.
if (prompt.includes("must settle the details")) {
  if (prompt.includes("FAKE:nodetails")) reply = `${speaker} is still unsure about the names.`;
  else if (hasList) reply = "That list stands.\nAGREED";
  else reply = `Agreed details\n- fake-list from ${speaker}: files a.txt and b.txt, function makeThing`;
}
if (prompt.includes("FAKE:flags")) reply = `${speaker} ran ${args.includes("--restricted") ? "locked down" : "open"}.`;
const [first, rest] = [reply.slice(0, 6), reply.slice(6)];

if (speaker === "claude") {
  out({ type: "system", subtype: "init" });
  out({ type: "stream_event", event: { type: "message_start" } });
  if (wrote.length) out({ type: "assistant", message: { content: [{ type: "tool_use", name: "Write", input: { file_path: wrote[0] } }] } });
  for (const text of [first, rest]) out({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text } } });
  out({ type: "result", subtype: "success", is_error: false, result: reply });
} else {
  out({ event: "init", init: { model: "fake" } });
  if (wrote.length) out({ event: "step_update", step_update: { step_index: 1, state: "ACTIVE", step_type: "tool", tool_name: "write_to_file", tool_info: { parameters: { TargetFile: wrote[0] } } } });
  for (const text_delta of [first, rest]) out({ event: "step_update", step_update: { step_index: 2, state: "ACTIVE", step_type: "agent_response", text_delta } });
  out({ event: "result", result: { status: "SUCCESS", response: `${reply}\n` } });
}
