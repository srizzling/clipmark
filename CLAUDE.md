# Working in this repo

clipmark renders a folder of Markdown as a small site whose pages copy as rich
text (Confluence, Docs, Word, mail). Node 22, ESM, no framework. `README.md`
covers what it does; this file is about how to change and ship it.

Describe the tool generically in the README, the site and commit messages: it
renders Markdown and copies it as rich text. Do not describe any particular
person's setup or workflow.

## Developing

The environment is devenv via direnv (`direnv allow` on a clean checkout).

```sh
dev            # server on http://localhost:8102 with NOTES_DIR=.notes
npm test       # node --test, across test/*.test.js
```

`src/render.js` is the renderer (markdown-it + GFM extras), `src/store.js` the
notes/versions/slugs/comments store, `src/comments.js` the comment anchoring and digest, `src/server.js` the HTTP API and pages, `src/diff.js` the block-level diff, `src/search.js` the fuzzy matcher and snippets, `src/results.js` the KQL block finder and query-result anchoring, `src/split.js` the splitter for big documents, `src/html.js`
the templates, `public/app.js` the clipboard and Mermaid code in the browser.

Every async helper called from a route must be `return await`ed, not returned.
A `BadPath` thrown from a returned-but-unawaited promise escaped the route's
try/catch and crashed the whole process on `GET /n/.versions/x.md` in v0.1.x.
`test/server.test.js` requests that path so this cannot come back silently.

## Contracts other things depend on

Changing any of these is a breaking change and needs coordination downstream.

- **`/healthz`** returns `{ ok, version, notes, writable, renders }`, 200 only when
  the notes dir is writable and a render smoke test passes. Monitors read `.ok`.
- **Rendered HTML markers**: a `<table>` for GFM tables, `data-panel-type="info"`
  on a `> [!NOTE]` panel, `type="checkbox"` on task items, `<pre class="mermaid">`
  for Mermaid fences, and the page must load `/vendor/mermaid.min.js`. An
  end-to-end monitor publishes a fixture through the API and greps the page for
  exactly these strings, so a renderer change that drops one turns that monitor
  red and can roll a deployment back.
- **Paths** are relative, end in `.md`, and segments may start with `_` or `-`
  but not `.`. A monitor publishes to `_probe/roundtrip.md`; forbidding leading
  underscores broke it once (v0.1.0 to v0.1.1).
- **Publish API**: `PUT /api/notes/<path>` with `Authorization: Bearer <token>`,
  optional `?slug=`; response has `url` (short link), `pathUrl`, `slug`,
  `version`, `changed`. `bin/clipmark` and `public/llms.txt` document it; keep all
  three in step when the API changes.
- **Split documents**: `?split=1` on the publish writes a contents note plus
  `<name>.part-NN.md` beside it (`src/split.js`) and adds `parts` and `removed`
  to the response. Parts are found by that name alone, with no stored index,
  so the name is the contract. The splitter works on lines, never on
  markdown-it tokens: tokenising the whole document is the memory cost it
  exists to avoid. `?all=1` on the contents note is assembled in the browser
  for the same reason. A body over `MAX_NOTE_MB` without `?split=1` is `413`.
- **Review comments**: `GET/POST /api/notes/<path>/comments` and
  `PATCH/DELETE .../comments/<id>`, with `?format=md` for the digest, are
  read by agents and need no token. Highlights must stay a CSS Custom Highlight
  overlay: wrapping text in the article DOM would leak into "Copy for pasting".
  Keep `bin/clipmark` and `public/llms.txt` in step. `GET /api/slop` collects
  `kind: "slop"` comments across notes and must keep returning the original
  `quote`, `context` and `feedback` after the note is rewritten; they are what skills learn from.
- **Review queue**: `GET /api/review[?state=]`, `GET/PATCH /api/notes/<path>/review`
  (`action`: `reviewed`, `settle`, `reset`) and `POST /api/review/settle-before`
  need no token, like comments. State is derived (`reviewStateOf` in
  `src/store.js`): a content change after a review means `review` again, so
  nothing may write review state on publish. The two other writers are
  `addComment` and `addResult`: a comment or a query result on the current text
  moves a `review` or `settled` note to `refining`. Ones on an old version,
  resolving, removing, and `_probe/` notes do not. `/` is the queue and `/all` the
  archive; `all` and `diff` are reserved slugs. The diff compares rendered
  blocks and old cells are `data-nocopy` so comments only anchor to the new
  side. Notes under `_probe/` (monitor fixtures, republished constantly) are
  left out of the queue and search by `isSystem`, but stay in `/all`. On the
  note page, blocks changed since the last review are painted with a CSS
  highlight by position (`data-changes`); the client paints nothing unless its
  top-level element count matches, so keep that overlay-only too. Keep
  `bin/clipmark` and `public/llms.txt` in step.
- **Query results**: `GET/POST /api/notes/<path>/results` (`?block=&name=
  &version=`, raw file body, `?format=md` for the digest) and `GET/DELETE
  .../results/<id>` need no token, like comments. They attach to ```` ```kql ````
  and ```` ```kusto ```` fences only (`QUERY_LANGS` in `src/results.js`),
  numbered from 1 in page order, and are stored under `.results/<path>/`
  keeping the query text and heading; `placeResult` re-finds the block on read,
  so nothing is rewritten on publish. Image types come from magic bytes, never
  the client, and files are served with `nosniff` and a sandbox CSP, since they
  share the site's origin. On the page the result boxes are `data-nocopy` and
  `data-results`: comments, search highlights and the changed-block count skip
  them, and `resultsForCopy` in `public/app.js` turns them back into content
  for "Copy for pasting". Keep `bin/clipmark` and `public/llms.txt` in step.
- **Published copies**: `GET/PUT/DELETE /api/notes/<path>/link` and
  `GET /api/links[?stale=1]` need no token. A link is `{ url, label, stale,
  publishedVersion, linkedAt }`; `stale` is derived from the content hash stored
  in `.links.json` and must never be stored or touch review state. The `PUT
  /api/notes/<path>` publish response carries `link` so a publishing agent
  learns the published copy is behind; that field is additive to the publish
  contract. Only http(s) URLs without credentials are stored. Keep
  `bin/clipmark` and `public/llms.txt` in step.
- **Search**: `GET /api/search?q=&limit=` needs no token and returns
  `{ query, total, results: [{ path, slug, title, state, changed, openComments,
  score, snippet, highlights, url, pathUrl }] }`; `/search` is the page.
  `search` is a reserved slug. The per-note index in `Store.searchIndex` is keyed
  by modified time and size, so anything that changes a note's text must change
  one of them. Keep `bin/clipmark` and `public/llms.txt` in step.
- **Tags**: read from front matter at the top of a note (`src/meta.js`; only
  `tags` is read). `render` and `parse` blank the front matter line for line,
  never remove it, because comments, query results and the changed-block
  marks all count source lines or top-level blocks. The note page's copy
  source drops it. Notes carry `tags` in `/api/notes`, `/api/notes/<path>`,
  `/api/review` (plus `summary` and `words`) and `/api/search`; `GET /api/tags`
  and `?tag=` need no token. Lists take title, hash and these from
  `Store.indexed`, keyed by modified time and size like search. Keep
  `bin/clipmark` and `public/llms.txt` in step.
- **Shell**: `/` and every note page are three panes: sidebar, card list,
  reader. `?in=` names the list (`review`, `refining`, `settled`, `all`,
  `folder:<dir>`, `tag:<tag>`), and with `?q=` the list is a search of the
  queue. Sidebar and list are outside the article and `data-nocopy`. The
  queue tests rely on `<body class="dash">`, the "changed since you read it"
  flag and the "in the queue match" wording.
- **`version` in `/healthz` comes from `package.json`**, so the package version
  must match the release tag.

## Releasing

1. Bump `version` in `package.json` to match the tag. Commit.
2. `git tag vX.Y.Z && git push origin main --tags`.
3. CI runs the tests on every push and, on a `v*` tag, pushes
   `ghcr.io/srizzling/clipmark:<version>` and `:latest`. Wait for it to go green.

Consumers should pin a tag, never `main`: Compose can build straight from
`https://github.com/srizzling/clipmark.git#vX.Y.Z`, or pull the GHCR image.

## Deploying to the homelab

The homelab runs clipmark as the `notes` service and is configured entirely from
its own repo at `~/development/personal/homelab`, which has its own `CLAUDE.md`.
Nothing here deploys anything; a release only becomes live when that repo moves.

1. Release here first (above). The homelab builds from the git tag, so an untagged
   commit cannot be deployed.
2. In the homelab repo, change the tag in the `notes` service's `build.context`
   in `docker-compose.yml`, stage, commit with the fish helpers (they do not
   `git add`; subject 32 chars max), and `git push forgejo main`. A root timer
   builds and restarts the service within a couple of minutes and rolls back if
   more monitor checks fail afterwards than before.
3. Verify meaning, not liveness: `curl <site>/healthz` must report the new
   `version`; the homelab probe's `notes` check must be ok; open a note and copy
   it. If the deploy rolled back, `/var/log/homelab-deploy.log` on the host says
   why, and the probe check's `problems` field names the marker that went missing.

The publish token is `CLIPMARK_TOKEN` in the container, set from the homelab's
host `.env`. Local tooling reads its copy from `~/.config/clipmark/env`
(`CLIPMARK_URL`, `CLIPMARK_TOKEN`), which is also what the global
`notes-publish` Claude skill in `~/.claude/skills/notes-publish/` uses.

## Commits

Fish helpers (`gfeat`, `gfix`, `gdocs`, `gchore`), scope is the area
(`render`, `store`, `api`, `links`, `ci`). Stage first. Say why in the body.
