// Markdown for messages. `parse` is pure (text in, plain data out) and `render` builds elements with textContent only,
// so nothing an assistant writes can ever run as HTML or script.

// Every part is bounded (one line, a few hundred characters), so no text an assistant writes can make this slow.
const INLINE = /(?<!`)(`{1,3})(?!`)([^\n]{0,400}?[^`\n])\1(?!`)|\[([^\]\n]{1,300})\]\(([^)\s]{1,2000})\)|\*\*([^\n]{1,600}?)\*\*|(?<![\w*])\*(?!\s)([^*\n]{1,600}?)(?<!\s)\*(?![\w*])|(?<![\w_])_(?!\s)([^_\n]{1,600}?)(?<!\s)_(?![\w_])|(https?:\/\/[^\s<>()]{1,2000}[^\s<>().,;:!?'"])/g;
const MAX_TEXT = 60_000; // longer than this is shown as plain text
const MAX_QUOTE_DEPTH = 6;
const safeLink = (href) => (/^https?:\/\//i.test(href) ? href : null);

/** One line of text as tokens: text, code, strong, em, link, ref. */
export function parseInline(text) {
  const out = [];
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index > last) out.push({ t: "text", v: text.slice(last, m.index) });
    const [whole, , code, linkText, href, strong, em1, em2, url] = m;
    if (code !== undefined) out.push({ t: "code", v: code.trim() });
    // Only web links become links. A file:// or other link keeps its words but goes nowhere.
    else if (linkText !== undefined) out.push(safeLink(href) ? { t: "link", href, c: parseInline(linkText) } : { t: "ref", c: parseInline(linkText) });
    else if (strong !== undefined) out.push({ t: "strong", c: parseInline(strong) });
    else if (em1 !== undefined || em2 !== undefined) out.push({ t: "em", c: parseInline(em1 ?? em2) });
    else out.push({ t: "link", href: url, c: [{ t: "text", v: url }] });
    last = m.index + whole.length;
  }
  if (last < text.length) out.push({ t: "text", v: text.slice(last) });
  return out;
}

const FENCE = /^\s{0,3}(`{3,}|~{3,})\s*([\w+#.-]*)\s*$/;
const HEADING = /^ {0,3}(#{1,6})[ \t]+(\S.*)$/;
const ITEM = /^(\s*)([-*+]|\d{1,3}[.)])\s+(.*)$/;
const RULE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;
const TABLE_ROW = /^\s*\|.*\|\s*$/;
const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const cells = (line) => line.trim().replace(/^\||\|$/g, "").split("|").map((c) => parseInline(c.trim()));

/** Text as blocks: heading, para, code, list, quote, rule, table. */
export function parse(text, depth = 0) {
  const lines = String(text ?? "").replace(/\r\n?/g, "\n").split("\n");
  const blocks = [];
  let i = 0;
  const startsBlock = (l) => FENCE.test(l) || HEADING.test(l) || ITEM.test(l) || RULE.test(l) || QUOTE.test(l);
  while (i < lines.length) {
    const line = lines[i];
    let m;
    if (!line.trim()) i++;
    else if ((m = line.match(FENCE))) {
      const body = [];
      for (i++; i < lines.length && !(lines[i].trim().startsWith(m[1]) && /^\s*[`~]+\s*$/.test(lines[i])); i++) body.push(lines[i]);
      i++; // the closing fence (or the end, if it was never closed)
      blocks.push({ type: "code", lang: m[2], text: body.join("\n") });
    } else if (RULE.test(line)) {
      blocks.push({ type: "rule" });
      i++;
    } else if ((m = line.match(HEADING))) {
      blocks.push({ type: "heading", level: m[1].length, inline: parseInline(m[2].trimEnd().replace(/ #+$/, "")) });
      i++;
    } else if (QUOTE.test(line) && depth < MAX_QUOTE_DEPTH) {
      const body = [];
      for (; i < lines.length && QUOTE.test(lines[i]); i++) body.push(lines[i].match(QUOTE)[1]);
      blocks.push({ type: "quote", blocks: parse(body.join("\n"), depth + 1) });
    } else if (TABLE_ROW.test(line) && TABLE_SEP.test(lines[i + 1] ?? "")) {
      const head = cells(line);
      const rows = [];
      for (i += 2; i < lines.length && TABLE_ROW.test(lines[i]); i++) rows.push(cells(lines[i]));
      blocks.push({ type: "table", head, rows });
    } else if (ITEM.test(line)) {
      const items = [];
      const base = line.match(ITEM)[1].length;
      for (; i < lines.length; i++) {
        const it = lines[i].match(ITEM);
        if (it) items.push({ depth: Math.min(3, Math.max(0, Math.round((it[1].length - base) / 2))), ordered: /\d/.test(it[2]), text: it[3] });
        else if (lines[i].trim() && /^\s+/.test(lines[i]) && items.length) items.at(-1).text += ` ${lines[i].trim()}`; // a wrapped item
        else break;
      }
      // A numbered list keeps the number it starts at, so steps split by a code block or a blank line still read 1, 2, 3.
      const start = /^\d/.test(line.match(ITEM)[2]) ? parseInt(line.match(ITEM)[2], 10) : null;
      blocks.push({ type: "list", start, items: items.map((it) => ({ depth: it.depth, ordered: it.ordered, inline: parseInline(it.text) })) });
    } else {
      const body = [];
      // A line that looks like a quote past the nesting limit lands here and is shown as ordinary text.
      for (; i < lines.length && lines[i].trim() && !(body.length && startsBlock(lines[i])); i++) body.push(lines[i].trim());
      blocks.push({ type: "para", inline: parseInline(body.join("\n")) });
    }
  }
  return blocks;
}

// ---- rendering (browser only) ----
function inlineNodes(tokens) {
  return tokens.map((tok) => {
    if (tok.t === "text") return document.createTextNode(tok.v);
    const el = document.createElement({ code: "code", strong: "strong", em: "em", link: "a", ref: "span" }[tok.t]);
    if (tok.t === "ref") el.className = "ref";
    if (tok.t === "code") el.textContent = tok.v;
    else el.append(...inlineNodes(tok.c));
    if (tok.t === "link") {
      el.href = tok.href;
      el.title = tok.href; // the words of a link can claim to go anywhere; hovering shows where it really goes
      el.target = "_blank";
      el.rel = "noopener noreferrer";
    }
    return el;
  });
}

function blockNode(b) {
  const make = (tag, ...children) => {
    const el = document.createElement(tag);
    el.append(...children);
    return el;
  };
  if (b.type === "heading") return make(`h${Math.min(6, b.level + 2)}`, ...inlineNodes(b.inline)); // message headings sit under the page's h1/h2
  if (b.type === "para") return make("p", ...inlineNodes(b.inline));
  if (b.type === "rule") return make("hr");
  if (b.type === "quote") return make("blockquote", ...b.blocks.map(blockNode));
  if (b.type === "code") {
    const pre = make("pre", make("code", b.text));
    if (b.lang) pre.dataset.lang = b.lang;
    return pre;
  }
  if (b.type === "list") {
    const list = make(b.items[0]?.ordered ? "ol" : "ul");
    if (b.start > 1) list.start = b.start;
    for (const it of b.items) {
      const li = make("li", ...inlineNodes(it.inline));
      if (it.depth) li.className = `d${it.depth}`;
      list.append(li);
    }
    return list;
  }
  if (b.type === "table") {
    const row = (tag, line) => make("tr", ...line.map((c) => make(tag, ...inlineNodes(c))));
    const wrap = make("div", make("table", make("thead", row("th", b.head)), make("tbody", ...b.rows.map((r) => row("td", r)))));
    wrap.className = "table-wrap";
    return wrap;
  }
  return document.createTextNode("");
}

/** A message body as elements. */
export function render(text) {
  const body = document.createElement("div");
  body.className = "prose";
  try {
    if (String(text).length > MAX_TEXT) throw new Error("too long to format");
    body.append(...parse(text).map(blockNode));
  } catch {
    // Whatever went wrong, the words themselves are still shown, so a room can always be opened.
    const plain = document.createElement("p");
    plain.textContent = String(text);
    body.replaceChildren(plain);
  }
  return body;
}
