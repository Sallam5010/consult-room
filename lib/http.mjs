// Small HTTP helpers: JSON replies, request bodies, and the page's files.
import { readFileSync, readdirSync } from "node:fs";
import { extname, join } from "node:path";

const MAX_BODY = 100_000;

const HEADERS = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-resource-policy": "same-origin",
};
// Everything the page loads comes from this server: no inline script or style, no other site.
const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".png": "image/png",
  ".webmanifest": "application/manifest+json; charset=utf-8",
};

/** An error that carries its HTTP status ("409: they're busy"). */
export class HttpError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}
export const fail = (code, message) => {
  throw new HttpError(code, message);
};

export function json(res, code, body) {
  res.writeHead(code, { ...HEADERS, "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

export function download(res, name, type, text) {
  res.writeHead(200, { ...HEADERS, "content-type": type, "content-disposition": `attachment; filename="${name}"` });
  res.end(text);
}

export function readBody(req) {
  return new Promise((ok, reject) => {
    let size = 0;
    const parts = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new HttpError(413, "That's too long to send."));
        req.destroy();
      } else parts.push(c);
    });
    req.on("error", reject);
    req.on("end", () => {
      try {
        const body = parts.length ? JSON.parse(Buffer.concat(parts).toString("utf8")) : {};
        ok(body && typeof body === "object" && !Array.isArray(body) ? body : {});
      } catch {
        reject(new HttpError(400, "That request wasn't valid JSON."));
      }
    });
  });
}

/**
 * The page's files. Only files that were in the folder at start-up, with a known type, can ever be sent:
 * a request path is looked up in that list, never joined onto a folder.
 */
export function staticFiles(dir) {
  const known = new Map();
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    const type = TYPES[extname(entry.name).toLowerCase()];
    if (!entry.isFile() || !type) continue;
    const full = join(entry.parentPath, entry.name);
    known.set(`/${full.slice(dir.length + 1).replace(/\\/g, "/")}`, { full, type });
  }
  known.set("/", known.get("/index.html"));
  if (known.has("/icon.ico")) known.set("/favicon.ico", known.get("/icon.ico"));
  return (path, res) => {
    const file = known.get(path);
    if (!file) return false;
    res.writeHead(200, { ...HEADERS, "content-type": file.type, "content-security-policy": CSP });
    res.end(readFileSync(file.full));
    return true;
  };
}
