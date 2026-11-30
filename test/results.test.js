import { test } from "node:test";
import assert from "node:assert/strict";
import { queryBlocks, placeResult, sniffResult, cleanName, parseDelimited, resultsDigest } from "../src/results.js";

const NOTE = "# KQL\n\n## K1: refusals\n\n```kql\nrequests\n| take 1\n```\n\nResults: not run yet.\n\n## K2: pods\n\n- in a list\n\n  ```kusto\n  dependencies | count\n  ```\n\n```sql\nselect 1\n```\n";

test("queryBlocks finds kql and kusto fences in page order, with heading and line", () => {
  const b = queryBlocks(NOTE);
  assert.equal(b.length, 2);
  assert.deepEqual(b[0], { block: 1, heading: "K1: refusals", query: "requests\n| take 1", line: 5 });
  assert.equal(b[1].heading, "K2: pods");
  assert.equal(b[1].query, "dependencies | count");
});

test("placeResult follows the query text, then the heading, else gives up", () => {
  const b = queryBlocks(NOTE);
  assert.equal(placeResult(b, { block: 1, heading: "K1: refusals", query: "requests\n| take 1" }).block, 1);
  // Moved: the same text wins wherever it is now.
  assert.equal(placeResult(b, { block: 5, heading: "old", query: "dependencies  |  count" }).block, 2);
  // Edited query, same heading.
  assert.equal(placeResult(b, { block: 1, heading: "K1: refusals", query: "requests | take 10" }).block, 1);
  assert.equal(placeResult(b, { block: 1, heading: "gone", query: "gone" }), null);
});

test("sniffResult trusts magic numbers for images and names for text", () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  assert.equal(sniffResult(png, "shot.csv").kind, "image");
  assert.equal(sniffResult(Buffer.from("a,b\n1,2\n"), "out.csv").kind, "table");
  assert.equal(sniffResult(Buffer.from("a\tb\n"), "", "text/tab-separated-values").ext, "tsv");
  assert.throws(() => sniffResult(Buffer.from("<svg onload=alert(1)>"), "x.svg"), /attach an image/);
  assert.throws(() => sniffResult(Buffer.from("<html>"), "x.png", "image/png"), /attach an image/);
  assert.throws(() => sniffResult(Buffer.from([0xff, 0xfe, 0x00]), "x.csv"), /not a text file/);
  assert.throws(() => sniffResult(Buffer.alloc(0), "x.csv"), /empty/);
});

test("cleanName keeps the base name and uses the sniffed extension", () => {
  assert.equal(cleanName("../../etc/passwd.csv", "csv"), "passwd.csv");
  assert.equal(cleanName("C:\\Users\\me\\query1.png", "png"), "query1.png");
  assert.equal(cleanName("", "png"), "screenshot.png");
  assert.equal(cleanName("data.txt", "csv"), "data.csv");
});

test("parseDelimited handles quotes, CRLF and a BOM", () => {
  const rows = parseDelimited('\ufeffa,"b,c"\r\n1,"say ""hi"""\r\n');
  assert.deepEqual(rows.map((r) => r.cells), [["a", "b,c"], ["1", 'say "hi"']]);
  assert.equal(rows[0].end, '\ufeffa,"b,c"\r\n'.length);
});

test("resultsDigest puts each result under its query and lists lost ones", () => {
  const queries = queryBlocks(NOTE);
  const base = { size: 10, created: "2026-11-30T01:02:03.000Z", stale: false };
  const md = resultsDigest({
    path: "k.md", latest: "v", queries,
    results: [
      { ...base, id: "r1", name: "out.csv", kind: "table", ext: "csv", rows: 1, located: true, block: 1, query: { text: "requests" } },
      { ...base, id: "r2", name: "shot.png", kind: "image", ext: "png", located: true, block: 2, query: { text: "x" } },
      { ...base, id: "r3", name: "old.txt", kind: "text", ext: "txt", located: false, block: null, query: { heading: "Gone", text: "old | take 1" } },
    ],
    text: (r) => (r.id === "r1" ? "a,b\n1,2\n" : "hello"),
    urlOf: (r) => `http://x/${r.id}`,
  });
  assert.match(md, /## Query 1 · K1: refusals · line 5/);
  assert.match(md, /```csv\na,b\n1,2\n```/);
  assert.match(md, /Image: http:\/\/x\/r2/);
  assert.match(md, /no longer in the note[\s\S]*old \| take 1[\s\S]*hello/);
});
