# dsh-doc-review

DSH WebUI entry for the zyagent rich-document review system.

This directory is the plugin project inside the `dsh-plugin-pack` collection.
The review server, notes JSON, review HTML and design documents stay in the
zyagent repository; this bundle only adds the DSH WebUI entry and its
authenticated Host proxy.

A global sidebar entry (`文档 Review`) opens a native DSH main-panel page. The
page first has a **Review Center** (project cards with document / open-note
counts); choosing a project restricts the Document select to that project's
`docs/architecture/review/*.html`. The active project and document are always
visible in the top bar (`All projects` / `Project` / `Document`). Each project
remembers its last document in localStorage, and switching a project clears old
selection / compose / notes state so notes cannot cross projects. Notes can be
filtered, jumped to, resolved/reopened, and deleted. Saving a note wakes the DSH
session that is currently retained by the main view.

The same Workbench also has a **Task tree** inner view (shares the project
selector and the same Host/auth prefix; see below).

This is the primary review entry, including through `dsh-lan-proxy` on a
phone. The standalone `tools/doc_review/server.py` page stays available for
development and as a fallback.

## How it fits together

```text
DSH WebUI (Client)
  sidebar.panellist + main @ key "doc-review"
  fetch /zyagent-doc-review/api/...            (same-origin, auth: required)
        │
        ▼
dsh-doc-review Host plugin (this bundle)
  ├─ GET  docs / review / document             → standalone review server HTTP API
  ├─ POST note ──► review server writes notes JSON   (single writer)
  │                 then agent.followup(UserMessage) for the current session
  ├─ POST note status / DELETE note            → review server HTTP API
  └─ never opens docs/reviews/*.json itself
        │
        ▼
tools/doc_review/server.py @ 100.64.0.1:12627
  docs/reviews/<slug>.json
```

The standalone server is the only writer of `docs/reviews/*.json`, so its
in-process `_LOCK` still serializes every update. The Host plugin proxies to
it with HTTP rather than editing the files.

### DSH 0.4 startup ordering

DSH 0.4 can compose and apply user bundles before the Web carrier exists. The
Host entry therefore declares `export const inject = ['webServer', 'tools',
'skills']`; Cordis defers `apply` until all three services are available. Do
not replace this with an immediate `ctx.get('webServer')` early return: before
0.4 that check normally passed, but on 0.4 it could run first and return,
silently skipping the tools, the `doc-review` skill and the HTTP route (the UI
then shows `Could not load documents: HTTP 404` while the bundle row still
looks active). The `inject` list is covered by a host test.

The two standalone `tools/doc_review/server.py` processes are independent of
DSH. Servers started from the Workbench are detached and normally keep running
across a DSH restart; after a reboot or an externally killed process, use the
Services dialog (below) to check status and start them again. If the panel
loads but shows `fetch failed` with `0 docs`, the dialog shows which server is
down. A manual start from the zyagent checkout still works and is recognized:

```sh
python3 -B tools/doc_review/server.py --host 100.64.0.1 --port 12627
python3 -B tools/doc_review/server.py --host 100.64.0.1 --port 12628 \
  --root /Users/zhou/workspace/dsh-plugin-pack
```

### Server process control

The Workbench header has a `Services n/m` button (zh `服务 n/m`) with a status
dot. It opens a per-project dialog listing each review server's URL, PID and
state (`Running` / `Stopped` / `Unavailable`) with Start/Stop buttons. The
badge is also polled every 8 seconds, so the dialog and dot reflect servers
started or stopped outside the open dialog. The dialog is a bottom sheet on
narrow screens.

- **Start** runs `python3 <script> --host <reviewServerUrl host> --port
  <reviewServerUrl port> --root <repoRoot>` with `DOC_REVIEW_NOTIFY_URL` and
  `DOC_REVIEW_SESSION_ID` removed from the inherited environment. The child is
  detached (own process group), its stdout/stderr go to a per-project log, and
  Start waits up to 8s for `GET /api/reviews` to answer with a `docs` array.
  A server already answering is treated as running; a leftover process that is
  alive but not answering must be stopped first.
- **Status** is `running` when `GET /api/reviews` returns a valid docs payload,
  `stopped` when the connection is refused, and `error` for an HTTP error,
  timeout, or an alive process that is not serving. The probe timeout is 1.5s.
- **Stop** uses the recorded PID when available; for a server started outside
  the plugin it discovers the listening PID with `lsof` (or `ss` on Linux) and
  only accepts a command line that names `doc_review/server.py` (or the
  configured script) and the configured `--port`. It sends SIGTERM, escalates
  to SIGKILL after 3s, waits for the process to exit, removes the PID file and
  verifies that the port stops answering. If no process can be identified,
  Stop is disabled instead of killing an unknown listener.
- The PID/endpoint metadata is stored per project as
  `~/.dsh/doc-review-servers/<projectId>.json` (mode 0600) and logs are in
  `~/.dsh/doc-review-servers/logs/<projectId>.log`; override the directory with
  `serverStateDir`. A later Host instance re-validates the PID and its command
  line before treating the process as managed.

## Task tree view

`Documents` and `Task tree` are two internal views of this one bundle. The task
tree shares only the project selector / auth shell with doc review — task nodes
are not review documents and their feedback notes are stored separately from
`docs/reviews`.

- `GET /projects/<pid>/plan/tree` reads `<repoRoot>/docs/plan-tree/tree.json`
  and returns `{nodes, roots, order, logCount}`; a project without a tree gets
  `200 {ok:true, available:false}` (shown as an empty state).
- `GET /projects/<pid>/plan/node/<nodeId>` looks the node up in `tree.json` and
  reads its `source` (`plan/nodes/<id>.md`) only after checking that the
  resolved path stays inside `repoRoot`. An escaping source is rejected with
  `400 invalid-plan-node-path`. The response also carries the parsed
  frontmatter and an `etag` (SHA-256 prefix of the node file).
- Client: search over id/title/status/summary, kind filters, collapsible tree
  (roots expanded initially), node detail with Markdown, status/kind chips,
  source path, evidence links and child-node links. The node detail has
  **Edit node** (only state/status/cleanup/reviewed), **Feedback** (notes kept
  under `plan/feedback/<nodeId>.json`, written only by the standalone review
  server) and **Regenerate** (explicit gen.py refresh). Saving feedback can
  notify the current session; the compose checkbox saves without notification.
- **State colors.** Every left-tree row carries a colored 8px dot and a 3px
  inset stripe (plus a kind tooltip) matching the seven state categories.
  Defaults follow `plan/README.md`: `done #22c55e`, `active #3b82f6`,
  `confirmed #06b6d4`, `partial #a855f7`, `open #f59e0b`, `paused #9ca3af`,
  `other #f97316`; unknown kinds fall back to `other`. The toolbar **Colors**
  button opens a dialog with one color picker per state plus its hex code and
  **Reset defaults**. Changes apply immediately and persist per browser in
  `localStorage['zyagent.docReview.planKindColors']`; they never touch plan
  files. The toolbar **state-filter chips use the same fills**: each kind chip
  is filled with its state color, and its text automatically switches between
  black and white by choosing whichever has the higher WCAG contrast ratio
  against that fill (relative-luminance threshold; custom dark colors get white
  ink, light colors get black). The selected kind chip is marked by a 2px inset
  ring in its own ink color plus bold text; `All` stays neutral. Each chip's
  title shows `label · #hex`. The Colors button shares the search/count row on
  ≤700px so the mobile toolbar stays 81px tall.
- At container width ≤700px the task tree is a master–detail flow instead of
  stacking both panes: the list view shows the compact toolbar plus the full
  tree; tapping a node switches to the detail view, which hides the toolbar and
  tree and fills the panel except for a 40px `← Task tree` back bar. The active
  Task tree view tab also returns to the list. On wider screens both panes stay
  visible as before.
- A task-tree link to `docs/architecture/review/<slug>-review.html` becomes an
  `Open in Document review` action that switches to the Documents view and
  opens that slug if it belongs to the current project.
- Structured writes (`POST /projects/<pid>/plan/node/<nodeId>`) require the
  project's `tools/plan-tree/write.py` and `gen.py` (zyagent has both; a
  project without them answers `409 plan-write-unavailable`). Only
  `state`/`status`/`cleanup`/`reviewed` are allowed; the caller must pass the
  node's current `etag`, the writer holds a filesystem lock, edits front matter
  atomically, runs `gen.py` and `gen.py --check`, and restores the node plus all
  generated outputs if anything fails. The body, `id` and `parent` are never
  edited, and nothing is committed to git. `POST .../plan/regenerate` is the
  explicit refresh action for stale generated views.
- Source of truth stays `plan/nodes/*.md` + generated
  `docs/plan-tree/tree.json`; feedback notes are separate files under
  `plan/feedback/` and are not part of the generated tree.

## Authenticated routes

All routes live under the authenticated prefix `/zyagent-doc-review/api` and
are registered with `auth: 'required'` (the web server default). The old
anonymous `/zyagent-doc-review/notify` route came from the original notify-only
bundle; after the standalone server was restarted with `notify:false` on
2026-12-26 that bundle was disabled, so the legacy route now returns 404. The
restarted server also runs without the old `DOC_REVIEW_NOTIFY_URL` /
`DOC_REVIEW_SESSION_ID` environment, so standalone saves no longer notify.

| Method | Path | Purpose |
|---|---|---|
| GET | `/projects` | every configured project with its docs, `open`/`total` counts, and per-project `error` if that review server is down |
| GET | `/servers` | every project's review server `{state, pid, managed, startable, stoppable, detail, script, log, …}` |
| GET | `/projects/<pid>/server` | one project's review server status |
| POST | `/projects/<pid>/server/start` | detached-start the configured `server.py` from `reviewServerUrl` host/port + `repoRoot`; waits for readiness; 409/502/504 errors |
| POST | `/projects/<pid>/server/stop` | SIGTERM → SIGKILL the recorded or discovered listener PID, then verify it stopped |
| GET | `/projects/<pid>/docs` | that project's review document list + counts + `standaloneUrl` |
| GET | `/projects/<pid>/docs/<slug>` | one review's notes (`/api/reviews/<slug>` on that project's server) |
| GET | `/projects/<pid>/docs/<slug>/document` | rendered fragment: scoped CSS + HTML + `reviewable` |
| POST | `/projects/<pid>/docs/_preflight` | validate candidate `{slug, html}`: reviewable text, title, script/handler counts, slug availability; no write |
| POST | `/projects/<pid>/docs/_add` | re-validate then write `<slug>-review.html` (≤2 MiB, `wx` no-overwrite, 409 on slug conflict) |
| GET | `/projects/<pid>/docs/_project-files` | list `.html` candidates under project `docs/` (excludes the review dir, visual-check, >2 MiB); path + bytes |
| POST | `/projects/<pid>/docs/_project-file` | `{path}` → safe-read one project HTML candidate (repoRoot-relative, ≤2 MiB) into the dialog |
| POST | `/projects/<pid>/docs/<slug>/_rename` | `{slug}`: rename the HTML and migrate notes JSON/dest slug; 409 on conflict |
| POST | `/projects/<pid>/docs/<slug>/_replace` | preflight in replace mode then atomically replace the HTML; notes stay (anchors may become stale) |
| DELETE | `/projects/<pid>/docs/<slug>` | delete the HTML and its notes JSON (server lock) |
| POST | `/projects/<pid>/docs/<slug>/notes` | note fields + optional `sessionId`; saves and wakes that session |
| POST | `/projects/<pid>/docs/<slug>/notes/<id>/status` | `{status:'open'|'resolved'}` |
| DELETE | `/projects/<pid>/docs/<slug>/notes/<id>` | delete a note |
| GET | `/projects/<pid>/inbox?status=open` | that project's notes for agents/UI |
| GET | `/projects/<pid>/plan/tree` | task-tree JSON + `logCount`, or `{available:false}` when missing |
| GET | `/projects/<pid>/plan/node/<nodeId>` | node metadata, parsed `frontmatter`, `etag`, and its `plan/nodes/<id>.md` markdown (path checked) |
| POST | `/projects/<pid>/plan/node/<nodeId>` | guarded structured write `{etag, state?, status?, cleanup?, reviewed?}`; runs `gen.py` + `--check`, returns fresh node/frontmatter/etag plus `changed` / `generated`; 409 on etag conflict |
| POST | `/projects/<pid>/plan/regenerate` | explicit guarded `gen.py` refresh; returns changed generated paths; no source edits |
| GET | `/projects/<pid>/plan/feedback?status=open` | all task-node feedback notes for the project (`status` open/resolved/all) |
| GET | `/projects/<pid>/plan/node/<nodeId>/feedback?status=all` | one node's feedback notes |
| POST | `/projects/<pid>/plan/node/<nodeId>/feedback` | `{text, sessionId?}`: saves a feedback note via the review server (`notify:false`), then notifies that DSH session and returns `notify` |
| POST | `/projects/<pid>/plan/node/<nodeId>/feedback/<noteId>/status` | `{status:'open'|'resolved'}` for a feedback note (does not change task state) |
| DELETE | `/projects/<pid>/plan/node/<nodeId>/feedback/<noteId>` | delete a feedback note |

The old `/docs...` and `/inbox` routes remain as aliases for the first project
(the legacy single-project config called it `zyagent`). An unknown project id
answers `404 unknown-project` before any upstream request is made.

`POST .../notes` forwards only the note fields and sets `notify:false` on the
standalone server. That prevents the process-wide `DOC_REVIEW_SESSION_ID`
configured when the standalone server started from notifying whichever session
it was tied to. The Host plugin then calls `agent.followup(createFollowupMessage(...))`
with the Client's current `sessionId`; the message is a full DSH UserMessage
with `id`, `role: 'user'`, `content`, and `source`.

If no session is currently shown, or it is no longer live, the note is still
saved and the response says why notification did not happen. Nothing is lost;
the authenticated project `inbox` route remains available for non-DSH callers
(the repository CLI is an optional fallback, no longer the path the followup
instructs an agent to use).

## Agent surface

Enabling this bundle registers fifteen Host tools in every agent's tool list and
two runtime skills in every session's skill catalog. A session therefore learns
the capabilities and their tool names without a shell, CLI, environment
variable or per-session setup.

| Tool | Purpose |
|---|---|
| `doc_review_list` | list notes (default `status: open`); optional `project`, `doc`, `status`, `limit`, `offset`; also returns project/document counts and truncated excerpts |
| `doc_review_get` | full note quote, text, anchor offsets, prefix/suffix, status and document metadata |
| `doc_review_read_document` | read the annotatable article text (same text map as anchors), path, total size and paging info |
| `doc_review_create` | create an anchored open note from `doc`, `quote`, `text` (optional `occurrence`); the Host locates the quote and computes `start/end/prefix/suffix` |
| `doc_review_set_status` | mark a note `resolved` or reopen it as `open` after handling it |
| `doc_review_delete` | permanently delete a note (use when asked to withdraw/remove it) |
| `plan_tree_list` | read-only list of a project's task nodes: id, parent, title, kind, status, clipped summary, children and source; optional `project`, `kind`, `query` |
| `plan_tree_get` | read-only node metadata, frontmatter, `etag` and full Markdown by `nodeId`, with optional `project` |
| `plan_feedback_list` | list node feedback notes (default `status: open`); optional `project`, `nodeId`, `status`; text preview is clipped to 600 chars |
| `plan_feedback_get` | full feedback note by `noteId`, with optional `project` / `nodeId` |
| `plan_feedback_create` | create an open feedback note from `nodeId` + `text`; does not change task status and does not notify a session |
| `plan_feedback_set_status` | mark feedback `resolved` or reopen it; does not change task state |
| `plan_feedback_delete` | permanently delete a feedback note |
| `plan_tree_update` | guarded change of only `state`/`status`/`cleanup`/`reviewed`; requires `nodeId` + current `etag`; runs `gen.py` under a lock with rollback |
| `plan_tree_regenerate` | explicit guarded `gen.py` refresh after manual plan edits; returns changed generated paths |

The `doc-review` skill supplies the workflow: list → get → change the source
document → verify → set status (and read_document → create for leaving feedback,
delete only when asked). Tool results truncate list excerpts on purpose and say
when to call `doc_review_get`.

The `plan-tree` skill covers the task tree, its feedback notes and guarded
updates: `plan_tree_list` first (optionally filtered by `kind` or `query`), then
`plan_tree_get` for the full Markdown and `etag`. Feedback notes use
`plan_feedback_*` and are stored separately under `plan/feedback/<nodeId>.json`
by the standalone review server — they never change plan Markdown or task
status. `plan_tree_update` accepts only state/status/cleanup/reviewed, requires
the etag from `plan_tree_get`, and runs the guarded writer (`write.py` + lock +
atomic node write + gen.py + `--check` + rollback); it never edits the node
body, id or parent and never commits git. `plan_tree_regenerate` explicitly
refreshes generated views after manual plan edits. `project` is optional and
defaults to the first configured project (`zyagent`). A project without a tree
returns `available:false` from the list and `plan-tree-missing` from get;
projects without `tools/plan-tree/write.py`/`gen.py` cannot be edited from the
plugin (`plan-write-unavailable`). Task-node status is unrelated to doc-review
note or feedback status.

The doc-review tools use this bundle's existing `projects` config and
review-server proxy (the same single-writer path as the UI); they never read or write
`docs/reviews/*.json` directly. `doc_review_create` takes a `quote` from
`doc_review_read_document` rather than offsets; if the quote repeats, pass
`occurrence` (1-based) or a longer quote. It creates an `open` note and does
not wake a session. `doc_review_delete` is permanent; it is for a withdrawal,
not the normal closure. A saved note's followup UserMessage names
`doc_review_get` / `doc_review_set_status` and does not require running a CLI.

## Adding a review document

The document list is **directory-discovered**, not a separate registry:

- Put an HTML file at `<repoRoot>/docs/architecture/review/*.html`. The file
  stem is the slug; a trailing `-review` is stripped
  (`ui-data-foundation-review.html` → `ui-data-foundation`). The resulting
  slug must match the Host's `^[A-Za-z0-9][A-Za-z0-9._-]{0,100}$` to open
  through the panel. Avoid duplicate slugs (`foo.html` and `foo-review.html`
  collide).
- `<title>` supplies the display title (the slug is the fallback). Files whose
  name contains `visual-check` are skipped. Each project has its own
  `repoRoot`, so documents are scoped to that project's directory.
- The page is annotatable when it contains `<article class="doc">…</article>`;
  anchor offsets are text-node offsets inside that article. Any other HTML is
  listed and readable, but cannot get new anchored notes.
- DSH does not run document scripts and strips inline event handlers, so the
  document must render from HTML/CSS; interactive page chrome is standalone-only.
- Discovery happens per request. Add the file, then click **Refresh** (or
  reload) to see it; no server restart or per-document flag is needed.

The Documents view also has an **Add document** dialog (also available from
mobile). Its source is either:

- **Project documents on this computer** — a list of host-side `.html`
  candidates under the project's `docs/` tree (`_project-files`). Picking one
  loads its HTML via `_project-file` and derives the slug from the filename;
  a project-relative path input can load a file not shown in that list. The
  review docs directory itself and visual-check files are not listed.
- **Upload from this phone** (the original file input) — or paste HTML into
  the source textarea.

`Check` calls `_preflight` and shows the title, article text length,
script/inline-handler counts, slug availability and warnings. `Add document`
calls `_add`, writes `docs/architecture/review/<slug>-review.html`, refreshes
`/projects` and auto-selects the new document. Adding still requires:

- HTML with a non-empty `<article class="doc">` body (`reviewable`), ≤2 MiB;
- a valid, unused slug; the preflight errors list invalid/duplicate slug;
- script-dependent docs are allowed only with a warning — scripts are still
  not executed in DSH, so their interactions remain standalone-only.

`_preflight` and `_add` are Host routes on the authenticated prefix. They write
no notes JSON and only create the one new HTML file; they never overwrite an
existing file.

**Document picker.** The Document control is a custom in-page picker, not a
native `<select>`: on narrow screens it opens an in-page sheet listing each
document's title, slug, open/total note counts and a “Current” marker. This
avoids Android Chrome's huge native option list for long Chinese titles.

**Compact mobile header.** At container width ≤700px the header hides the
kicker and subtitle, puts the 17px title and the Documents/Task tree tabs on
one line, and reduces header/control gaps. The Refresh button sits next to the
Document picker row (it moved in the DOM for every viewport); docs controls
fit in three rows instead of four. Measured 390×844: header 159px (top 48,
bottom 207), document body 637px, `innerWidth=clientWidth=scrollWidth=390`.
All project/document/notify/add/manage controls remain visible. Desktop layout
is unchanged.

**Do not notify from compose.** While composing a note, a visible
`Do not notify — save only` checkbox sits above Save. It toggles the same
per-project Notify state as the header (`NOTIFY_NONE`); its checked state
matches the header label and clearing it returns to Auto. The mobile compose
sheet is allowed to use 90% of the panel and clips its overflow, keeping the
Save button within the visual viewport.

**Save shortcut.** In the note compose textarea, Command+Enter (Ctrl+Enter on
Windows/Linux) submits Save note; plain Enter still inserts a newline, and
keydown events during IME composition are ignored. The node feedback composer
in the Task tree uses the same shortcut for Save feedback. On fine pointers the
compose footer shows a `⌘/Ctrl + Enter` hint and the Save button carries a
title plus `aria-keyshortcuts="Meta+Enter Control+Enter"`; the hint is hidden on
coarse pointers.

### Managing an existing document

The Documents view has a **Manage document** dialog for the current slug:

- **Rename** — enter a new slug. `_rename` proxies the review server's locked
  `rename_document`: it moves `<old>-review.html` to `<new>-review.html`,
  moves the notes JSON to `<new>.json` and updates its `doc` field. Existing
  slug conflict → 409; after success `/projects` reloads and auto-selects the
  new slug. The slug naming style is preserved (`foo.html` stays `foo.html`,
  `foo-review.html` stays `-review.html`).
- **Replace HTML** — choose/paste replacement HTML, run `Check replacement`
  (`_preflight` with `replace:true`), then `Replace document`. The server
  writes the same file via a temp file + replace. Notes JSON is preserved,
  so old anchors may become stale (the UI has quote fallback/orphan handling).
- **Delete document** — two-click confirm (button shows the slug + note
  count). `DELETE` removes the HTML and its notes JSON under the server lock.
  After deletion the Client reloads `/projects` and falls back to a remaining
  document. This is irreversible; normal completion is `Resolve`, not delete.

Both Host and server validate paths; the browser never edits repository files.
The standalone review server exposes the same operations at
`/api/reviews/<slug>/rename`, `/api/reviews/<slug>/replace` and
`DELETE /api/reviews/<slug>`.

## Session context

The Client reads the session shown in the main view from the standard
`useSessions` selector slot prop:

```js
Object.values(state.byId).find(row => (row.retainedBy.mainView ?? 0) > 0)?.id
```

It does not use `DOC_REVIEW_SESSION_ID` or any fixed environment target.
The header **Notify** select says where a saved note will wake:

- `Auto — <title>` (default) follows that current main-view session; with no
  current session it reads `Auto — no current session`.
- any other non-blank, non-subagent session (ordered current first, then most
  recently updated) can be chosen explicitly;
- `Do not notify (save only)` sends no session id; the note still saves and
  the toast says notifications are off for this project.

Session choices live in a custom **Notify** popover (a native `<select>` cannot
collapse or page). They are grouped by workspace project (the basename of the
session `cwd`). Every group starts **collapsed** and its header shows the name
plus session count. Expanding one shows six sessions (sorted by `updatedAt`
descending), with a `Show more (N left)` button that loads six more until the
group is exhausted. The current session's group comes first; the other groups
follow by their newest session. Sessions without a `cwd` go under `No project`
/ `未分组`. Escape or clicking outside closes the popover; reopening starts
collapsed again.

The choice is remembered per project in
`localStorage['zyagent.docReview.notifyByProject']` (absent = Auto). Choosing
Auto again removes the override. On save, the Host receives the explicit
`sessionId` for Auto/an explicit target, so the `Notified current session` /
`Not notified` badge and toast describe the effective target rather than a
global fixed session.

## Document rendering

The Host fetches the standalone review page (`GET /review/<slug>`), extracts
its body and stylesheet, removes injected annotator assets and scripts, and
scopes the stylesheet under `.zyr-doc-scope`. The Client renders that fragment
with React's `dangerouslySetInnerHTML` inside a normal DSH panel.

- No iframe: the panel keeps DSH theme tokens, light/dark switching, and
  locale.
- The reviewed article DOM is left unchanged, so the `start/end` text offsets
  match notes written by the standalone annotator.
- The review packet's color tokens are remapped to `--dsw-alias-*` tokens and
  its `prefers-color-scheme` block is dropped, so the document follows DSH's
  theme rather than the OS preference.
- Old/other review pages keep their authored layout. They have no
  `article.doc`, so new notes cannot be anchored there; existing notes still
  list and the page points to the standalone entry.
- Page scripts are not executed in the DSH panel. Interactive artifacts
  (e.g. the architecture diagram toolbar) remain standalone features.

The anchor logic is the same protocol as `tools/doc_review/annotator.js`:
quote + absolute text offsets (plus prefix/suffix), a quote fallback when
document text shifts, CSS Custom Highlight API for highlights, and range
jump-to-note.

## Responsive layout

The panel uses a container query at 1080px (wide enough that the reader keeps
the document's own 236px table of contents next to usable prose): a two-column
reader + notes panel on wide screens, and a bottom-sheet notes list with a
floating `批注 N` button on narrow screens. All chrome uses DSH theme tokens and the sidebar label and
page strings are registered through the Client locale service (`zh` / `en`).
For the task tree, the ≤700px query makes the toolbar filters a single
horizontally scrollable row (search + node/log counts share the first row) and
switches the tree/detail panes as described above, so the node Markdown gets
the full body height instead of sharing it with a 38vh tree.

## Config

`cordis.patch.yml` carries the defaults; override them in the profile patch or
the plugin's row config.

| Key | Default | Meaning |
|---|---|---|
| `projects` | `zyagent` at `12627`, `dsh-plugin-pack` at `12628` | list of `{id, label, reviewServerUrl, repoRoot, server?}`; ids must match `[A-Za-z0-9][A-Za-z0-9_-]{0,31}` and stay unique |
| `server` (per project or top-level fallback) | `{script: '<repoRoot>/tools/doc_review/server.py', python: 'python3', args: []}` | process-control config for that review server; relative `script` resolves against `repoRoot`, `--host`/`--port` come from `reviewServerUrl`, `--root` is `repoRoot`; `args` is prepended |
| `serverStateDir` | `~/.dsh/doc-review-servers` | PID metadata and per-project server logs written by Start |
| `reviewServerUrl` | `http://100.64.0.1:12627` | legacy single-project fallback; also fills a project entry that omits this field |
| `repoRoot` | `/Users/zhou/workspace/zyagent` | legacy fallback; the tools use the same project config, and the followup text names the repo path |

Without a `config` block the code falls back to the same single `zyagent`
project. `cordis.patch.yml` is the multi-project default: one review server per
project (`server.py --root <repoRoot> --port <port>`) is enough for v1; a
project whose server is down only shows its own error card in the Review Center.

## Verification

- `node --test test/*.test.mjs` — model, CSS scoping, and host-route tests
  against a stub review server (no writes to `docs/reviews`).
- Multi-project coverage: `normalizeProjects` validation / legacy fallback,
  `/projects` summaries (including one dead server not failing the others),
  project-scoped doc routes / unknown-project 404, and the project-labelled
  followup text pointing at `doc_review_get` / `doc_review_set_status`.
- Task-tree coverage: project plan tree/node reads from a temp project root,
  missing tree → `available:false`, unknown node 404, and source-path traversal
  rejection.
- Agent-surface coverage: the six tools register with schemas/descriptions;
  list filters, pagination and excerpt clipping; get returns the full anchor
  context; set_status posts through the review server; the Host text map
  mirrors article text/entities/whitespace and resolves repeated quotes;
  read_document pages the article text; create posts an anchored open note
  with `notify:false`; delete sends DELETE; the `doc-review` skill registers
  with tool instructions. Add-document coverage: preflight counts/warnings,
  successful write to a temp repo root, slug conflict 409 and non-reviewable/
  traversal rejection. Document-management coverage: `_rename`/`_replace`/
  `delete` proxy payloads, preflight replace mode, invalid slug and
  doc-not-found. Project-file candidates: host-side .html scan/filter, safe
  readback, traversal and missing-file rejection. Server-control coverage:
  `/servers` status, start (detached process with the configured script and
  `--root`), idempotent start, stop (process gone, port released, PID file
  removed), and stopping a server started outside the plugin through listener
  PID discovery. Plan agent-surface coverage: tool/skill registration, list
  order and summary clipping, kind/query filters, unknown project/invalid
  kind, missing tree (`available:false` / `plan-tree-missing`), full node
  Markdown, unknown node, escaping source path, and an unchanged tree file
  after read-only calls. Plan feedback/write coverage: feedback route create
  notifies with a plan followup, list/get/create/set_status/delete tools and
  route; write route requires etag and rejects unknown fields, maps conflict
  `currentEtag`, and reports regeneration. The Host entry exports the
  `webServer` / `tools` / `skills` service dependencies. Total: 38 tests.
- `python3 -m unittest discover -s tools/doc_review -p "test_server.py"` in
  zyagent — 5 tests for server-side `rename_document` notes migration,
  replace-preserving notes, slug conflict and delete removing notes, plus plan
  feedback add/status/delete/inbox and validation.
- `cd tools/plan-tree && python3 -B -m unittest test_write` in zyagent — 4
  tests for the guarded writer: whitelisted fields + regeneration, etag
  conflict and invalid patch/no-op, generation failure rollback, and explicit
  regenerate.
- The tests are self-contained: `test/fixtures/` holds a snapshot of the
  reviewed HTML and the now-disabled legacy notify handler used by the
  claim-suppression test, so no sibling checkout is needed to run them.
- At a 390×844 CSS px viewport (Chrome DevTools device mode, DPR 2, signed in
  through `dsh-lan-proxy`), the mobile sidebar drawer opens Document review as
  a single-column panel with its notes bottom sheet, selection toolbar, and
  compose sheet. `innerWidth = clientWidth = scrollWidth = 390` (no horizontal
  overflow). Android Chrome was run on a physical phone (it surfaced the 4
  issues fixed below); the fixes were re-run at 390×844. iOS Safari is not
  tested.
- Live: add this bundle to the `desktop` profile, reload the plugin, then
  check `cordis_inspect` Slots for `doc-review` in `sidebar.panellist` and
  `main`. The authenticated API answers 401/503 without a DSH Peer; the page
  calls it with the browser's DSH cookie.
- Live multi-project: switch Project between `zyagent` (4 docs) and
  `dsh-plugin-pack` (the TODO document), use the Review Center cards, verify
  each project restores its own last document, then save a note on the
  dsh-plugin-pack TODO and delete it again. Both 1454px and 390×844 views pass.
- Live task tree: on zyagent, Task tree shows 40 nodes / 707 log entries; P0
  detail (Markdown + links + children), P1 expand and select, search P3.4.7
  (ancestors forced open), Done kind filter, and the P3.4.7 link
  `Open in Document review` → ui-data-foundation all work. dsh-plugin-pack
  shows the task-tree empty state. At 390×844 the task-tree JS view reports
  `innerWidth = clientWidth = scrollWidth = 390`. In list mode the header is
  83px, the toolbar 81px (search + 40 nodes / 711 log entries on row 1, the
  filter chips scrolling horizontally on row 2) and the tree gets the remaining
  632px; the detail pane is `display:none`. Tapping `P0 WASM-based agent 软件`
  hides the toolbar and tree (`0×0`), shows a 40px `← 任务树` bar and gives the
  detail pane 673px (y=171→844); `← 任务树` and the active `任务树` tab both
  return to the list. On the desktop DSH window (panel 999px) the search field,
  tree rows and node heading all remain visible and the back bar is absent.
- Live agent surface: after a plugin reload the session tool list contained
  `doc_review_list/get/read_document/create/set_status/delete` and the skill
  catalog listed `doc-review`; loading the skill returned its instructions.
  `doc_review_list` returned the two zyagent notes; `doc_review_get` returned
  the full anchor context; temporarily reopening then re-resolving one note
  through `doc_review_set_status` worked. `doc_review_read_document` returned
  the 17160-char article; `doc_review_create` created `n-403f629127` at
  start 975, end 993; the UI Jump highlighted exactly the quoted sentence;
  `doc_review_delete` removed it and the UI poll dropped back to 2 notes
  (timestamp-only JSON change restored).
- Live plan-tree agent surface (2026-12-27): after the plugin reload the
  session exposed `plan_tree_list` / `plan_tree_get` and the skill catalog
  listed `plan-tree`; loading it returned the read-only workflow.
  `plan_tree_list({project:'zyagent', query:'P3.4.8'})` returned 40 nodes with
  1 match and the log count; `plan_tree_get({project:'zyagent', nodeId:'P3.4.8'})`
  returned the node metadata and full Markdown;
  `plan_tree_list({project:'dsh-plugin-pack'})` returned
  `available:false` (no docs/plan-tree/tree.json). No plan file was written and
  `gen.py` was not run.
- Live plan feedback (2026-12-27): authenticated Host routes created a feedback
  note on `P3.4.8`, listed it, resolved it and deleted it;
  `plan_feedback_create/list/get/set_status/delete` also ran in-session, with
  agent-created feedback reporting "No session notification was sent." Test
  notes and the temporary `plan/feedback/` directory were removed afterward.
- Live guarded plan write (2026-12-27): `GET /plan/node/P3.4.8` returned
  frontmatter + etag; `plan_tree_update` (tool and `POST /plan/node` route)
  changed the status, regenerated `plan/index.md`, `docs/plan-tree/tree.json`
  and `WORK-PLAN.md`, rejected a stale etag with `currentEtag`, and restored the
  original status using the new etag; `plan_tree_regenerate` reported
  `already up to date`. The plan data ended with an empty diff and
  `gen.py --check` passed (40 nodes, 713 log entries).
- Headless Chrome UI pass (2026-12-27, desktop 1454 and 390×844 through the LAN
  proxy; macOS was locked so CUA was not used): Task tree node detail exposes
  Edit node / Feedback / Regenerate. Feedback panel saved with "Do not notify"
  → toast `Feedback saved (not notified)`, button `Feedback 1/1`, note listed
  and resolved → filter empty. Edit node modal prefilled state/status/cleanup/
  reviewed, saved a temporary P0 status → toast
  `Node updated and task tree regenerated: P0` and closed; Regenerate showed
  `Task tree is already up to date` after the tool restored the node. At
  390×844 `innerWidth = clientWidth = scrollWidth = 390`; detail 641px, the
  feedback panel 353×396, and the edit bottom sheet 390×461 with fields and
  buttons inside the viewport. Found and fixed a mobile bug where tapping the
  already-selected first node kept `Loading node…`.
- Save-shortcut live pass (2026-12-27, headless Chrome): selected text → Add
  note → typed a draft → muted notify → dispatched `Meta+Enter`: compose closed
  and toast `Note saved — notifications off for this project` appeared, Notes
  went 12 → 13; the test note was then deleted and the notes JSON timestamp
  restored. In the Task tree feedback composer, `Ctrl+Enter` saved
  (`Feedback saved (not notified)`, `Feedback 1/1`); that test feedback was
  deleted. Both composers had the hint, title and `aria-keyshortcuts`; plain
  Enter was not intercepted by the shortcut handler.
- Task-tree colors live pass (2026-12-27, headless Chrome 1454 + 390×844):
  default dots/stripes rendered `open` #f59e0b and `done` #22c55e for P0/P3 and
  P1/P2; the Colors dialog listed all seven defaults with color inputs. Setting
  Done to `#ff00aa` immediately changed P1's dot/stripe to `rgb(255,0,170)` and
  stored the full map in `localStorage['zyagent.docReview.planKindColors']`;
  after a page reload/navigation it persisted. `Reset defaults` restored
  `#22c55e` and all default values. At 390×844 the toolbar stayed 81px with
  search+count+Colors on one row and filters on the next; the color dialog was a
  390×494 bottom sheet with all seven rows and Reset/Close inside the viewport;
  `innerWidth = clientWidth = scrollWidth = 390`.
- Filter-chip contrast pass (2026-12-28, headless Chrome): default chips had
  `#22c55e/#3b82f6/#06b6d4/#a855f7/#f59e0b/#9ca3af` fills with automatically
  chosen black ink and `Done · #hex` titles; selecting Done gave
  `font-weight:700` and a 2px inset black ring. Changing Done to dark
  `#111827` switched the chip ink and selected ring to white; changing it to
  light `#fde68a` switched both back to black; Reset defaults restored
  `#22c55e`. `All` remained neutral. At 390×844 the toolbar stayed 81px,
  filters scrolled horizontally (358px client / 384px scroll width), and
  `innerWidth = clientWidth = scrollWidth = 390`.
- Live Add document (desktop 1454 and phone-width 390×844 through the Tailscale
  proxy `100.64.0.1:3082`): the dialog is a full-width bottom sheet (390×658),
  file input + File.text() auto-fills HTML and slug, preflight shows title/text
  count/script warning, add refreshes to the new doc and auto-selects it; the
  newly added document then supports selection → Add note → compose → save →
  delete. At 390, `innerWidth = clientWidth = scrollWidth = 390`; no horizontal
  overflow. Test files and notes were removed afterward.
- Live Manage document (desktop 1454 and 390×844 through the same Tailscale
  proxy): opened on a temp doc with 1 note → rename `manage-test-2026-12-27` to
  `manage-test-renamed-2026-12-27` (new slug auto-selected, Notes 1 still
  shown) → replace HTML (new title/body, Notes 1 still listed) → Delete
  two-click confirm → back to 4 docs / ui-data-foundation with toast. The
  390 run repeated rename → replace → delete for a `mobile-manage-test` doc;
  the Manage sheet was 390×776 with `innerWidth = clientWidth = scrollWidth =
  390`. All temporary HTML and notes JSON were removed.
- Live server control (2026-12-27): the two servers that were started outside
  the plugin (`12627` PID 28861, `12628` PID 28875) were shown as Running in
  the Servers dialog and stopped from it; Start then launched them detached
  under the plugin (new PIDs 32389 and 32200, parent DSH, own PGID, no notify
  env), and `12627` returned 4 docs while `12628` returned `todo`. The dialog
  showed the new PIDs as managed; PID files and logs were under
  `~/.dsh/doc-review-servers`. At 390×844 the header stayed 159px with body
  637px and `innerWidth = clientWidth = scrollWidth = 390`; the Services button
  shared the tabs row and the servers dialog was a 390×322 bottom sheet with
  both rows and Start/Stop buttons inside the viewport.
- Live 390 four-fix pass (Tailscale `100.64.0.1:3082`): Document is a custom
  in-page picker (4 rows with title/slug/open/total and Current marker), not a
  native select. Add document lists host project files via `_project-files`
  (includes a temp `docs/phone-source-test...html`); picking it loads HTML via
  `_project-file`, auto-fills the slug, runs preflight (87 chars) and after
  add becomes selected with 5 docs. Compose shows a visible
  `不通知 — 仅保存` checkbox; checking it changes the header Notify to
  `不通知（仅保存）` and the toast confirms notifications off. Measured compose
  sheet 425→844 (419 tall), Save button 744→776 inside `visualViewport` 844
  (`saveVisible=true`). Temp docs/notes removed; reload restored 4 docs,
  ui-data-foundation and Auto Notify.
- A note created through the panel writes via `server.py`, returns
  `notify.queued=true` when the current session is live, and the followup
  UserMessage includes `role: 'user'` and a fresh `id`.
