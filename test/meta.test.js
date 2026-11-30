import { test } from "node:test";
import assert from "node:assert/strict";
import { frontMatter, tagsOf, blankFrontMatter, stripFrontMatter, snippetOf, wordsOf, tagColour } from "../src/meta.js";
import { render, parse } from "../src/render.js";

const NOTE = "---\ntags: [KQL, #Incident, two words, KQL, bad tag!]\nowner: me\n---\n# Title\n\nFirst **para** with a [link](x.md).\n\n```kql\nrequests\n```\n";

test("tags come from front matter, normalised and deduplicated", () => {
  assert.deepEqual(tagsOf(NOTE), ["kql", "incident", "two-words"]);
  assert.deepEqual(tagsOf("---\ntags:\n  - alpha\n  - Beta Gamma\nother: 1\n---\nx"), ["alpha", "beta-gamma"]);
  assert.deepEqual(tagsOf("---\ntags: one, two\n---\n"), ["one", "two"]);
  assert.deepEqual(tagsOf("# No front matter\n\ntags: [nope]\n"), []);
});

test("a note that opens with a rule or a setext heading is not front matter", () => {
  assert.equal(frontMatter("---\nJust a rule then text\n---\n"), null);
  assert.equal(frontMatter("---\n\nParagraph\n"), null);
  assert.notEqual(frontMatter("---\ntags: [a]\n# a yaml comment\n---\n"), null);
});

test("front matter never renders, and lines keep their numbers", () => {
  const html = render(NOTE);
  assert.doesNotMatch(html, /tags|owner|<hr>/);
  assert.match(html, /^<h1 id="title">Title<\/h1>/);
  assert.equal(blankFrontMatter(NOTE).split("\n").length, NOTE.split("\n").length);
  const fence = parse(NOTE).find((t) => t.type === "fence");
  assert.equal(NOTE.split("\n")[fence.map[0]], "```kql");
});

test("the copied source drops the front matter", () => {
  assert.match(stripFrontMatter(NOTE), /^# Title\n/);
  assert.equal(stripFrontMatter("# Plain\n"), "# Plain\n");
});

test("snippets skip titles, code, tables and panels; words skip front matter", () => {
  assert.equal(snippetOf(NOTE), "First para with a link.");
  assert.equal(snippetOf("# T\n\n| a |\n|---|\n\n> [!NOTE]\n> Panel\n\n- [ ] Do the thing\n"), "Panel");
  assert.match(snippetOf(`# T\n\n${"word ".repeat(100)}`), /…$/);
  assert.equal(wordsOf("---\ntags: [a, b, c]\n---\none two three"), 3);
});

test("a tag keeps its colour", () => {
  assert.equal(tagColour("kql"), tagColour("kql"));
  assert.ok(tagColour("incident") >= 0 && tagColour("incident") < 8);
});
