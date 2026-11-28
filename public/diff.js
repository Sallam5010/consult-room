// A git diff as files and lines. `parseDiff` and `pairRows` are pure; `renderDiff` builds the viewer with textContent only.

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/;

/** Unified diff text -> [{ path, added, removed, note, hunks: [{ header, lines: [{ type, text, old, new }] }] }]. */
export function parseDiff(text) {
  const files = [];
  let file = null;
  let hunk = null;
  let oldNo = 0;
  let newNo = 0;
  // `loose` marks a block that isn't a real file: text that came without a diff header, such as "(no changes)".
  const open = (path, loose = false) => {
    file = { path, added: 0, removed: 0, note: "", loose, hunks: [] };
    hunk = null;
    files.push(file);
  };
  for (const line of String(text ?? "").replace(/\r\n?/g, "\n").split("\n")) {
    let m;
    if (line.startsWith("diff --git ")) {
      // Every such line starts a new file, even when the path is written in a way this doesn't recognise
      // (git puts quotes round names with spaces or non-English letters).
      m = line.match(/^diff --git "?a\/(.+?)"? "?b\/(.+?)"?$/);
      open(m ? m[2] : line.slice(11));
    } else if (!hunk && /^(index |similarity |rename |old mode|new mode)/.test(line)) continue;
    else if (!hunk && /^(new file|deleted file)/.test(line)) file && (file.note = line.startsWith("new") ? "new file" : "deleted");
    else if (!hunk && line.startsWith("Binary files")) file && (file.note = "binary file");
    else if (!hunk && (m = line.match(/^(?:---|\+\+\+) "?(?:[ab]\/)?(.+?)"?$/))) {
      if (!file) open(m[1]);
      else if (m[1] !== "/dev/null" && line.startsWith("+++")) file.path = m[1];
    } else if ((m = line.match(HUNK))) {
      if (!file) open("changes", true);
      oldNo = Number(m[1]);
      newNo = Number(m[2]);
      hunk = { header: line, lines: [] };
      file.hunks.push(hunk);
    } else if (hunk && line.startsWith("+")) {
      hunk.lines.push({ type: "add", text: line.slice(1), new: newNo++ });
      file.added++;
    } else if (hunk && line.startsWith("-")) {
      hunk.lines.push({ type: "del", text: line.slice(1), old: oldNo++ });
      file.removed++;
    } else if (hunk && line.startsWith(" ")) hunk.lines.push({ type: "ctx", text: line.slice(1), old: oldNo++, new: newNo++ });
    else if (hunk && line === "") continue; // the blank line git prints between files, or the end of the text
    else if (line.trim() && !line.startsWith("\\")) {
      // anything else is a note, like the room's "(diff cut short…)" line
      if (!file) open("note", true);
      if (!hunk) file.hunks.push((hunk = { header: "", lines: [] }));
      hunk.lines.push({ type: "note", text: line });
    }
  }
  return files;
}

/** A hunk's lines as left/right rows for the side-by-side view: removed lines sit beside the lines that replaced them. */
export function pairRows(lines) {
  const rows = [];
  for (let i = 0; i < lines.length; ) {
    const l = lines[i];
    if (l.type === "ctx") rows.push({ left: l, right: l }), i++;
    else if (l.type === "note") rows.push({ note: l.text }), i++;
    else {
      const dels = [];
      const adds = [];
      for (; lines[i]?.type === "del"; i++) dels.push(lines[i]);
      for (; lines[i]?.type === "add"; i++) adds.push(lines[i]);
      for (let k = 0; k < Math.max(dels.length, adds.length); k++) rows.push({ left: dels[k] ?? null, right: adds[k] ?? null });
    }
  }
  return rows;
}

// ---- rendering (browser only) ----
const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};
const cell = (line, side) => {
  const type = !line ? "none" : line.type === "ctx" ? "ctx" : line.type;
  return [el("td", `no ${type}`, line ? String(line[side] ?? "") : ""), el("td", `code ${type}`, line ? line.text : "")];
};

function hunkRows(hunk, split) {
  const rows = [];
  if (hunk.header) {
    const tr = el("tr", "hunk");
    const td = el("td", "", hunk.header);
    td.colSpan = split ? 4 : 3;
    tr.append(td);
    rows.push(tr);
  }
  const note = (text) => {
    const tr = el("tr", "note");
    const td = el("td", "", text);
    td.colSpan = split ? 4 : 3;
    tr.append(td);
    return tr;
  };
  if (split) {
    for (const row of pairRows(hunk.lines)) {
      if (row.note) rows.push(note(row.note));
      else {
        const tr = el("tr");
        tr.append(...cell(row.left?.type === "add" ? null : row.left, "old"), ...cell(row.right?.type === "del" ? null : row.right, "new"));
        rows.push(tr);
      }
    }
  } else {
    for (const l of hunk.lines) {
      if (l.type === "note") rows.push(note(l.text));
      else {
        const tr = el("tr");
        tr.append(el("td", `no ${l.type}`, String(l.old ?? "")), el("td", `no ${l.type}`, String(l.new ?? "")), el("td", `code ${l.type}`, l.text));
        rows.push(tr);
      }
    }
  }
  return rows;
}

/** The viewer for one diff message: a block per file, each foldable; `split` picks side-by-side. */
export function renderDiff(text, split) {
  const wrap = el("div", "diff-files");
  const files = parseDiff(text);
  if (!files.length) wrap.append(el("p", "diff-empty", text.trim() || "No changes."));
  for (const file of files) {
    if (file.loose && !file.added && !file.removed) {
      // Not a file at all, just words ("(no changes)"): show them as they are.
      wrap.append(el("p", "diff-empty", file.hunks.flatMap((hk) => hk.lines.map((l) => l.text)).join("\n")));
      continue;
    }
    const box = el("details", "diff-file");
    box.open = files.length <= 4;
    const sum = el("summary");
    sum.append(el("span", "path", file.path));
    if (file.note) sum.append(el("span", "tag", file.note));
    sum.append(el("span", "plus", `+${file.added}`), el("span", "minus", `−${file.removed}`));
    const table = el("table", split ? "split" : "unified");
    const body = el("tbody");
    for (const hunk of file.hunks) body.append(...hunkRows(hunk, split));
    table.append(body);
    const scroll = el("div", "diff-scroll");
    scroll.append(table);
    box.append(sum, scroll);
    wrap.append(box);
  }
  return wrap;
}

/** "3 files, +41 −7" for a diff's heading. */
export function diffTotals(text) {
  const files = parseDiff(text);
  const sum = (key) => files.reduce((n, f) => n + f[key], 0);
  return { files: files.filter((f) => !f.loose).length, added: sum("added"), removed: sum("removed") };
}
