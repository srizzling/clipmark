// Page templates. Plain template strings: there are three pages and they
// share one header.

import { escapeHtml as h } from "./render.js";
import { tagColour, stripFrontMatter } from "./meta.js";
import { createRequire } from "node:module";

// Asset URLs carry the release, so a page from a new release never runs a
// script or stylesheet the browser cached from the old one.
const V = encodeURIComponent(createRequire(import.meta.url)("../package.json").version);

export function layout({ title, siteTitle, body, head = "", bodyClass = "", q = "", header = true }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${h(title)} · ${h(siteTitle)}</title>
<link rel="stylesheet" href="/assets/style.css?v=${V}">
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Crect width='16' height='16' rx='3' fill='%23345'/%3E%3Ctext x='8' y='12' font-size='10' text-anchor='middle' fill='white' font-family='sans-serif'%3EM%3C/text%3E%3C/svg%3E">
${head}
</head>
<body class="${h(bodyClass)}">
${header ? `<header class="site">
  <a class="brand" href="/">${h(siteTitle)}</a>
  <form class="search" action="/search" method="get" role="search">
    <input type="search" name="q" value="${h(q)}" placeholder="Search notes" aria-label="Search notes" autocomplete="off">
  </form>
  <nav>
    <a href="/">Review</a>
    <a href="/all">All notes</a>
    <a href="/new">New</a>
    <a href="/api/notes">API</a>
  </nav>
</header>` : ""}
${body}
<div id="toast" role="status" aria-live="polite"></div>
</body>
</html>`;
}

// A link to where the note is published elsewhere, and whether that copy is
// behind. `from` on the diff is the version that was published.
function linkPills(n, link) {
  if (!link) return "";
  return `<a class="pill link" href="${h(link.url)}" target="_blank" rel="noopener" title="${h(link.url)}">↗ ${h(link.label)}</a>` +
    (link.stale ? `<a class="pill changed" href="/diff/${encodeURI(n.path)}${link.publishedVersion ? `?from=${encodeURIComponent(link.publishedVersion)}` : ""}" title="The note has changed since you recorded this link. See what to update.">${h(link.label)} out of date</a>` : "");
}

// The toolbar control on a note page: open the published copy, and change or
// remove the link. The form is plain HTML; app.js sends it.
// Inline SVG: no icon font or extra download, and they follow the text colour.
const svg = (d, w = 16) => `<svg width="${w}" height="${w}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICON = {
  comment: svg('<path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z"/>'),
  caret: svg('<path d="M4.5 6.5l3.5 3.5 3.5-3.5"/>', 12),
  more: svg('<circle cx="3.5" cy="8" r=".6" fill="currentColor"/><circle cx="8" cy="8" r=".6" fill="currentColor"/><circle cx="12.5" cy="8" r=".6" fill="currentColor"/>'),
};

const DIAGRAM_CHOICES = `<p class="menu-label">Diagrams in the copy</p>
        <label><input type="radio" name="diagram-mode" value="image" checked> As images</label>
        <label><input type="radio" name="diagram-mode" value="code"> As Mermaid code</label>
        <label><input type="radio" name="diagram-mode" value="both"> Both</label>`;

function linkControl(note, link) {
  const enc = encodeURI(note.path);
  const open = link
    ? `<a class="btn" href="${h(link.url)}" target="_blank" rel="noopener" title="${h(link.url)}">Open in ${h(link.label)}</a>` +
      (link.stale ? `<a class="pill changed" href="/diff/${enc}${link.publishedVersion ? `?from=${encodeURIComponent(link.publishedVersion)}` : ""}" title="The note has changed since this link was recorded. See what to update.">out of date</a>` : "")
    : "";
  return `${open}<details class="linkbox" data-path="${h(note.path)}">
      <summary title="${link ? "Change or remove the link to the published copy" : "Record where this note is published, such as a Confluence page"}">${link ? "Link" : "Add link"}</summary>
      <div class="pop">
        <form class="linkform">
          <input type="url" name="url" placeholder="Paste the page link, e.g. a Confluence URL" value="${h(link?.url ?? "")}" required>
          <button type="submit" class="primary">Save</button>
        </form>
        ${link?.stale ? `<p class="muted">The note changed after this link was recorded. Update the published copy, then <button type="button" data-link="refresh">Mark up to date</button></p>` : ""}
        ${link ? `<button type="button" data-link="clear">Remove link</button>` : `<p class="muted">Saving says the published copy matches the note as it is now.</p>`}
      </div>
    </details>`;
}

function when(iso) {
  return `<time datetime="${h(iso)}" title="${h(iso)}">${h(iso.replace("T", " ").slice(0, 16))}Z</time>`;
}

export function indexPage({ siteTitle, notes, publicUrl, hasToken }) {
  const rows = notes.length
    ? notes.map((n) => `
      <tr>
        <td class="pick"><input type="checkbox" name="path" value="${h(n.path)}" aria-label="Select ${h(n.title)}"></td>
        <td><a href="/${h(n.slug)}">${h(n.title)}</a> ${linkPills(n, n.link)}<div class="muted mono">${h(n.path)}</div></td>
        <td><a class="mono slug" href="/${h(n.slug)}">/${h(n.slug)}</a></td>
        <td>${when(n.mtime)}</td>
        <td class="num">${n.versions}</td>
        <td class="actions">
          <a href="/n/${encodeURI(n.path)}">open</a>
          <a href="/edit/${encodeURI(n.path)}">edit</a>
          <a href="/raw/${encodeURI(n.path)}">raw</a>
        </td>
      </tr>`).join("")
    : `<tr><td colspan="6" class="muted">No notes yet. Publish one with the API below, or <a href="/new">write one here</a>.</td></tr>`;

  // The table is a GET form: ticked boxes become ?path=... on /export, which
  // answers with a zip of the Markdown. Works without JS; app.js only adds
  // select-all and the count.
  const body = `
<main class="index">
  <h1>All notes</h1>
  <form id="export-form" method="get" action="/export">
  <table class="notes">
    <thead><tr>
      <th class="pick"><input type="checkbox" id="select-all" aria-label="Select all notes" title="Select all"></th>
      <th>Title</th><th>Link</th><th>Updated</th><th class="num">Versions</th><th></th>
    </tr></thead>
    <tbody>${rows}</tbody>
  </table>
  ${notes.length ? `
  <div class="bulk">
    <button type="submit" id="export-selected" class="primary" title="Download the selected notes' Markdown as a .zip (Mermaid blocks included)">Download selected as .zip</button>
    <span id="export-count" class="muted"></span>
    <a class="btn" href="/export" title="Every note's Markdown as a .zip">Download all</a>
  </div>` : ""}
  </form>

  <details class="api">
    <summary>Publishing from the command line</summary>
    <pre><code>curl -X PUT ${hasToken ? '-H "Authorization: Bearer $TOKEN" ' : ""}\\
     -H "Content-Type: text/markdown" \\
     --data-binary @doc.md \\
     ${h(publicUrl)}/api/notes/doc.md</code></pre>
    <p>Each note gets a short link like <code>/sleepy-wombat-hums</code> on first publish and keeps it.
    Choose your own with <code>?slug=my-name</code> on the <code>PUT</code>.</p>
    <p>Every change is kept: <code>GET /api/notes/doc.md/versions</code> lists them and
    <code>/n/doc.md?v=&lt;id&gt;</code> shows one. <code>DELETE /api/notes/doc.md</code> removes the
    current copy and keeps the history. <code>GET /healthz</code> for monitoring.
    The whole API in one page for tools and agents: <a href="/llms.txt">/llms.txt</a>.</p>
    <p>Tick notes and <em>Download selected</em> for a <code>.zip</code> of their Markdown, or
    <code>GET /export?path=a.md&amp;path=b.md</code>; <code>/export</code> alone is every note.</p>
  </details>
</main>
<script src="/assets/app.js?v=${V}"></script>`;
  return layout({ title: "All notes", siteTitle, body, bodyClass: "index" });
}

const STATE_LABEL = { review: "To review", refining: "Refining", settled: "Settled" };

// Wrap the matched ranges of a snippet in <mark>, escaping everything else.
function marked(text, ranges) {
  let out = "", at = 0;
  for (const [a, b] of ranges) { out += h(text.slice(at, a)) + `<mark>${h(text.slice(a, b))}</mark>`; at = b; }
  return out + h(text.slice(at));
}

export function searchPage({ siteTitle, q, total, results }) {
  const row = (n) => `
      <li>
        <div class="main">
          <a class="title" href="/${h(n.slug)}?q=${encodeURIComponent(q)}">${h(n.title)}</a>
          <span class="pill state-${h(n.state)}">${STATE_LABEL[n.state]}</span>
          ${n.openComments ? `<span class="pill open" title="Open comments and flags">${n.openComments} open comment${n.openComments === 1 ? "" : "s"}</span>` : ""}
          ${n.newResults ? `<span class="pill open" title="Query results attached since the last publish">${n.newResults} new result${n.newResults === 1 ? "" : "s"}</span>` : ""}
          <div class="muted mono">${h(n.path)} · /${h(n.slug)}</div>
          <p class="snippet">${marked(n.snippet, n.highlights)}</p>
        </div>
        <div class="meta muted">updated ${when(n.mtime)}</div>
      </li>`;
  const summary = !q.trim() ? "" : total
    ? `<p class="muted">${total} note${total === 1 ? "" : "s"} match${total === 1 ? "es" : ""}${total > results.length ? `, showing the best ${results.length}` : ""}.</p>`
    : `<p class="muted">No note matches every word of <strong>${h(q)}</strong>. Spelling is forgiven for longer words; use fewer words or check for a typo.</p>`;
  const body = `
<main class="dash searchresults">
  <h1>Search</h1>
  <form class="bigsearch" action="/search" method="get" role="search">
    <input type="search" name="q" value="${h(q)}" placeholder="Search titles, text, paths and links" aria-label="Search notes" autocomplete="off"${q ? "" : " autofocus"}>
    <button type="submit" class="primary">Search</button>
  </form>
  ${summary}
  ${results.length ? `<ul class="queue results">${results.map(row).join("")}</ul>` : ""}
  ${q.trim() ? "" : `<p class="muted">Every word has to appear somewhere in the note, in any order. Put <code>"quotes"</code> around a phrase. Small typos are forgiven.</p>`}
</main>`;
  return layout({ title: q ? `Search: ${q}` : "Search", siteTitle, body, bodyClass: "search", q });
}

// The review queue. Three groups, derived from the notes' review state: what
// still needs the reviewer, what they have read and sent back for more work,
// and what is done. `q` narrows it to the notes a search matched; those rows
// carry a snippet. Open notes have a checkbox so several can be settled at once.
// ------------------------------------------------------------------ shell
// Three panes on a wide screen: views, folders and tags; the notes in the
// chosen view as cards; and the note being read. Narrower screens drop the
// sidebar, then the list, from a note page (see style.css).

export const VIEW_LABEL = { review: "To review", refining: "Refining", settled: "Settled", all: "All notes" };

// "Just now", "3h ago", "Yesterday", "Mon", "21 Oct": how long ago, briefly.
export function ago(iso, now = Date.now()) {
  const t = Date.parse(iso);
  if (!t) return "";
  const mins = Math.round((now - t) / 60000);
  const label = mins < 2 ? "Just now" : mins < 60 ? `${mins}m ago` : mins < 24 * 60 ? `${Math.round(mins / 60)}h ago`
    : mins < 48 * 60 ? "Yesterday" : mins < 7 * 24 * 60 ? new Date(t).toLocaleDateString("en-AU", { weekday: "short" })
    : new Date(t).toLocaleDateString("en-AU", { day: "numeric", month: "short", ...(now - t > 300 * 86400000 ? { year: "numeric" } : {}) });
  return `<time datetime="${h(iso)}" title="${h(iso.replace("T", " ").slice(0, 16))}Z">${h(label)}</time>`;
}

const words = (n) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1).replace(/\.0$/, "")}k words` : `${n} word${n === 1 ? "" : "s"}`);

export function tagChip(tag, href = `/?in=${encodeURIComponent(`tag:${tag}`)}`) {
  return `<a class="tag t${tagColour(tag)}" href="${h(href)}">#${h(tag)}</a>`;
}

// The ?in= value for a view, and back.
export const viewKey = (v) => (v.kind === "state" || v.kind === "all" ? v.value : `${v.kind}:${v.value}`);

export function sidebar({ siteTitle, counts, total, folders, tags, view, q = "" }) {
  const key = q ? "" : viewKey(view);
  const item = (k, label, n, extra = "", depth = 0) =>
    `<li><a href="/?in=${h(encodeURIComponent(k))}"${k === key ? ' class="on" aria-current="page"' : ""}${depth ? ` style="--depth:${depth}"` : ""}>${extra}<span class="label">${h(label)}</span><span class="n">${n}</span></a></li>`;
  // Nested folders sit under their parent, named by their last segment.
  const folderItem = (f) => {
    const segs = f.folder.split("/");
    return item(`folder:${f.folder}`, segs[segs.length - 1], f.count, "", segs.length - 1);
  };
  return `<nav class="sidebar" aria-label="Notes" data-nocopy>
  <a class="brand" href="/">${h(siteTitle)}</a>
  <form class="find" action="/" method="get" role="search">
    <input type="search" name="q" value="${h(q)}" placeholder="Search notes" aria-label="Search notes" autocomplete="off">
  </form>
  <ul class="views">
    ${item("review", VIEW_LABEL.review, counts.review, `<span class="dot state-review"></span>`)}
    ${item("refining", VIEW_LABEL.refining, counts.refining, `<span class="dot state-refining"></span>`)}
    ${item("settled", VIEW_LABEL.settled, counts.settled, `<span class="dot state-settled"></span>`)}
    ${item("all", VIEW_LABEL.all, total)}
  </ul>
  ${folders.length ? `<p class="group">Folders</p><ul class="folders">${folders.map(folderItem).join("")}</ul>` : ""}
  ${tags.length ? `<p class="group">Tags</p><ul class="tags">${tags.map((t) => item(`tag:${t.tag}`, `#${t.tag}`, t.count, `<span class="dot t${tagColour(t.tag)}"></span>`)).join("")}</ul>` : ""}
  <p class="foot"><a href="/all">Archive and export</a> · <a href="/api/notes">API</a></p>
</nav>`;
}

// The cards for one view (or a search), with the selected note marked.
export function noteList({ view, q = "", notes, current = null }) {
  const key = viewKey(view);
  const title = q ? "Search" : view.kind === "tag" ? `#${view.value}` : view.kind === "folder" ? view.value : VIEW_LABEL[view.value];
  const pick = !q && view.kind === "state" && view.value !== "settled";
  const linkFor = (n) => `/${n.slug}${q ? `?q=${encodeURIComponent(q)}` : `?in=${encodeURIComponent(key)}`}`;
  const card = (n) => `
    <li class="card${n.path === current ? " current" : ""}${n.changed ? " changed" : ""}">
      ${pick ? `<input type="checkbox" class="pick" name="path" value="${h(n.path)}" data-open="${n.openComments}" aria-label="Select ${h(n.title)}">` : ""}
      <a class="body" href="${h(linkFor(n))}"${n.path === current ? ' aria-current="page"' : ""}>
        <span class="title">${h(n.title)}</span>
        ${n.snippet ? `<span class="summary">${marked(n.snippet, n.highlights || [])}</span>` : n.summary ? `<span class="summary">${h(n.summary)}</span>` : ""}
        <span class="meta">
          ${view.kind !== "state" || q ? `<span class="dot state-${h(n.state)}" title="${h(VIEW_LABEL[n.state])}"></span>` : ""}
          ${ago(n.mtime)}${n.words ? `<span class="sep">·</span>${words(n.words)}` : ""}
          ${n.changed ? `<span class="flag changed" title="Published again since you reviewed it">changed since you read it</span>` : ""}
          ${n.openComments ? `<span class="flag" title="Open comments and flags">${n.openComments} comment${n.openComments === 1 ? "" : "s"}</span>` : ""}
          ${n.newResults ? `<span class="flag" title="Query results attached since the last publish">${n.newResults} result${n.newResults === 1 ? "" : "s"}</span>` : ""}
          ${n.link?.stale ? `<span class="flag changed" title="The published copy is out of date">${h(n.link.label)} out of date</span>` : ""}
        </span>
        ${(n.tags || []).length ? `<span class="tags">${n.tags.slice(0, 3).map((t) => `<span class="tag t${tagColour(t)}">#${h(t)}</span>`).join("")}</span>` : ""}
      </a>
    </li>`;
  const empty = q ? `Nothing in the queue matches <strong>${h(q)}</strong>.`
    : { review: "Nothing waiting on you.", refining: "Nothing sent back for more work.", settled: "Nothing settled yet." }[view.value] || "No notes here.";
  return `<section class="list" aria-label="${h(title)}" data-in="${h(q ? "" : key)}" data-nocopy>
  <header class="listhead">
    ${pick && notes.length ? `<input type="checkbox" class="pick-all" aria-label="Select every note here" title="Select all">` : ""}
    <h1>${h(title)}</h1>
    <span class="count">${notes.length}</span>
  </header>
  ${q ? `<p class="muted note-count" id="filter-summary">${notes.length ? `${notes.length} note${notes.length === 1 ? "" : "s"} in the queue match${notes.length === 1 ? "es" : ""} <strong>${h(q)}</strong>.` : ""}</p>` : ""}
  ${notes.length ? `<ul class="cards">${notes.map(card).join("")}</ul>` : `<p class="muted empty">${empty}</p>`}
  ${!q && view.kind === "state" && view.value === "review" && notes.length ? `<div class="catchup">
    <button id="settle-old" type="button" class="link" title="Settle every note that has never been reviewed and was last changed before today. Notes changed today stay in the queue.">Settle everything older than today</button>
  </div>` : ""}
  <div class="bulkbar" id="bulkbar" hidden>
    <span id="bulk-count"></span>
    <button type="button" class="primary" data-bulk="settle" title="I have read these and they are done.">Settle</button>
    <button type="button" data-bulk="clear">Clear</button>
  </div>
</section>`;
}

function shellBody({ sidebar: side, list, reader }) {
  return `<div class="shell">
${side}
${list}
<div class="reader">
${reader}
</div>
</div>`;
}

export function dashboardPage({ siteTitle, shell }) {
  const reader = `<div class="pick-one muted" data-nocopy><p>Choose a note to read.</p></div>`;
  const body = `${shellBody({ ...shell, reader })}
<script src="/assets/app.js?v=${V}"></script>`;
  return layout({ title: shell.title, siteTitle, body, bodyClass: "dash", header: false });
}

// The bar at the top of a note: where it stands, and the choices from there.
function reviewBar(note, review, changes = null, foot = false) {
  if (!review) return "";
  const enc = encodeURI(note.path);
  const btn = (action, label, title, cls = "") => `<button type="button" data-action="${action}"${cls ? ` class="${cls}"` : ""} title="${h(title)}">${label}</button>`;
  const choices = {
    review: btn("reviewed", "Keep refining", "I have read it and it needs more work. It leaves the queue until it is published again.", "primary") +
            btn("settle", "Settle", "I have read it and it is done."),
    refining: btn("settle", "Settle", "It is done.", "primary") + btn("reset", "Back to review", "Put it back in the To review queue."),
    settled: btn("reset", "Reopen", "Put it back in the To review queue."),
  }[review.state];
  const at = review.reviewedAt ? when(review.reviewedAt) : "";
  const note_ = {
    review: review.changed ? `Published again since you reviewed it. <a href="/diff/${enc}">See what changed</a>.` : "You have not reviewed this yet.",
    refining: `Reviewed ${at}. Waiting on edits. <a href="/diff/${enc}">Diff</a>.`,
    settled: `Settled ${at}. A new publish puts it back in the queue.`,
  }[review.state];
  // The copy at the end of a note is where you decide once you have read it.
  if (foot) {
    return `<div class="reviewbar reviewfoot state-${review.state}" data-path="${h(note.path)}" data-nocopy>
  <span class="badge">${STATE_LABEL[review.state]}</span>
  <span class="muted">${review.state === "review" ? "Finished reading?" : note_}</span>
  <span class="spacer"></span>
  ${choices}
</div>`;
  }
  // The copy at the top folds into the reading bar as a chip: the state at a
  // glance, the choices one click away.
  return `<details class="reviewbar menu chip state-${review.state}" id="reviewbar" data-path="${h(note.path)}" data-nocopy>
  <summary title="Where this note is in your review"><span class="dot"></span>${STATE_LABEL[review.state]}${changes ? `<span class="changed-mark" title="Changed since you reviewed it"></span>` : ""}</summary>
  <div class="pop">
    <p class="muted">${note_}</p>
    ${changes ? `<label class="muted" title="Shade the parts of this page that are new or rewritten since you last reviewed it. Text that was removed is only in the diff."><input type="checkbox" id="show-changes" checked> Highlight what changed${changes.blocks.length ? ` (${changes.blocks.length})` : ""}${changes.removed ? `, ${changes.removed} removed` : ""}</label>` : ""}
    <div class="choices">${choices}</div>
  </div>
</details>`;
}

export function diffPage({ siteTitle, note, rows, stats, versions, from, to, review }) {
  const enc = encodeURI(note.path);
  const opt = (v, selected) => `<option value="${h(v.id)}"${selected ? " selected" : ""}>v${v.n} · ${h(v.id.replace("T", " ").slice(0, 16).replace(/-(\d\d)$/, ":$1"))}</option>`;
  const toId = to.id;
  const summary = [
    stats.changed && `${stats.changed} changed`, stats.added && `${stats.added} added`, stats.removed && `${stats.removed} removed`,
  ].filter(Boolean).join(", ") || "no differences";
  const cells = rows.map((r) => `
    <div class="drow ${r.kind}">
      <div class="old" data-nocopy>${r.old ?? ""}</div>
      <div class="new">${r.new ?? ""}</div>
    </div>`).join("");
  const body = `
<div class="stickyhead">
<div class="toolbar" data-nocopy>
  <div class="left">
    <a class="back" href="/${h(note.slug)}" title="Back to the note">←</a>
    <span class="title">${h(note.title)}</span>
    <span class="muted">${h(summary)}</span>
  </div>
  <div class="right">
    <a class="btn" href="/${h(note.slug)}${to.current ? "" : `?v=${encodeURIComponent(toId)}`}" title="Leave the diff and read the note as a normal page">View page</a>
    <form class="compare" method="get" action="/diff/${enc}">
      <label>From <select name="from">${versions.map((v) => opt(v, v.id === from?.id)).join("")}</select></label>
      <label>To <select name="to">${versions.map((v) => opt(v, v.id === toId)).join("")}</select></label>
      <button type="submit">Compare</button>
    </form>
    <span class="seg" role="group" aria-label="Layout">
      <button type="button" data-layout="unified" title="Old above new">Unified</button>
      <button type="button" data-layout="split" title="Old on the left, new on the right">Side by side</button>
    </span>
    <label class="muted"><input type="checkbox" id="changes-only"> Changes only</label>
    <button id="toggle-comments" title="Review comments. Select text on the new side to add one.">Comments <span id="comment-count" class="pill" hidden></span></button>
  </div>
</div>
${reviewBar(note, review)}
</div>
<main class="diffmain">
  ${from ? "" : `<p class="muted">There is no earlier version to compare with, so everything shows as added.</p>`}
  <div class="legend muted" data-nocopy>Comments attach to the new side. Removed text is on the left (or struck through in unified).</div>
  <article id="note" class="markdown-body diff" data-path="${h(note.path)}" data-version="${h(to.current ? "" : toId)}">${cells}
  </article>
  ${reviewBar(note, review, null, true)}
</main>
<script src="/vendor/mermaid.min.js" async></script>
<script src="/assets/app.js?v=${V}"></script>`;
  return layout({ title: `Diff: ${note.title}`, siteTitle, body, bodyClass: "note diffpage" });
}

// Previous, next and the contents note, on a page that is one part of a
// split document; on the contents note, a way to see every part at once.
// Outside the article, so none of it is copied.
function partsNav(note, series) {
  if (!series) return "";
  if (series.at < 0) {
    return `<nav class="parts" data-nocopy><span>This document is in ${series.total} parts.</span> <a href="/${h(note.slug)}?all=1">Read or copy all ${series.total} parts on one page</a></nav>`;
  }
  const go = (p, label) => (p ? `<a href="/n/${h(encodeURI(p))}">${label}</a>` : `<span class="muted">${label}</span>`);
  return `<nav class="parts" data-nocopy>${go(series.prev, "← Previous")}
    <span>Part ${series.at + 1} of ${series.total} of <a href="/n/${h(encodeURI(series.index.path))}">${h(series.index.title)}</a></span>
    ${go(series.next, "Next →")}</nav>`;
}

export function notePage({ siteTitle, note, html, versions, viewing, publicUrl, shortUrl, review, changes = null, link = null, hits = [], series = null, tags = [], shell = null, back = "/" }) {
  const path = note.path;
  const enc = encodeURI(path);
  const current = !viewing;
  const history = versions.length
    ? `<details class="history">
        <summary>History <span class="muted">${versions.length} version${versions.length === 1 ? "" : "s"}</span></summary>
        <ol reversed>
          ${versions.map((v) => `<li${viewing === v.id ? ' class="current"' : ""}>
            <a href="/${h(note.slug)}?v=${encodeURIComponent(v.id)}">v${v.n}</a>
            <span class="muted mono">${h(v.id.replace("T", " ").slice(0, 19).replace(/-(\d\d)-(\d\d)$/, ":$1:$2"))}Z · ${v.size} B</span>
          </li>`).join("")}
        </ol>
      </details>`
    : "";

  const banner = viewing
    ? `<div class="banner">Viewing version <code>${h(viewing)}</code>. <a href="/${h(note.slug)}">Back to current</a>.</div>`
    : "";

  const folder = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
  const item = (inner) => `<li>${inner}</li>`;
  const body = `
<div class="stickyhead">
<header class="readbar" data-nocopy>
  <a class="back" href="${h(back)}" title="Back to the list" aria-label="Back to the list">←</a>
  <span class="crumbs" title="${h(path)}">${folder ? `<span class="folder">${h(folder)}</span><span class="sep">/</span>` : ""}<span class="title">${h(note.title)}</span></span>
  <span class="spacer"></span>
  ${current ? reviewBar(note, review, changes) : ""}
  <button id="toggle-comments" class="icon" type="button" title="Review comments. Select text in the note to add one." aria-label="Comments">${ICON.comment}<span id="comment-count" class="pill" hidden></span></button>
  <span class="split">
    <button id="copy-rich" class="primary" type="button" title="Copy the rendered note as rich text, ready to paste into an editor">Copy</button><details class="menu copy-menu">
      <summary class="primary" title="Copy options" aria-label="Copy options">${ICON.caret}</summary>
      <div class="pop">
        ${DIAGRAM_CHOICES}
        <hr>
        <ul>
          ${item(`<button id="copy-md" type="button">Copy Markdown</button>`)}
          ${item(`<button id="copy-link" type="button" data-url="${h(shortUrl)}" title="${h(shortUrl)}">Copy link <span class="muted mono">/${h(note.slug)}</span></button>`)}
        </ul>
      </div>
    </details>
  </span>
  <details class="menu more">
    <summary title="More" aria-label="More">${ICON.more}</summary>
    <div class="pop">
      <ul>
        ${item(`<button id="open-search" type="button">Search notes <kbd>/</kbd></button>`)}
        ${item(`<button id="export-pdf" onclick="print()" type="button" title="Opens the print dialog with a preview; choose Save as PDF">Export PDF</button>`)}
        ${current && versions.length > 1 ? item(`<a href="/diff/${enc}">Compare versions</a>`) : ""}
        ${item(`<a href="/raw/${enc}${viewing ? `?v=${encodeURIComponent(viewing)}` : ""}" title="${h(path)}">Markdown source</a>`)}
      </ul>
      ${current ? `<hr><p class="menu-label">Published copy</p>${linkControl(note, link)}` : ""}
      ${history ? `<hr>${history}` : ""}
    </div>
  </details>
</header>
${partsNav(note, series)}
</div>
${banner}
<main>
  ${tags.length ? `<p class="note-tags" data-nocopy>${tags.map((t) => tagChip(t)).join("")}</p>` : ""}
  <article id="note" class="markdown-body" data-path="${h(path)}" data-version="${h(viewing || "")}"${current ? ` data-latest="${h(versions[0]?.id || "")}"` : ""}${hits.length ? ` data-hits="${h(JSON.stringify(hits))}"` : ""}${changes?.blocks.length ? ` data-changes="${h(JSON.stringify({ total: changes.total, blocks: changes.blocks }))}"` : ""}>
${html}
  </article>
  ${current ? reviewBar(note, review, null, true) : ""}
</main>
<script id="note-source" type="application/json">${JSON.stringify(stripFrontMatter(note.markdown)).replace(/</g, "\\u003c")}</script>
<script src="/vendor/mermaid.min.js" async></script>
<script src="/assets/app.js?v=${V}"></script>`;
  return layout({ title: note.title, siteTitle, body: shell ? shellBody({ ...shell, reader: body }) : body, bodyClass: "note", header: false });
}

// Every part of a split document on one page, for reading straight through
// and for one "Copy for pasting". The browser fetches the parts one by one;
// see loadWhole in app.js.
export function wholePage({ siteTitle, note, heading, parts }) {
  const body = `
<div class="stickyhead">
<header class="readbar" data-nocopy>
  <a class="back" href="/${h(note.slug)}" title="Back to the contents" aria-label="Back to the contents">←</a>
  <span class="crumbs"><span class="title">${h(note.title)}</span><span class="sep"></span><span class="folder">all ${parts.length} parts</span></span>
  <span class="spacer"></span>
  <span class="split">
    <button id="copy-rich" class="primary" type="button" disabled title="Copy every part as rich text, ready to paste into an editor">Copy</button><details class="menu copy-menu">
      <summary class="primary" title="Copy options" aria-label="Copy options">${ICON.caret}</summary>
      <div class="pop">${DIAGRAM_CHOICES}</div>
    </details>
  </span>
  <details class="menu more">
    <summary title="More" aria-label="More">${ICON.more}</summary>
    <div class="pop"><ul><li><button id="export-pdf" type="button" disabled title="Opens the print dialog with a preview; choose Save as PDF">Export PDF</button></li></ul></div>
  </details>
</header>
<nav class="parts" data-nocopy><span id="whole-status">Loading ${parts.length} parts…</span></nav>
</div>
<main>
  <article id="note" class="markdown-body" data-parts="${h(JSON.stringify(parts))}">
${heading}
  </article>
</main>
<script src="/vendor/mermaid.min.js" async></script>
<script src="/assets/app.js?v=${V}"></script>`;
  return layout({ title: `${note.title} (all parts)`, siteTitle, body, bodyClass: "note whole", header: false });
}

export function editorPage({ siteTitle, path, markdown, hasToken }) {
  const body = `
<div class="toolbar editor-bar" data-nocopy>
  <div class="left">
    <a class="back" href="${path ? `/n/${encodeURI(path)}` : "/"}" title="Back">←</a>
    <input id="edit-path" class="mono" placeholder="folder/name.md" value="${h(path)}" ${path ? "readonly" : ""} spellcheck="false">
  </div>
  <div class="right">
    ${hasToken ? `<input id="edit-token" type="password" placeholder="publish token" autocomplete="off">` : ""}
    <button id="save" class="primary">Publish</button>
    <span id="save-status" class="muted"></span>
  </div>
</div>
<main class="editor">
  <textarea id="edit-md" spellcheck="false" placeholder="# Title&#10;&#10;Write GitHub-flavoured Markdown. \`\`\`mermaid blocks render as diagrams.">${h(markdown)}</textarea>
  <section id="preview" class="markdown-body"></section>
</main>
<script src="/vendor/mermaid.min.js" async></script>
<script src="/assets/app.js?v=${V}"></script>`;
  return layout({ title: path ? `Edit ${path}` : "New note", siteTitle, body, bodyClass: "edit" });
}

export function errorPage({ siteTitle, status, message }) {
  return layout({
    title: `${status}`,
    siteTitle,
    body: `<main class="index"><h1>${status}</h1><p>${h(message)}</p><p><a href="/">Back to notes</a></p></main>`,
  });
}
