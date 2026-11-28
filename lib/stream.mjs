// Reads the live output of the two command-line assistants (`--output-format stream-json`: one JSON object per line)
// and turns both dialects into the same small set of events:
//   { type: "delta", text }     more of the reply being written
//   { type: "reset" }           a new message started: what was shown so far was not the final reply
//   { type: "activity", text }  a tool is being used ("Read lib.mjs")
//   { type: "result", text }    the finished reply
//   { type: "error", text }     the turn failed
import { basename } from "node:path";

/** Splits text arriving in arbitrary chunks into whole lines. */
export function lineBuffer(onLine) {
  let rest = "";
  return {
    push(chunk) {
      rest += chunk;
      for (let i = rest.indexOf("\n"); i >= 0; i = rest.indexOf("\n")) {
        const line = rest.slice(0, i).replace(/\r$/, "");
        rest = rest.slice(i + 1);
        if (line.trim()) onLine(line);
      }
    },
    end() {
      if (rest.trim()) onLine(rest.trim());
      rest = "";
    },
  };
}

const TARGET_KEYS = ["file_path", "path", "Path", "AbsolutePath", "TargetFile", "pattern", "Pattern", "query", "Query", "url", "Url"];

/** "Read lib.mjs": the tool's name and the file or search it points at, kept short. */
export function describeTool(name, input = {}) {
  const key = TARGET_KEYS.find((k) => typeof input?.[k] === "string" && input[k]);
  const raw = key ? input[key] : "";
  const target = /[\\/]/.test(raw) && !/^https?:/i.test(raw) ? basename(raw) : raw;
  return `${String(name ?? "tool").replace(/_/g, " ")}${target ? ` ${target}` : ""}`.slice(0, 80);
}

function parseJson(line) {
  try {
    const o = JSON.parse(line);
    return o && typeof o === "object" ? o : null;
  } catch {
    return null;
  }
}

/** Claude Code. Returns a list of events, or null when the line isn't JSON (plain text, kept for error messages). */
function claudeEvents(o) {
  if (o.parent_tool_use_id) return []; // a sub-agent's chatter, not the reply
  if (o.type === "stream_event") {
    const e = o.event ?? {};
    if (e.type === "message_start") return [{ type: "reset" }];
    if (e.type === "content_block_delta" && e.delta?.type === "text_delta" && e.delta.text) return [{ type: "delta", text: e.delta.text }];
    return [];
  }
  if (o.type === "assistant") {
    const blocks = Array.isArray(o.message?.content) ? o.message.content : [];
    return blocks.filter((b) => b?.type === "tool_use").map((b) => ({ type: "activity", text: describeTool(b.name, b.input) }));
  }
  if (o.type === "result") {
    const text = typeof o.result === "string" ? o.result : "";
    return o.is_error || (o.subtype && o.subtype !== "success") ? [{ type: "error", text: text || String(o.subtype ?? "error") }] : [{ type: "result", text }];
  }
  return [];
}

/** Antigravity. Each reply is a numbered step; a new step number means a new message. */
function agyEvents(o, state) {
  if (o.event === "step_update") {
    const s = o.step_update ?? {};
    if (s.step_type === "tool") return s.state === "ACTIVE" ? [{ type: "activity", text: describeTool(s.tool_name, s.tool_info?.parameters) }] : [];
    if (s.step_type !== "agent_response") return [];
    const events = [];
    if (s.step_index !== state.step) {
      state.step = s.step_index;
      events.push({ type: "reset" });
    }
    if (s.text_delta) events.push({ type: "delta", text: s.text_delta });
    return events;
  }
  if (o.event === "result") {
    const r = o.result ?? {};
    const text = typeof r.response === "string" ? r.response : "";
    return r.status === "SUCCESS" ? [{ type: "result", text }] : [{ type: "error", text: String(r.error ?? r.message ?? (text || r.status || "error")) }];
  }
  return [];
}

/** A line reader for one run of one assistant: `parse(line)` gives events, or null for a line that isn't JSON. */
export function createParser(speaker) {
  const state = { step: null };
  return (line) => {
    const o = parseJson(line);
    if (!o) return null;
    return speaker === "claude" ? claudeEvents(o) : agyEvents(o, state);
  };
}
