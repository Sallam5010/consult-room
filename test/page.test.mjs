// Checks for the page's text handling: Markdown and diffs are parsed to plain data before anything is drawn.
// Run: node --test "test/*.test.mjs"
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { diffTotals, pairRows, parseDiff } from "../public/diff.js";
import { parse, parseInline } from "../public/markdown.js";

const PUBLIC = join(dirname(fileURLToPath(import.meta.url)), "..", "public");
const types = (blocks) => blocks.map((b) => b.type);

test("Markdown blocks: headings, paragraphs, lists, code, quotes, rules, tables", () => {
  const blocks = parse(["# Plan", "", "First **point**.", "Same paragraph.", "", "- one", "  - nested", "- two", "", "1. first", "2. second", "", "```js", "const a = `x`;", "```", "", "> quoted", "> more", "", "---", "", "| File | Lines |", "|---|---|", "| a.js | 12 |"].join("\n"));
  assert.deepEqual(types(blocks), ["heading", "para", "list", "list", "code", "quote", "rule", "table"]);
  assert.equal(blocks[0].level, 1);
  assert.deepEqual(blocks[2].items.map((i) => [i.depth, i.ordered]), [[0, false], [1, false], [0, false]]);
  assert.equal(blocks[3].items[0].ordered, true);
  assert.deepEqual([blocks[4].lang, blocks[4].text], ["js", "const a = `x`;"]);
  assert.equal(blocks[5].blocks[0].type, "para");
  assert.equal(blocks[7].rows[0][0][0].v, "a.js");
});

test("Markdown stays sane on awkward input", () => {
  assert.deepEqual(parse(""), []);
  assert.deepEqual(parse(null), []);
  assert.deepEqual(types(parse("```\nnever closed")), ["code"]);
  assert.deepEqual(types(parse("text\n- item right after")), ["para", "list"]);
  assert.equal(parse("a\r\nb")[0].inline[0].v, "a\nb");
  assert.deepEqual(types(parse("AGREED")), ["para"]);
});

test("inline: code, bold, italics, and names_with_underscores left alone", () => {
  const kinds = (s) => parseInline(s).map((t) => t.t);
  assert.deepEqual(kinds("use `name.trim()` in **greet** now"), ["text", "code", "text", "strong", "text"]);
  assert.deepEqual(kinds("this is *really* fine"), ["text", "em", "text"]);
  assert.deepEqual(kinds("read_file and some_var_name"), ["text"]);
  assert.deepEqual(kinds("2 * 3 * 4"), ["text"]);
  assert.equal(parseInline("`` `Hello, ${name}` ``")[0].v, "`Hello, ${name}`");
});

test("only web links become links: script, file and data links never get an href", () => {
  const first = (s) => parseInline(s)[0];
  assert.deepEqual([first("[docs](https://example.com/a)").t, first("[docs](https://example.com/a)").href], ["link", "https://example.com/a"]);
  assert.equal(first("see https://example.com/x.").href, undefined);
  assert.equal(parseInline("see https://example.com/x.")[1].href, "https://example.com/x");
  for (const bad of ["javascript:alert(1)", "JaVaScRiPt:alert(1)", "data:text/html,<script>1</script>", "file:///C:/Users/x/lib.mjs#L1", "vbscript:x", "//evil.example"]) {
    const tok = first(`[click](${bad})`);
    assert.equal(tok.t, "ref", bad);
    assert.equal(tok.href, undefined, bad);
  }
});

test("the page never builds HTML from text, and loads nothing from another site", () => {
  for (const name of readdirSync(PUBLIC).filter((f) => /\.(js|html)$/.test(f))) {
    const source = readFileSync(join(PUBLIC, name), "utf8");
    assert.doesNotMatch(source, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/, name);
    assert.doesNotMatch(source, /(?:src|href)="https?:/, name);
    if (name.endsWith(".html")) assert.doesNotMatch(source, /\sstyle="|\son[a-z]+="|<script(?![^>]*\ssrc=)/, name); // the content policy forbids inline code
  }
});

const DIFF = [
  "diff --git a/lib.mjs b/lib.mjs",
  "index 1111111..2222222 100644",
  "--- a/lib.mjs",
  "+++ b/lib.mjs",
  "@@ -1,3 +1,6 @@",
  " export function greet(name) {",
  "-  return `Hello, ${name}`;",
  "+  return `Hello, ${name.trim()}`;",
  " }",
  "+",
  "+export function shout(name) {",
  "+}",
  "diff --git a/new.txt b/new.txt",
  "new file mode 100644",
  "--- /dev/null",
  "+++ b/new.txt",
  "@@ -0,0 +1 @@",
  "+hello",
  "\\ No newline at end of file",
  "… (diff cut short; read the files for the rest)",
].join("\n");

test("a diff is split into files, with line numbers and counts", () => {
  const files = parseDiff(DIFF);
  assert.deepEqual(files.map((f) => [f.path, f.added, f.removed, f.note]), [["lib.mjs", 4, 1, ""], ["new.txt", 1, 0, "new file"]]);
  const lines = files[0].hunks[0].lines;
  assert.deepEqual(lines.slice(0, 3).map((l) => [l.type, l.old, l.new]), [["ctx", 1, 1], ["del", 2, undefined], ["add", undefined, 2]]);
  assert.equal(lines.at(-1).new, 6);
  assert.deepEqual(files[1].hunks[0].lines.at(-1), { type: "note", text: "… (diff cut short; read the files for the rest)" });
  assert.deepEqual(diffTotals(DIFF), { files: 2, added: 5, removed: 1 });
});

test("a diff that isn't one still shows as a note instead of vanishing, and counts as no files", () => {
  assert.deepEqual(parseDiff(""), []);
  assert.deepEqual(parseDiff("(no changes)")[0].hunks[0].lines, [{ type: "note", text: "(no changes)" }]);
  assert.deepEqual(diffTotals("(no changes)"), { files: 0, added: 0, removed: 0 });
});

test("file names git puts in quotes (spaces, non-English letters) are still separate files", () => {
  const quoted = ['diff --git "a/my notes.txt" "b/my notes.txt"', "index 1..2 100644", '--- "a/my notes.txt"', '+++ "b/my notes.txt"', "@@ -1 +1 @@", "-old", "+new", DIFF].join("\n");
  const files = parseDiff(quoted);
  assert.deepEqual(files.map((f) => [f.path, f.added, f.removed]), [["my notes.txt", 1, 1], ["lib.mjs", 4, 1], ["new.txt", 1, 0]]);
  // Even a header written some unknown way starts a new file, so its --- and +++ lines are never counted as changes.
  const odd = parseDiff(["diff --git something unusual", "--- x", "+++ y", "@@ -1 +1 @@", "+a"].join("\n"));
  assert.deepEqual([odd.length, odd[0].added, odd[0].removed], [1, 1, 0]);
});

test("a numbered list keeps the number it starts at", () => {
  const blocks = parse("1. first\n\n```\ncode\n```\n\n2. second\n3. third\n\n- plain");
  assert.deepEqual(blocks.filter((b) => b.type === "list").map((b) => b.start), [1, 2, null]);
});

test("hostile text can't freeze the page: pathological input parses in well under a second", () => {
  const started = Date.now();
  parse(`${"`".repeat(6000)} text`);
  parse(`# ${" ".repeat(6000)}x`);
  parse(`${"*".repeat(6000)}a`);
  parse(`${"[".repeat(6000)}x](y)`);
  parse(`${"_a".repeat(3000)}`);
  const deep = parse(">".repeat(20_000) + " deep"); // nesting is capped instead of recursing until it breaks
  assert.equal(deep[0].type, "quote");
  assert.ok(Date.now() - started < 1000, `took ${Date.now() - started} ms`);
});

test("side by side: a removed line sits beside the line that replaced it", () => {
  const rows = pairRows(parseDiff(DIFF)[0].hunks[0].lines);
  assert.deepEqual(rows.map((r) => [r.left?.type ?? null, r.right?.type ?? null]), [["ctx", "ctx"], ["del", "add"], ["ctx", "ctx"], [null, "add"], [null, "add"], [null, "add"]]);
});
