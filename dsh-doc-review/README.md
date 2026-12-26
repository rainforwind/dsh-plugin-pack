# dsh-doc-review

DSH WebUI entry for the zyagent rich-document review system.

This directory is the plugin project inside the `dsh-plugin-pack` collection.
The review server, notes JSON, review HTML and design documents stay in the
zyagent repository; this bundle only adds the DSH WebUI entry and its
authenticated Host proxy.

A global sidebar entry (`文档 Review`) opens a native DSH main-panel page. The
page lists `docs/architecture/review/*.html`, renders the chosen document, and
lets a reviewer select text to create an anchored note. Notes can be filtered,
jumped to, resolved/reopened, and deleted. Saving a note wakes the DSH session
that is currently retained by the main view.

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
| GET | `/docs` | review document list + counts, plus a `standaloneUrl` per row |
| GET | `/docs/<slug>` | one review's notes (`/api/reviews/<slug>`) |
| GET | `/docs/<slug>/document` | rendered fragment: scoped CSS + HTML + `reviewable` |
| POST | `/docs/<slug>/notes` | body = note fields + optional `sessionId`; saves and wakes that session |
| POST | `/docs/<slug>/notes/<id>/status` | `{status:'open'|'resolved'}` |
| DELETE | `/docs/<slug>/notes/<id>` | delete a note |
| GET | `/inbox?status=open` | all notes for agents/UI |

`POST .../notes` forwards only the note fields and sets `notify:false` on the
standalone server. That prevents the process-wide `DOC_REVIEW_SESSION_ID`
configured when the standalone server started from notifying whichever session
it was tied to. The Host plugin then calls `agent.followup(createFollowupMessage(...))`
with the Client's current `sessionId`; the message is a full DSH UserMessage
with `id`, `role: 'user'`, `content`, and `source`.

If no session is currently shown, or it is no longer live, the note is still
saved and the response says why notification did not happen. Nothing is lost;
the CLI inbox remains the fallback.

## Session context

The Client reads the session shown in the main view from the standard
`useSessions` selector slot prop:

```js
Object.values(state.byId).find(row => (row.retainedBy.mainView ?? 0) > 0)?.id
```

It does not use `DOC_REVIEW_SESSION_ID` or any fixed environment target. The
header shows which session (by title) would be notified, or `无当前会话 · 仅保存`
when none is selected.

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

## Config

`cordis.patch.yml` carries the defaults; override them in the profile patch or
the plugin's row config.

| Key | Default | Meaning |
|---|---|---|
| `reviewServerUrl` | `http://100.64.0.1:12627` | standalone review server the Host calls |
| `repoRoot` | `/Users/zhou/workspace/zyagent` | zyagent checkout mentioned in the followup text |

Without a `config` block the same defaults apply in code.

## Verification

- `node --test test/*.test.mjs` — model, CSS scoping, and host-route tests
  against a stub review server (no writes to `docs/reviews`).
- The tests are self-contained: `test/fixtures/` holds a snapshot of the
  reviewed HTML and the now-disabled legacy notify handler used by the
  claim-suppression test, so no sibling checkout is needed to run them.
- At a 390×844 CSS px viewport (Chrome DevTools device mode, DPR 2, signed in
  through `dsh-lan-proxy`), the mobile sidebar drawer opens Document review as
  a single-column panel with its notes bottom sheet, selection toolbar, and
  compose sheet. `innerWidth = clientWidth = scrollWidth = 390` (no horizontal
  overflow). A physical phone / iOS Safari and touch gestures were not tested.
- Live: add this bundle to the `desktop` profile, reload the plugin, then
  check `cordis_inspect` Slots for `doc-review` in `sidebar.panellist` and
  `main`. The authenticated API answers 401/503 without a DSH Peer; the page
  calls it with the browser's DSH cookie.
- A note created through the panel writes via `server.py`, returns
  `notify.queued=true` when the current session is live, and the followup
  UserMessage includes `role: 'user'` and a fresh `id`.
