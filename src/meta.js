// What a note says about itself, beyond its text: front matter at the very
// top (only `tags` is read), a plain-text snippet and a word count for lists.
//
//   ---
//   tags: [kql, incident]
//   ---
//   # Title
//
// The front matter is part of the Markdown, so it is versioned with the note
// and set by whoever publishes it. It is never shown or copied: rendering
// blanks its lines (keeping line numbers, which comments, query results and
// the changed-block marks all count by), and the copied source drops it.

const FM = /^---[ \t]*\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/;
const KEY = /^[A-Za-z_][\w-]*[ \t]*:/;
export const TAG_RE = /^[a-z0-9][a-z0-9_./-]{0,39}$/;

// The front matter block, or null. Every line in it must look like YAML (a
// key, an indented continuation, a list item or a comment), so a note that
// merely opens with a horizontal rule is left alone.
export function frontMatter(markdown) {
  const m = FM.exec(markdown);
  if (!m) return null;
  const lines = m[1].split(/\r?\n/);
  if (!KEY.test(lines[0] ?? "")) return null;
  if (!lines.every((l) => !l.trim() || KEY.test(l) || /^[ \t]/.test(l) || /^-[ \t]/.test(l) || /^#/.test(l))) return null;
  return { raw: m[0], lines };
}

export function normTag(t) {
  const s = String(t).trim().replace(/^["']|["']$/g, "").replace(/^#/, "").trim().toLowerCase().replace(/\s+/g, "-");
  return TAG_RE.test(s) ? s : null;
}

// `tags: [a, b]`, `tags: a, b`, or a list of `- a` lines under `tags:`.
export function tagsOf(markdown) {
  const fm = frontMatter(markdown);
  if (!fm) return [];
  const out = [];
  for (let i = 0; i < fm.lines.length; i++) {
    const m = /^tags[ \t]*:(.*)$/i.exec(fm.lines[i]);
    if (!m) continue;
    let v = m[1].trim();
    if (v) {
      v = v.replace(/^\[|\]$/g, "");
      out.push(...v.split(","));
    } else {
      for (let j = i + 1; j < fm.lines.length; j++) {
        const item = /^[ \t]*-[ \t]+(.*)$/.exec(fm.lines[j]);
        if (item) out.push(item[1]);
        else if (fm.lines[j].trim() && !/^[ \t]/.test(fm.lines[j])) break;
      }
    }
  }
  return [...new Set(out.map(normTag).filter(Boolean))].slice(0, 20);
}

// The same Markdown with the front matter's lines emptied, so nothing renders
// from them and every later line keeps its number.
export function blankFrontMatter(markdown) {
  const fm = frontMatter(markdown);
  return fm ? fm.raw.replace(/[^\n]/g, "") + markdown.slice(fm.raw.length) : markdown;
}

// The Markdown as it should travel elsewhere: no front matter.
export function stripFrontMatter(markdown) {
  const fm = frontMatter(markdown);
  return fm ? markdown.slice(fm.raw.length).replace(/^\s*\n/, "") : markdown;
}

// Inline Markdown to plain words: enough for a list snippet, not a renderer.
const plain = (s) => s
  .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
  .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
  .replace(/<[^>]+>/g, "")
  .replace(/[*_`~]+/g, "")
  .replace(/\s+/g, " ")
  .trim();

// The first paragraph of prose, skipping the title, headings, tables, code,
// lists' markers and panels' labels.
export function snippetOf(markdown, max = 180) {
  const body = stripFrontMatter(markdown);
  let fenced = false;
  const para = [];
  for (const line of body.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) { fenced = !fenced; if (para.length) break; continue; }
    if (fenced) continue;
    const t = line.trim();
    if (!t) { if (para.length) break; continue; }
    if (/^#{1,6}\s/.test(t) || /^\|/.test(t) || /^(-{3,}|\*{3,})$/.test(t) || /^>\s*\[!/.test(t) || /^<\/?\w/.test(t)) { if (para.length) break; continue; }
    para.push(t.replace(/^>\s?/, "").replace(/^([-*+]|\d+[.)])\s+(\[[ xX]\]\s+)?/, ""));
  }
  const text = plain(para.join(" "));
  return text.length > max ? `${text.slice(0, max).replace(/\s+\S*$/, "")}…` : text;
}

export function wordsOf(markdown) {
  return (stripFrontMatter(markdown).match(/[\p{L}\p{N}][\p{L}\p{N}'’_-]*/gu) || []).length;
}

// A stable colour slot for a tag, so it looks the same everywhere.
export function tagColour(tag, slots = 8) {
  let h = 0;
  for (const ch of tag) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return h % slots;
}
