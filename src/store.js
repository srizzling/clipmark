// Notes are plain .md files under NOTES_DIR. Every publish that changes a note
// also drops a copy under NOTES_DIR/.versions/<note>/<timestamp>.md, so the
// history is just more files: readable with ls, restorable with cp, and it
// survives the app being replaced by something else.

import { promises as fs } from "node:fs";
import path from "node:path";
import { randomInt, createHash } from "node:crypto";
import { ADJECTIVES, ANIMALS, VERBS } from "./words.js";
import { locate, paragraphAround } from "./comments.js";
import { titleOf } from "./render.js";
import { parseQuery, indexNote, scoreNote } from "./search.js";
import { splitNote, PART_RE } from "./split.js";
import { tagsOf, snippetOf, wordsOf } from "./meta.js";
import { queryBlocks, placeResult, sniffResult, cleanName, parseDelimited, BadResult, RESULT_ID } from "./results.js";

const VERSIONS = ".versions";
const COMMENTS = ".comments";
const SLUGS = ".slugs.json";
const REVIEWS = ".review.json";
const LINKS = ".links.json";
const RESULTS = ".results";
const VERSION_ID = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}-[0-9]{2}-[0-9]{2}\.[0-9]{3}Z$/;
const LIMITS = { quote: 4000, body: 5000, context: 200, pattern: 60 };
export const KINDS = ["comment", "slop"];
// reviewed: "I have read it, it needs more work". settle: "done". reset: back to the queue.
export const REVIEW_ACTIONS = ["reviewed", "settle", "reset"];
export const REVIEW_STATES = ["review", "refining", "settled"];
export const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
// First path segments the server owns; a slug may not shadow them.
export const RESERVED = new Set(["n", "raw", "edit", "new", "export", "api", "assets", "vendor", "healthz", "all", "diff", "search", "llms.txt", "favicon.ico", "robots.txt"]);

export class BadSlug extends Error {
  constructor(msg) { super(msg); this.status = 400; }
}

export function validSlug(s) {
  if (typeof s !== "string" || s.length < 3 || s.length > 64 || !SLUG_RE.test(s)) {
    throw new BadSlug("slug must be 3-64 chars of a-z, 0-9 and single hyphens");
  }
  if (RESERVED.has(s)) throw new BadSlug(`"${s}" is reserved`);
  return s;
}

const pick = (arr) => arr[randomInt(arr.length)];
export const randomSlug = () => `${pick(ADJECTIVES)}-${pick(ANIMALS)}-${pick(VERBS)}`;
const SEGMENT = /^[A-Za-z0-9_-][A-Za-z0-9._ -]*$/;

export class BadPath extends Error {
  constructor(msg) { super(msg); this.status = 400; }
}

export class BadReview extends Error {
  constructor(msg, status = 400) { super(msg); this.status = status; }
}

export class BadLink extends Error {
  constructor(msg, status = 400) { super(msg); this.status = status; }
}

export class BadComment extends Error {
  constructor(msg, status = 400) { super(msg); this.status = status; }
}

const text = (v, name, max, required = true) => {
  if (v == null || v === "") {
    if (required) throw new BadComment(`${name} required`);
    return "";
  }
  if (typeof v !== "string") throw new BadComment(`${name} must be a string`);
  if (v.length > max) throw new BadComment(`${name} is longer than ${max} characters`);
  return v;
};

export function safePath(p) {
  if (typeof p !== "string" || !p) throw new BadPath("path required");
  let rel = p.replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/+/g, "/");
  try { rel = decodeURIComponent(rel); } catch { throw new BadPath("bad encoding"); }
  if (!rel.endsWith(".md")) throw new BadPath("notes must end in .md");
  const parts = rel.split("/");
  for (const seg of parts) {
    if (!SEGMENT.test(seg)) throw new BadPath(`invalid path segment: ${JSON.stringify(seg)}`);
    if (seg === "." || seg === "..") throw new BadPath("relative segments not allowed");
  }
  return parts.join("/");
}

// Monitors publish fixtures here all the time. They are not for a person to
// review, so they stay out of the review queue and out of search.
export const isSystem = (rel) => safePath(rel).startsWith("_probe/");

// A link to where a note was published elsewhere (a wiki page, a shared doc).
// Only plain http(s) links are kept, so nothing stored can run script when
// someone clicks it, and no credentials ride along in the URL.
export function validLink(url) {
  if (typeof url !== "string" || !url.trim()) throw new BadLink("url required");
  if (url.length > 2000) throw new BadLink("url is longer than 2000 characters");
  let u;
  try { u = new URL(url.trim()); } catch { throw new BadLink("url is not a valid link"); }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new BadLink("url must be http or https");
  if (u.username || u.password) throw new BadLink("url must not contain a username or password");
  return u.href;
}

// "Confluence" for Atlassian-style addresses, otherwise the host.
export function linkLabel(url) {
  const u = new URL(url);
  return /(^|\.)atlassian\.net$|(^|\.)confluence\./i.test(u.hostname) || /^\/(wiki|display)\//.test(u.pathname) ? "Confluence" : u.hostname;
}

const hashOf = (markdown) => createHash("sha256").update(markdown).digest("hex").slice(0, 16);

// Where a note is in review is worked out, not stored: the record only says
// what the reviewer last did and to which content. A new publish changes the
// content, so the note drops back to "review" without anyone telling us.
export function reviewStateOf(record, hash) {
  if (!record) return { state: "review", changed: false };
  if (record.hash !== hash) return { state: "review", changed: true };
  return { state: record.settled ? "settled" : "refining", changed: false };
}

function stamp(d = new Date()) {
  // 2026-09-02T10-15-00.123Z : sortable, filesystem-safe, human-readable.
  return d.toISOString().replace(/:/g, "-");
}

export class Store {
  constructor(root) {
    this.root = path.resolve(root);
    this.slugs = new Map();    // slug -> path
    this.bySlugPath = new Map(); // path -> slug
    this.slugsFile = path.join(this.root, SLUGS);
    this.saving = Promise.resolve();
    this.commenting = Promise.resolve();
    this.reviews = new Map();    // path -> { hash, version, reviewedAt, settled }
    this.reviewsFile = path.join(this.root, REVIEWS);
    this.reviewing = Promise.resolve();
    this.searchIndex = new Map(); // path -> { mtime, size, hash, entry }
    this.links = new Map();       // path -> { url, hash, version, linkedAt }
    this.linksFile = path.join(this.root, LINKS);
    this.linking = Promise.resolve();
    this.attaching = Promise.resolve();
  }

  async init() {
    await fs.mkdir(path.join(this.root, VERSIONS), { recursive: true });
    try {
      const raw = JSON.parse(await fs.readFile(this.slugsFile, "utf8"));
      for (const [slug, p] of Object.entries(raw)) { this.slugs.set(slug, p); this.bySlugPath.set(p, slug); }
    } catch { /* first run */ }
    try {
      for (const [p, rec] of Object.entries(JSON.parse(await fs.readFile(this.reviewsFile, "utf8")))) this.reviews.set(p, rec);
    } catch { /* nothing reviewed yet */ }
    try {
      for (const [p, rec] of Object.entries(JSON.parse(await fs.readFile(this.linksFile, "utf8")))) this.links.set(p, rec);
    } catch { /* nothing linked yet */ }
  }

  // Slugs live in one small JSON file. Writes go through a chain so two
  // publishes cannot interleave, and land via rename so a crash mid-write
  // leaves the previous file rather than half of a new one.
  saveSlugs() {
    this.saving = this.saving.then(async () => {
      const obj = Object.fromEntries([...this.slugs.entries()].sort());
      const tmp = `${this.slugsFile}.${process.pid}.tmp`;
      await fs.writeFile(tmp, JSON.stringify(obj, null, 2) + "\n");
      await fs.rename(tmp, this.slugsFile);
    });
    return this.saving;
  }

  slugOf(rel) { return this.bySlugPath.get(safePath(rel)) ?? null; }
  pathOf(slug) { return this.slugs.get(slug) ?? null; }

  // Every note has exactly one slug, assigned on first sight and kept for
  // life (across versions, and across a delete followed by a re-publish).
  // A custom slug replaces the current one; the old one stops resolving.
  async ensureSlug(rel, custom = null) {
    const p = safePath(rel);
    const current = this.bySlugPath.get(p);
    if (custom) {
      validSlug(custom);
      const owner = this.slugs.get(custom);
      if (owner && owner !== p) throw new BadSlug(`"${custom}" already points at ${owner}`);
      if (owner === p) return custom;
      if (current) this.slugs.delete(current);
      this.slugs.set(custom, p); this.bySlugPath.set(p, custom);
      await this.saveSlugs();
      return custom;
    }
    if (current) return current;
    let slug = randomSlug();
    while (this.slugs.has(slug) || RESERVED.has(slug)) slug = randomSlug();
    this.slugs.set(slug, p); this.bySlugPath.set(p, slug);
    await this.saveSlugs();
    return slug;
  }

  file(rel) { return path.join(this.root, safePath(rel)); }
  versionDir(rel) { return path.join(this.root, VERSIONS, safePath(rel).replace(/\.md$/, "")); }

  async writable() {
    try { await fs.access(this.root, fs.constants.W_OK); return true; } catch { return false; }
  }

  async list() {
    const out = [];
    const walk = async (dir, prefix) => {
      let entries;
      try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        if (e.name.startsWith(".")) continue;
        const rel = prefix ? `${prefix}/${e.name}` : e.name;
        if (e.isDirectory()) await walk(path.join(dir, e.name), rel);
        else if (e.isFile() && e.name.endsWith(".md")) {
          const st = await fs.stat(path.join(dir, e.name));
          out.push({ path: rel, slug: await this.ensureSlug(rel), mtime: st.mtime.toISOString(), size: st.size });
        }
      }
    };
    await walk(this.root, "");
    out.sort((a, b) => (a.mtime < b.mtime ? 1 : -1));
    return out;
  }

  async read(rel) {
    const f = this.file(rel);
    const [markdown, st] = await Promise.all([fs.readFile(f, "utf8"), fs.stat(f)]);
    return { path: safePath(rel), slug: await this.ensureSlug(rel), markdown, mtime: st.mtime.toISOString(), size: st.size };
  }

  async exists(rel) {
    const f = this.file(rel); // throws BadPath before touching the disk
    try { await fs.access(f); return true; } catch { return false; }
  }

  async versions(rel) {
    const dir = this.versionDir(rel);
    let names;
    try { names = await fs.readdir(dir); } catch { return []; }
    const vs = [];
    for (const n of names) {
      if (!n.endsWith(".md")) continue;
      const st = await fs.stat(path.join(dir, n));
      vs.push({ id: n.slice(0, -3), size: st.size });
    }
    vs.sort((a, b) => (a.id < b.id ? 1 : -1)); // newest first
    return vs.map((v, i) => ({ ...v, n: vs.length - i }));
  }

  async readVersion(rel, id) {
    if (!VERSION_ID.test(id)) {
      throw new BadPath("bad version id");
    }
    const f = path.join(this.versionDir(rel), `${id}.md`);
    const [markdown, st] = await Promise.all([fs.readFile(f, "utf8"), fs.stat(f)]);
    return { path: safePath(rel), slug: await this.ensureSlug(rel), version: id, markdown, mtime: st.mtime.toISOString(), size: st.size };
  }

  // Returns { path, changed, version, created }. Identical content is a no-op,
  // so re-publishing an unchanged file does not mint an empty revision.
  async write(rel, markdown, { slug: customSlug = null } = {}) {
    const f = this.file(rel);
    const slug = await this.ensureSlug(rel, customSlug);
    let existing = null;
    try { existing = await fs.readFile(f, "utf8"); } catch { /* new note */ }
    if (existing === markdown) {
      const vs = await this.versions(rel);
      return { path: safePath(rel), slug, changed: false, created: false, version: vs[0]?.id ?? null };
    }
    await fs.mkdir(path.dirname(f), { recursive: true });
    const vdir = this.versionDir(rel);
    await fs.mkdir(vdir, { recursive: true });
    let id = stamp();
    // Two publishes inside one millisecond: nudge rather than overwrite.
    while (await this.exists_(path.join(vdir, `${id}.md`))) {
      id = stamp(new Date(Date.now() + 1));
    }
    await fs.writeFile(path.join(vdir, `${id}.md`), markdown);
    await fs.writeFile(f, markdown);
    return { path: safePath(rel), slug, changed: true, created: existing === null, version: id };
  }

  async exists_(abs) {
    try { await fs.access(abs); return true; } catch { return false; }
  }

  // Removes the current file; history is kept on purpose.
  async remove(rel) {
    await fs.unlink(this.file(rel));
  }

  // A document too big to render as one note is published as a contents note
  // plus parts beside it, `<note>.part-NN.md` (see split.js). The parts are
  // found by name, so there is nothing else to keep in step.
  async parts(rel) {
    const f = this.file(rel);
    const dir = path.posix.dirname(safePath(rel));
    const stem = path.basename(f, ".md").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`^${stem}\\.part-(\\d+)\\.md$`);
    let names;
    try { names = await fs.readdir(path.dirname(f)); } catch { return []; }
    return names.map((n) => [n, re.exec(n)]).filter(([, m]) => m)
      .sort((a, b) => Number(a[1][1]) - Number(b[1][1]))
      .map(([n]) => (dir === "." ? n : `${dir}/${n}`));
  }

  // Where a note sits in a split document: { index, parts, at }, with at -1
  // for the contents note, or null when it is not part of one.
  async seriesOf(rel) {
    rel = safePath(rel);
    const m = PART_RE.exec(rel);
    const index = m ? `${m[1]}.md` : rel;
    if (m && !(await this.exists(index))) return null;
    const parts = await this.parts(index);
    if (!parts.length || (m && !parts.includes(rel))) return null;
    return { index, parts, at: m ? parts.indexOf(rel) : -1 };
  }

  // Publishes a document as a contents note plus parts. A document small
  // enough for one note is written as one. Parts the new text no longer needs
  // are removed, with their history kept. The contents note is written last,
  // so it never points at parts that are not there yet.
  async writeSplit(rel, markdown, { slug = null, max } = {}) {
    rel = safePath(rel);
    const { index, parts } = splitNote(rel, markdown, { max });
    const written = [];
    for (const p of parts) {
      const text = p.markdown; // built on read, one part at a time
      written.push({ ...(await this.write(p.path, text)), title: p.title, size: Buffer.byteLength(text) });
    }
    const keep = new Set(parts.map((p) => p.path));
    const removed = [];
    for (const old of await this.parts(rel)) {
      if (!keep.has(old)) { await this.remove(old); removed.push(old); }
    }
    return { ...(await this.write(rel, index, { slug })), parts: written, removed };
  }

  // Review comments live beside the versions, one JSON file per note, so they
  // are as easy to read and back up as the notes themselves. A comment records
  // the version it was made on; where it points *now* is worked out on read.
  commentsFile(rel) { return path.join(this.root, COMMENTS, safePath(rel).replace(/\.md$/, "") + ".json"); }

  async loadComments(rel) {
    try {
      return JSON.parse(await fs.readFile(this.commentsFile(rel), "utf8"));
    } catch (e) {
      if (e.code === "ENOENT") return { next: 1, comments: [] };
      throw e;
    }
  }

  // Read-modify-write behind a chain, so two comments posted together cannot
  // lose one another. Nothing is written if `fn` throws.
  editComments(rel, fn) {
    const run = this.commenting.then(async () => {
      const data = await this.loadComments(rel);
      const result = await fn(data);
      const f = this.commentsFile(rel);
      await fs.mkdir(path.dirname(f), { recursive: true });
      const tmp = `${f}.${process.pid}.tmp`;
      await fs.writeFile(tmp, JSON.stringify(data, null, 2) + "\n");
      await fs.rename(tmp, f);
      return result;
    });
    this.commenting = run.catch(() => {});
    return run;
  }

  async addComment(rel, input) {
    const quote = text(input.quote, "quote", LIMITS.quote).replace(/\s+/g, " ").trim();
    const kind = input.kind ?? "comment";
    if (!KINDS.includes(kind)) throw new BadComment(`kind must be one of ${KINDS.join(", ")}`);
    // Flagging text as slop can be a bare click; an ordinary comment needs words.
    const body = text(input.body, "comment", LIMITS.body, kind === "comment").trim();
    if (!quote) throw new BadComment("quote required");
    if (!body && kind === "comment") throw new BadComment("comment required");
    const pattern = text(input.pattern, "pattern", LIMITS.pattern, false).trim().toLowerCase();
    if (pattern && kind !== "slop") throw new BadComment("pattern only applies to kind slop");
    const prefix = text(input.prefix, "prefix", LIMITS.context, false);
    const suffix = text(input.suffix, "suffix", LIMITS.context, false);
    let version = input.version || null;
    if (version !== null && !VERSION_ID.test(version)) throw new BadComment("bad version id");
    if (!(await this.exists(rel))) throw new BadComment(`no note at ${rel}`, 404);
    version ??= (await this.versions(rel))[0]?.id ?? null;
    const added = await this.editComments(rel, (data) => {
      const c = { id: `c${data.next++}`, kind, ...(pattern && { pattern }), quote, prefix, suffix, body, version, status: "open", created: new Date().toISOString() };
      data.comments.push(c);
      return c;
    });
    // Commenting on the current text says it needs more work, so a note that
    // was waiting for review (or settled) becomes "refining". A comment made on
    // an old version says nothing about the current text, so it changes nothing.
    if (!isSystem(rel) && version === ((await this.versions(rel))[0]?.id ?? null)) {
      const { markdown } = await this.read(rel);
      if (this.describeReview(rel, markdown).state !== "refining") await this.setReview(rel, "reviewed");
    }
    return added;
  }

  // patch: { status: "open" | "resolved", resolution, body }. Resolving stamps
  // the time; reopening clears the stamp and the resolution.
  async updateComment(rel, id, patch) {
    const { status, resolution, body } = patch ?? {};
    if (status === undefined && resolution === undefined && body === undefined) throw new BadComment("nothing to change");
    if (status !== undefined && status !== "open" && status !== "resolved") throw new BadComment('status must be "open" or "resolved"');
    const note = text(resolution, "resolution", LIMITS.body, false).trim();
    const edited = body === undefined ? null : text(body, "comment", LIMITS.body).trim();
    if (edited === "") throw new BadComment("comment required");
    return this.editComments(rel, (data) => {
      const c = data.comments.find((x) => x.id === id);
      if (!c) throw new BadComment(`no comment ${id} on ${rel}`, 404);
      if (edited !== null) c.body = edited;
      if (status === "resolved") { c.status = "resolved"; c.resolved = new Date().toISOString(); }
      if (status === "open") { c.status = "open"; delete c.resolved; delete c.resolution; }
      if (note && c.status === "resolved") c.resolution = note;
      return c;
    });
  }

  async removeComment(rel, id) {
    return this.editComments(rel, (data) => {
      const i = data.comments.findIndex((x) => x.id === id);
      if (i === -1) throw new BadComment(`no comment ${id} on ${rel}`, 404);
      data.comments.splice(i, 1);
    });
  }

  // Comments with where each one points in the note as it is now. `located:
  // false` means the quoted text is gone from the latest version (edited away,
  // usually because the comment was acted on); the quote is still returned.
  async listComments(rel, status = "open", kind = "all") {
    if (!["open", "resolved", "all"].includes(status)) throw new BadComment('status must be "open", "resolved" or "all"');
    if (kind !== "all" && !KINDS.includes(kind)) throw new BadComment(`kind must be "all" or one of ${KINDS.join(", ")}`);
    const [note, latest, { comments }] = await Promise.all([
      this.read(rel), this.versions(rel).then((v) => v[0]?.id ?? null), this.loadComments(rel),
    ]);
    const shown = comments.filter((c) => (status === "all" || c.status === status) && (kind === "all" || (c.kind ?? "comment") === kind)).map((c) => {
      const at = locate(note.markdown, c);
      return {
        id: c.id, kind: c.kind ?? "comment", pattern: c.pattern ?? null, status: c.status, quote: c.quote, comment: c.body,
        resolution: c.resolution ?? null, version: c.version, stale: c.version !== latest,
        created: c.created, resolved: c.resolved ?? null,
        located: !!at, line: at ? at.lines[0] : null, lines: at?.lines ?? null, source: at?.source ?? null,
        prefix: c.prefix, suffix: c.suffix,
      };
    });
    return { path: note.path, latest, comments: shown };
  }

  // Query results live beside the note, like comments: one folder per note
  // under .results/, holding index.json and the files themselves (r1.png,
  // r2.csv). Each result keeps the query it was attached to, so where it
  // belongs *now* is worked out on read, against the current text.
  resultsDir(rel) { return path.join(this.root, RESULTS, safePath(rel)); }

  async loadResults(rel) {
    try {
      return JSON.parse(await fs.readFile(path.join(this.resultsDir(rel), "index.json"), "utf8"));
    } catch (e) {
      if (e.code === "ENOENT") return { next: 1, results: [] };
      throw e;
    }
  }

  editResults(rel, fn) {
    const run = this.attaching.then(async () => {
      const data = await this.loadResults(rel);
      const result = await fn(data);
      const dir = this.resultsDir(rel);
      await fs.mkdir(dir, { recursive: true });
      const f = path.join(dir, "index.json");
      const tmp = `${f}.${process.pid}.tmp`;
      await fs.writeFile(tmp, JSON.stringify(data, null, 2) + "\n");
      await fs.rename(tmp, f);
      return result;
    });
    this.attaching = run.catch(() => {});
    return run;
  }

  // input: { block (1-based KQL block on `version`), version?, name?, type?, data: Buffer }.
  // Like a comment, a result attached to the current text sends the note back
  // for more work: it is data the note's author now has to write up.
  async addResult(rel, { block, version = null, name = "", type = "", data }) {
    if (!(await this.exists(rel))) throw new BadResult(`no note at ${rel}`, 404);
    if (version !== null && !VERSION_ID.test(version)) throw new BadResult("bad version id");
    const latest = (await this.versions(rel))[0]?.id ?? null;
    version ??= latest;
    const { markdown } = version && version !== latest ? await this.readVersion(rel, version) : await this.read(rel);
    const blocks = queryBlocks(markdown);
    const n = Number(block);
    if (!blocks.length) throw new BadResult("the note has no KQL blocks to attach results to");
    if (!Number.isInteger(n) || n < 1 || n > blocks.length) throw new BadResult(`block must be a number from 1 to ${blocks.length}`);
    const q = blocks[n - 1];
    const sniffed = sniffResult(data, name, type);
    const added = await this.editResults(rel, async (idx) => {
      const id = `r${idx.next++}`;
      const r = {
        id, name: cleanName(name, sniffed.ext), kind: sniffed.kind, ext: sniffed.ext, type: sniffed.mime, size: data.length,
        ...(sniffed.kind === "table" && { rows: Math.max(0, parseDelimited(data.toString("utf8"), sniffed.ext === "tsv" ? "\t" : ",").length - 1) }),
        query: { block: q.block, heading: q.heading, text: q.query }, version, created: new Date().toISOString(),
      };
      await fs.mkdir(this.resultsDir(rel), { recursive: true });
      await fs.writeFile(path.join(this.resultsDir(rel), `${id}.${r.ext}`), data);
      idx.results.push(r);
      return r;
    });
    if (!isSystem(rel) && version === latest) {
      const { markdown: now } = await this.read(rel);
      if (this.describeReview(rel, now).state !== "refining") await this.setReview(rel, "reviewed");
    }
    return added;
  }

  async removeResult(rel, id) {
    if (!RESULT_ID.test(id)) throw new BadResult(`no result ${id} on ${rel}`, 404);
    return this.editResults(rel, async (idx) => {
      const i = idx.results.findIndex((r) => r.id === id);
      if (i === -1) throw new BadResult(`no result ${id} on ${rel}`, 404);
      const [r] = idx.results.splice(i, 1);
      await fs.rm(path.join(this.resultsDir(rel), `${r.id}.${r.ext}`), { force: true });
    });
  }

  // One stored result and where its file is, or a 404.
  async resultOf(rel, id) {
    if (!RESULT_ID.test(id)) throw new BadResult(`no result ${id} on ${rel}`, 404);
    const r = (await this.loadResults(rel)).results.find((x) => x.id === id);
    if (!r) throw new BadResult(`no result ${id} on ${rel}`, 404);
    return { ...r, file: path.join(this.resultsDir(rel), `${r.id}.${r.ext}`) };
  }

  // The note's KQL blocks and every result, placed against `markdown` (the
  // current text unless a version is being viewed). `block` is where the
  // result shows now; `located: false` means its query is gone.
  async listResults(rel, markdown = null) {
    const [note, latest, { results }] = await Promise.all([
      markdown === null ? this.read(rel) : { path: safePath(rel), markdown }, this.versions(rel).then((v) => v[0]?.id ?? null), this.loadResults(rel),
    ]);
    const queries = queryBlocks(note.markdown);
    return {
      path: note.path, latest, queries,
      results: results.map((r) => {
        const at = placeResult(queries, { block: r.query.block, heading: r.query.heading, query: r.query.text });
        return {
          id: r.id, name: r.name, kind: r.kind, ext: r.ext, type: r.type, size: r.size, rows: r.rows ?? null,
          version: r.version, stale: r.version !== latest, created: r.created,
          located: !!at, block: at?.block ?? null, line: at?.line ?? null, query: r.query,
        };
      }),
    };
  }

  // Every slop flag across all notes, for people (or agents) who want to learn
  // from them. Unlike listComments this does not look at the note's current
  // text: the quote is the point, and it outlives the rewrite that removed it.
  // `context` is the paragraph the quote sat in, taken from the version the
  // flag was made on, so it still shows the original wording after a fix.
  async listSlop(status = "all") {
    if (!["open", "resolved", "all"].includes(status)) throw new BadComment('status must be "open", "resolved" or "all"');
    const base = path.join(this.root, COMMENTS);
    const out = [];
    const sources = new Map();
    const sourceOf = (note, version) => {
      const key = `${note}@${version}`;
      if (!sources.has(key)) {
        sources.set(key, (async () => {
          for (const get of [() => version && this.readVersion(note, version), () => this.read(note)]) {
            try { const n = await get(); if (n) return n.markdown; } catch { /* try the next source */ }
          }
          return null;
        })());
      }
      return sources.get(key);
    };
    const walk = async (dir, prefix) => {
      let entries;
      try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        const rel = prefix ? `${prefix}/${e.name}` : e.name;
        if (e.isDirectory()) await walk(path.join(dir, e.name), rel);
        else if (e.isFile() && e.name.endsWith(".json")) {
          let data;
          try { data = JSON.parse(await fs.readFile(path.join(dir, e.name), "utf8")); } catch { continue; }
          for (const c of data.comments ?? []) {
            if (c.kind !== "slop" || (status !== "all" && c.status !== status)) continue;
            const note = rel.replace(/\.json$/, ".md");
            const md = await sourceOf(note, c.version);
            const at = md && locate(md, c);
            out.push({
              note, title: md ? titleOf(md, note) : note, id: c.id, pattern: c.pattern ?? null, quote: c.quote,
              context: at ? paragraphAround(md, at) : null, feedback: c.body, status: c.status, resolution: c.resolution ?? null,
              created: c.created, resolved: c.resolved ?? null, version: c.version,
            });
          }
        }
      }
    };
    await walk(base, "");
    out.sort((a, b) => (a.created < b.created ? 1 : -1));
    return out;
  }

  // Review state. One small JSON file, written like the slugs: through a chain
  // so two clicks cannot interleave, and by rename so a crash leaves the old
  // file. The record holds the hash of the content that was reviewed and the
  // version it was, so "what changed since I read it" can be shown as a diff.
  saveReviews() {
    this.reviewing = this.reviewing.then(async () => {
      const obj = Object.fromEntries([...this.reviews.entries()].sort());
      const tmp = `${this.reviewsFile}.${process.pid}.tmp`;
      await fs.writeFile(tmp, JSON.stringify(obj, null, 2) + "\n");
      await fs.rename(tmp, this.reviewsFile);
    });
    return this.reviewing;
  }

  describeReview(rel, markdown, hash = hashOf(markdown)) {
    const rec = this.reviews.get(safePath(rel)) ?? null;
    const { state, changed } = reviewStateOf(rec, hash);
    return { state, changed, reviewedAt: rec?.reviewedAt ?? null, reviewedVersion: rec?.version ?? null };
  }

  async reviewOf(rel) {
    const { markdown } = await this.read(rel);
    return { path: safePath(rel), ...this.describeReview(rel, markdown) };
  }

  // reviewed: read it, still refining. settle: done. reset: back to the queue.
  async setReview(rel, action) {
    return (await this.setReviews([rel], action))[0];
  }

  // The same decision for several notes, saved once. Every path is read
  // before anything changes, so one missing note leaves the rest untouched.
  async setReviews(rels, action) {
    if (!REVIEW_ACTIONS.includes(action)) throw new BadReview(`action must be one of ${REVIEW_ACTIONS.join(", ")}`);
    if (!Array.isArray(rels) || !rels.length) throw new BadReview("paths must be a non-empty list");
    const paths = [...new Set(rels.map((r) => safePath(String(r))))];
    const notes = [];
    for (const p of paths) {
      if (!(await this.exists(p))) throw Object.assign(new Error(`no note at ${p}`), { status: 404 });
      notes.push({ p, markdown: (await this.read(p)).markdown, version: (await this.versions(p))[0]?.id ?? null });
    }
    const reviewedAt = new Date().toISOString();
    for (const { p, markdown, version } of notes) {
      if (action === "reset") this.reviews.delete(p);
      else this.reviews.set(p, { hash: hashOf(markdown), version, reviewedAt, settled: action === "settle" });
    }
    await this.saveReviews();
    const out = [];
    for (const p of paths) out.push(await this.reviewOf(p));
    return out;
  }

  // Every note with where it stands, newest first. `openComments` counts open
  // comments and slop flags, so the dashboard can say what is still unaddressed.
  async listReview() {
    const out = [];
    const listed = await this.list();
    const live = new Set(listed.map((n) => n.path));
    for (const p of this.searchIndex.keys()) if (!live.has(p)) this.searchIndex.delete(p);
    for (const n of listed) {
      if (isSystem(n.path)) continue;
      // Title, hash, tags and summary come from the per-note cache, so a list
      // only reads the notes that changed since it was last drawn.
      const ix = await this.indexed(n);
      const r = this.describeReview(n.path, null, ix.hash);
      const [versions, { comments }, { results }] = await Promise.all([this.versionIds(n.path), this.loadComments(n.path), this.loadResults(n.path)]);
      out.push({
        ...n, title: ix.entry.title, ...r, versions: versions.length, link: this.describeLink(n.path, null, ix.hash),
        tags: ix.meta.tags, summary: ix.meta.summary, words: ix.meta.words,
        openComments: comments.filter((c) => c.status === "open").length,
        // Results attached since the last publish: data waiting to be written up.
        newResults: results.filter((x) => x.version === versions[0]).length,
      });
    }
    return out;
  }

  // Version ids, newest first, without a stat per file: for counting.
  async versionIds(rel) {
    let names;
    try { names = await fs.readdir(this.versionDir(rel)); } catch { return []; }
    return names.filter((n) => n.endsWith(".md")).map((n) => n.slice(0, -3)).sort().reverse();
  }

  // Every tag with how many notes carry it, most used first.
  async tagCounts() {
    const counts = new Map();
    for (const n of await this.list()) {
      if (isSystem(n.path)) continue;
      for (const t of (await this.indexed(n)).meta.tags) counts.set(t, (counts.get(t) ?? 0) + 1);
    }
    return [...counts].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || (a.tag < b.tag ? -1 : 1));
  }

  // One-off catch-up for notes that existed before review did: every note that
  // has never been reviewed and was last changed before `before` is settled.
  // Anything newer stays in the queue.
  async settleBefore(before) {
    const cutoff = new Date(before);
    if (Number.isNaN(cutoff.getTime())) throw new BadReview("before must be a date");
    let settled = 0, kept = 0;
    for (const n of await this.list()) {
      if (this.reviews.has(n.path) || isSystem(n.path)) continue;
      if (new Date(n.mtime) >= cutoff) { kept++; continue; }
      const { markdown } = await this.read(n.path);
      this.reviews.set(n.path, {
        hash: hashOf(markdown), version: (await this.versions(n.path))[0]?.id ?? null,
        reviewedAt: new Date().toISOString(), settled: true,
      });
      settled++;
    }
    if (settled) await this.saveReviews();
    return { settled, kept };
  }

  // Published-copy links. The record keeps the hash and version of the text
  // that was published, so "the note has changed since" is worked out, never
  // stored: stale means the text now differs from what was recorded.
  saveLinks() {
    this.linking = this.linking.then(async () => {
      const obj = Object.fromEntries([...this.links.entries()].sort());
      const tmp = `${this.linksFile}.${process.pid}.tmp`;
      await fs.writeFile(tmp, JSON.stringify(obj, null, 2) + "\n");
      await fs.rename(tmp, this.linksFile);
    });
    return this.linking;
  }

  describeLink(rel, markdown, hash = hashOf(markdown)) {
    const rec = this.links.get(safePath(rel));
    if (!rec) return null;
    return { url: rec.url, label: linkLabel(rec.url), stale: rec.hash !== hash, publishedVersion: rec.version, linkedAt: rec.linkedAt };
  }

  async linkOf(rel) {
    const { markdown } = await this.read(rel);
    return this.describeLink(rel, markdown);
  }

  // Set or change the link, saying the published copy matches the text as it
  // is now. With no url, keep the current one and say it again ("mark up to date").
  async setLink(rel, url) {
    const p = safePath(rel);
    const { markdown } = await this.read(p);
    const keep = url === undefined || url === null ? this.links.get(p)?.url : null;
    if ((url === undefined || url === null) && !keep) throw new BadLink("url required");
    this.links.set(p, {
      url: keep ?? validLink(url), hash: hashOf(markdown),
      version: (await this.versions(p))[0]?.id ?? null, linkedAt: new Date().toISOString(),
    });
    await this.saveLinks();
    return this.linkOf(p);
  }

  async clearLink(rel) {
    if (this.links.delete(safePath(rel))) await this.saveLinks();
  }

  // Every linked note, optionally only the ones whose published copy is behind.
  async listLinks({ stale = false } = {}) {
    const out = [];
    for (const p of [...this.links.keys()].sort()) {
      let note;
      try { note = await this.read(p); } catch { continue; } // deleted since
      const link = this.describeLink(p, note.markdown);
      if (stale && !link.stale) continue;
      out.push({ path: p, slug: note.slug, title: titleOf(note.markdown, p), mtime: note.mtime, ...link });
    }
    return out;
  }

  // Search. Each note is tokenized once and the result kept until the file's
  // size or modified time changes, so a search only re-reads what was edited.
  // `n` is a row from list() (or anything with path, mtime and size).
  async indexed(n) {
    const hit = this.searchIndex.get(n.path);
    if (hit && hit.mtime === n.mtime && hit.size === n.size) return hit;
    const { markdown } = await this.read(n.path);
    const fresh = {
      mtime: n.mtime, size: n.size, hash: hashOf(markdown), entry: indexNote(markdown, titleOf(markdown, n.path)),
      // What lists show for a note, worked out once per change like the index.
      meta: { tags: tagsOf(markdown), summary: snippetOf(markdown), words: wordsOf(markdown) },
    };
    this.searchIndex.set(n.path, fresh);
    return fresh;
  }

  // Best matches first, newest first among equals. Review state and open
  // comment counts are filled in for the page of results only.
  async search(query, { limit = 25 } = {}) {
    const q = parseQuery(query);
    if (!q.terms.length && !q.phrases.length) return { query: String(query ?? ""), total: 0, results: [] };
    const listed = (await this.list()).filter((n) => !isSystem(n.path));
    const live = new Set(listed.map((n) => n.path));
    for (const p of this.searchIndex.keys()) if (!live.has(p)) this.searchIndex.delete(p);
    const hits = [];
    for (const n of listed) {
      const ix = await this.indexed(n);
      const r = scoreNote(ix.entry, q, n);
      if (r) hits.push({ n, ix, r });
    }
    hits.sort((a, b) => b.r.score - a.r.score || (a.n.mtime < b.n.mtime ? 1 : -1));
    const results = [];
    for (const { n, ix, r } of hits.slice(0, limit)) {
      const { comments } = await this.loadComments(n.path);
      results.push({
        ...n, title: ix.entry.title, tags: ix.meta.tags, score: r.score, snippet: r.snippet, highlights: r.highlights,
        ...this.describeReview(n.path, null, ix.hash), link: this.describeLink(n.path, null, ix.hash), openComments: comments.filter((c) => c.status === "open").length,
      });
    }
    return { query: String(query), total: hits.length, results };
  }

  // The words in a note that a search matched, for highlighting it when opened
  // from the results.
  async searchWords(rel, query) {
    const q = parseQuery(query);
    if (!q.terms.length && !q.phrases.length) return [];
    const note = await this.read(rel);
    const ix = await this.indexed({ path: note.path, mtime: note.mtime, size: note.size });
    return scoreNote(ix.entry, q, note)?.words ?? [];
  }

  // Any non-.md file under the notes dir (images referenced from notes).
  assetPath(rel) {
    const clean = rel.replace(/\\/g, "/").replace(/^\/+/, "");
    const abs = path.resolve(this.root, clean);
    if (!abs.startsWith(this.root + path.sep)) throw new BadPath("outside notes dir");
    if (clean.split("/").some((s) => s.startsWith(".") || s === "")) throw new BadPath("hidden path");
    return abs;
  }
}
