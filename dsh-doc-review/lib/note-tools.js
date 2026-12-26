/**
 * Agent-facing doc-review tools (no shell/CLI required).
 *
 * The tools call the same authenticated Host routes / review servers as the
 * WebUI. They never open docs/reviews/*.json directly. Their declaration is a
 * plain ToolDefinition-compatible object so the Host bundle needs no runtime
 * package import for @deepseek-ai/dsh-tools.
 */

import { articleText, locateQuote } from './document-text.js'

const STATUSES = ['open', 'resolved', 'all']

function isObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function readString(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function clip(value, max) {
  const text = String(value == null ? '' : value)
  return text.length > max ? text.slice(0, max) + '…' : text
}

function readLimit(value, fallback, max) {
  if (value === undefined || value === null) return fallback
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw new Error(`limit must be an integer between 1 and ${max}`)
  }
  return value
}

function readOffset(value) {
  if (value === undefined || value === null) return 0
  if (!Number.isInteger(value) || value < 0) throw new Error('offset must be a non-negative integer')
  return value
}

function selectProjects(projects, projectArg) {
  const wanted = readString(projectArg)
  if (wanted === '') return projects
  const project = projects.find((item) => item.id === wanted)
  if (!project) {
    throw new Error('unknown project "' + wanted + '"; available: ' + projects.map((item) => item.id).join(', '))
  }
  return [project]
}

function requireData(project, upstream, action) {
  if (upstream.data === undefined) {
    throw new Error(`${action} failed for ${project.id}: review server did not return JSON (HTTP ${upstream.status})`)
  }
  if (upstream.status < 200 || upstream.status >= 300 || upstream.data.ok === false) {
    const message = upstream.data.error || upstream.data.detail || ('HTTP ' + upstream.status)
    throw new Error(`${action} failed for ${project.id}: ${message}`)
  }
  return upstream.data
}

async function readInbox(project, fetchReview, status) {
  const upstream = await fetchReview(project.reviewServerUrl, '/api/reviews/inbox?status=' + encodeURIComponent(status))
  const data = requireData(project, upstream, 'read review inbox')
  return Array.isArray(data.notes) ? data.notes : []
}

async function readDocs(project, fetchReview) {
  const upstream = await fetchReview(project.reviewServerUrl, '/api/reviews')
  const data = requireData(project, upstream, 'read review documents')
  return Array.isArray(data.docs) ? data.docs : []
}

function previewNote(project, note, docTitle) {
  const quote = String(note.quote == null ? '' : note.quote)
  const text = String(note.text == null ? '' : note.text)
  return {
    id: note.id,
    project: project.id,
    doc: note.doc,
    docTitle: docTitle || note.doc,
    status: note.status,
    quote: clip(quote, 280),
    text: clip(text, 600),
    quoteLength: quote.length,
    textLength: text.length,
    truncated: quote.length > 280 || text.length > 600,
    created_at: note.created_at || '',
    updated_at: note.updated_at || '',
  }
}

function byNewest(left, right) {
  const leftKey = String(left.updated_at || left.created_at || '')
  const rightKey = String(right.updated_at || right.created_at || '')
  return rightKey.localeCompare(leftKey)
}

export function createDocReviewTools({ projects, fetchReview, standaloneUrl, prepareDocument }) {
  async function listNotes(args = {}) {
    const input = isObject(args) ? args : {}
    const status = input.status === undefined ? 'open' : input.status
    if (!STATUSES.includes(status)) throw new Error('status must be one of: ' + STATUSES.join(', '))
    const selected = selectProjects(projects, input.project)
    const docFilter = readString(input.doc)
    const limit = readLimit(input.limit, 20, 100)
    const offset = readOffset(input.offset)

    const rows = []
    const projectRows = []
    const errors = []
    for (const project of selected) {
      try {
        const docs = await readDocs(project, fetchReview)
        const docsByName = new Map(docs.map((doc) => [doc.slug, doc]))
        projectRows.push({
          id: project.id,
          label: project.label,
          docs: docs.map((doc) => ({
            slug: doc.slug,
            title: doc.title || doc.slug,
            notes: Number(doc.notes) || 0,
            open: Number(doc.open) || 0,
          })),
        })
        let notes
        try {
          notes = await readInbox(project, fetchReview, status)
        } catch (error) {
          errors.push({ project: project.id, error: String((error && error.message) || error) })
          continue
        }
        for (const note of notes) {
          const docSlug = String(note.doc || '')
          if (docFilter && docSlug !== docFilter) continue
          rows.push(previewNote(project, note, docsByName.get(docSlug)?.title))
        }
      } catch (error) {
        errors.push({ project: project.id, error: String((error && error.message) || error) })
      }
    }

    rows.sort(byNewest)
    const total = rows.length
    const notes = rows.slice(offset, offset + limit)
    return {
      ok: true,
      status,
      total,
      returned: notes.length,
      offset,
      limit,
      hasMore: offset + notes.length < total,
      notes,
      projects: projectRows,
      errors,
    }
  }

  async function findNoteForInput(input) {
    const noteId = readString(input.noteId)
    if (!noteId) throw new Error('noteId is required')
    const selected = selectProjects(projects, input.project)
    const docFilter = readString(input.doc)
    const hits = []
    const errors = []
    for (const project of selected) {
      try {
        const notes = await readInbox(project, fetchReview, 'all')
        for (const note of notes) {
          if (note.id === noteId && (!docFilter || note.doc === docFilter)) hits.push({ project, note })
        }
      } catch (error) {
        errors.push({ project: project.id, error: String((error && error.message) || error) })
      }
    }
    if (hits.length === 0) {
      throw new Error(`note not found: ${noteId}${errors.length ? ' (' + errors.map((e) => e.project + ': ' + e.error).join('; ') + ')' : ''}`)
    }
    if (hits.length > 1) {
      throw new Error('note id is ambiguous across projects; pass project: ' + hits.map((hit) => hit.project.id).join(', '))
    }
    return hits[0]
  }

  async function getNote(args = {}) {
    const input = isObject(args) ? args : {}
    const { project, note } = await findNoteForInput(input)
    let docTitle = note.doc
    try {
      const docs = await readDocs(project, fetchReview)
      const found = docs.find((doc) => doc.slug === note.doc)
      if (found && found.title) docTitle = found.title
    } catch {
      // The note itself is still readable if the document list is unavailable.
    }
    return {
      ok: true,
      project: project.id,
      projectLabel: project.label,
      doc: note.doc,
      docTitle,
      id: note.id,
      status: note.status,
      quote: note.quote || '',
      text: note.text || '',
      start: note.start,
      end: note.end,
      prefix: note.prefix || '',
      suffix: note.suffix || '',
      created_at: note.created_at || '',
      updated_at: note.updated_at || '',
      standaloneUrl: standaloneUrl ? standaloneUrl(project.reviewServerUrl, note.doc) : '',
    }
  }

  async function setNoteStatus(args = {}) {
    const input = isObject(args) ? args : {}
    const status = input.status
    if (status !== 'open' && status !== 'resolved') throw new Error('status must be open or resolved')
    const { project, note } = await findNoteForInput(input)
    const noteId = note.id
    const previous = note.status
    const upstream = await fetchReview(
      project.reviewServerUrl,
      '/api/reviews/' + encodeURIComponent(note.doc) + '/notes/' + encodeURIComponent(noteId) + '/status',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status }),
      },
    )
    const data = requireData(project, upstream, 'update note status')
    const saved = data.note && data.note.id ? data.note : { ...note, status }
    return {
      ok: true,
      project: project.id,
      projectLabel: project.label,
      doc: note.doc,
      id: noteId,
      previous,
      status: saved.status || status,
      updated_at: saved.updated_at || '',
    }
  }

  async function findDocumentForInput(input) {
    const slug = readString(input.doc)
    if (!slug) throw new Error('doc is required')
    const selected = selectProjects(projects, input.project)
    const hits = []
    const errors = []
    const available = []
    for (const project of selected) {
      try {
        const docs = await readDocs(project, fetchReview)
        for (const doc of docs) available.push(doc.slug)
        const meta = docs.find((doc) => doc.slug === slug)
        if (meta) hits.push({ project, meta })
      } catch (error) {
        errors.push({ project: project.id, error: String((error && error.message) || error) })
      }
    }
    if (hits.length === 0) {
      const suffix = errors.length ? ' (' + errors.map((e) => e.project + ': ' + e.error).join('; ') + ')' : ''
      const names = [...new Set(available)].join(', ')
      throw new Error(`unknown document "${slug}"${names ? '; available: ' + names : ''}${suffix}`)
    }
    if (hits.length > 1) {
      throw new Error('document slug is ambiguous across projects; pass project: ' + hits.map((hit) => hit.project.id).join(', '))
    }
    return hits[0]
  }

  async function loadDocumentPage(project, slug) {
    const upstream = await fetchReview(project.reviewServerUrl, '/review/' + encodeURIComponent(slug))
    if (upstream.status !== 200) {
      const detail = upstream.data && (upstream.data.error || upstream.data.detail)
      throw new Error(`read document ${project.id}/${slug} failed: ${detail || ('HTTP ' + upstream.status)}`)
    }
    const doc = prepareDocument(upstream.text)
    return { ...doc, text: articleText(doc.html) ?? '' }
  }

  async function readDocumentPath(project, slug) {
    try {
      const upstream = await fetchReview(project.reviewServerUrl, '/api/reviews/' + encodeURIComponent(slug))
      if (upstream.status === 200 && upstream.data && upstream.data.meta && typeof upstream.data.meta.path === 'string') {
        return upstream.data.meta.path
      }
    } catch {
      // The path is a convenience field; the text is still useful without it.
    }
    return ''
  }

  async function readDocument(args = {}) {
    const input = isObject(args) ? args : {}
    const doc = readString(input.doc)
    if (!doc) throw new Error('doc is required')
    const offset = readOffset(input.offset)
    const limit = readLimit(input.limit, 12000, 50000)
    const hit = await findDocumentForInput(input)
    const loaded = await loadDocumentPage(hit.project, doc)
    const totalChars = loaded.text.length
    const text = loaded.text.slice(offset, offset + limit)
    return {
      ok: true,
      project: hit.project.id,
      projectLabel: hit.project.label,
      doc,
      docTitle: hit.meta.title || loaded.title || doc,
      reviewable: loaded.reviewable,
      path: await readDocumentPath(hit.project, doc),
      standaloneUrl: standaloneUrl ? standaloneUrl(hit.project.reviewServerUrl, doc) : '',
      totalChars,
      offset,
      limit,
      returned: text.length,
      hasMore: offset + text.length < totalChars,
      text,
    }
  }

  async function createNote(args = {}) {
    const input = isObject(args) ? args : {}
    const doc = readString(input.doc)
    const text = readString(input.text)
    if (!doc) throw new Error('doc is required')
    if (!text) throw new Error('text is required')
    if (text.length > 8000) throw new Error('text must be at most 8000 characters')
    const occurrence = input.occurrence === undefined || input.occurrence === null ? undefined : input.occurrence
    const hit = await findDocumentForInput(input)
    const loaded = await loadDocumentPage(hit.project, doc)
    if (!loaded.reviewable) {
      throw new Error('document is not reviewable (missing <article class="doc">); cannot create an anchored note')
    }
    const located = locateQuote(loaded.text, input.quote, occurrence)
    if (!located.ok) throw new Error(located.error)
    if (located.quote.length > 8000) throw new Error('the located quote is longer than 8000 characters')
    const prefix = loaded.text.slice(Math.max(0, located.start - 32), located.start)
    const suffix = loaded.text.slice(located.end, Math.min(loaded.text.length, located.end + 32))
    const upstream = await fetchReview(
      hit.project.reviewServerUrl,
      '/api/reviews/' + encodeURIComponent(doc) + '/notes',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          quote: located.quote,
          text,
          start: located.start,
          end: located.end,
          prefix,
          suffix,
          notify: false,
        }),
      },
    )
    const data = requireData(hit.project, upstream, 'create note')
    const saved = data.note || {}
    return {
      ok: true,
      project: hit.project.id,
      projectLabel: hit.project.label,
      doc,
      docTitle: hit.meta.title || loaded.title || doc,
      id: saved.id,
      status: saved.status || 'open',
      quote: saved.quote || located.quote,
      text: saved.text || text,
      start: saved.start === undefined ? located.start : saved.start,
      end: saved.end === undefined ? located.end : saved.end,
      occurrence: located.occurrence,
      occurrences: located.occurrences,
      match: located.match,
      created_at: saved.created_at || '',
      updated_at: saved.updated_at || '',
      standaloneUrl: standaloneUrl ? standaloneUrl(hit.project.reviewServerUrl, doc) : '',
      notified: false,
    }
  }

  async function deleteNote(args = {}) {
    const input = isObject(args) ? args : {}
    const { project, note } = await findNoteForInput(input)
    const upstream = await fetchReview(
      project.reviewServerUrl,
      '/api/reviews/' + encodeURIComponent(note.doc) + '/notes/' + encodeURIComponent(note.id),
      { method: 'DELETE' },
    )
    requireData(project, upstream, 'delete note')
    return {
      ok: true,
      project: project.id,
      projectLabel: project.label,
      doc: note.doc,
      id: note.id,
      deleted: true,
    }
  }

  const listText = (value) => {
    const lines = [`doc review notes (status=${value.status}): ${value.total} total, showing ${value.returned}.`]
    for (const project of value.projects) {
      lines.push('project ' + project.id + ': '
        + (project.docs.length ? project.docs.map((doc) => `${doc.slug} (${doc.title}; ${doc.open} open)`).join('; ') : 'no review documents'))
    }
    for (const note of value.notes) {
      lines.push(`- ${note.id} [${note.status}] ${note.project}/${note.doc} — ${note.quote}`)
      lines.push(`  ${note.text}${note.truncated ? ' … (truncated; use doc_review_get)' : ''}`)
    }
    if (value.hasMore) lines.push(`More: call doc_review_list with offset ${value.offset + value.returned}.`)
    for (const error of value.errors) lines.push(`ERROR ${error.project}: ${error.error}`)
    return lines.join('\n')
  }

  const getText = (value) => JSON.stringify(value, null, 2)
  const setText = (value) => `note ${value.id} (${value.project}/${value.doc}): ${value.previous} -> ${value.status}`
  const documentText = (value) => [
    `review document ${value.project}/${value.doc} — ${value.docTitle}`,
    `reviewable: ${value.reviewable}; path: ${value.path || '(unknown)'}; ${value.totalChars} chars; showing ${value.offset}..${value.offset + value.returned}`,
    value.standaloneUrl,
    '',
    value.text,
    '',
    value.hasMore
      ? `More: call doc_review_read_document with offset ${value.offset + value.returned} (limit ${value.limit}).`
      : 'End of document text.',
  ].join('\n')
  const createdText = (value) => [
    `Created note ${value.id} in ${value.project}/${value.doc} [${value.status}].`,
    `anchor ${value.start}..${value.end} (${value.match} match; occurrence ${value.occurrence}/${value.occurrences})`,
    `quote: ${value.quote}`,
    `text: ${value.text}`,
    'No session notification was sent.',
  ].join('\n')
  const deletedText = (value) => `Deleted note ${value.id} from ${value.project}/${value.doc}.`

  return [
    {
      name: 'doc_review_list',
      description: 'List doc-review notes and their project/document context. Use after a [dsh-doc-review] note message or when the user asks for review feedback. Returns note ids, truncated quote/text excerpts and per-project document counts. Call doc_review_get before acting on a note; use doc_review_set_status to resolve it afterwards.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          project: { type: 'string', description: 'Project id such as zyagent. Omit to search every configured project.' },
          doc: { type: 'string', description: 'Document slug to filter by. Omit for all documents.' },
          status: { type: 'string', enum: STATUSES, description: 'Note status filter; defaults to open.' },
          limit: { type: 'integer', description: 'Maximum notes to return (default 20, max 100).' },
          offset: { type: 'integer', description: 'Zero-based note offset for paging (default 0).' },
        },
      },
      output: {
        schema: { type: 'object' },
        render: (_args, value) => [{ type: 'text', text: listText(value) }],
      },
      host: 'independent',
      isConcurrencySafe: () => true,
      async execute(args) { return listNotes(args) },
    },
    {
      name: 'doc_review_get',
      description: 'Read one doc-review note in full: quote, note text, anchor offsets, surrounding prefix/suffix, status and document metadata. Read-only. Call it after doc_review_list before changing anything.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          noteId: { type: 'string', description: 'Note id from doc_review_list or a followup message.' },
          project: { type: 'string', description: 'Project id to narrow the lookup; usually unnecessary.' },
          doc: { type: 'string', description: 'Optional document slug to narrow the lookup.' },
        },
        required: ['noteId'],
      },
      output: {
        schema: { type: 'object' },
        render: (_args, value) => [{ type: 'text', text: getText(value) }],
      },
      host: 'independent',
      isConcurrencySafe: () => true,
      async execute(args) { return getNote(args) },
    },
    {
      name: 'doc_review_set_status',
      description: 'Mark a doc-review note resolved (or reopen it) after you have actually handled the feedback. Updates the review server through the same single-writer path as the UI; it does not wake a session. Call doc_review_get first to know the note and its current status.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          noteId: { type: 'string', description: 'Note id.' },
          status: { type: 'string', enum: ['open', 'resolved'], description: 'New note status.' },
          project: { type: 'string', description: 'Project id to narrow the lookup; usually unnecessary.' },
          doc: { type: 'string', description: 'Optional document slug to narrow the lookup.' },
        },
        required: ['noteId', 'status'],
      },
      output: {
        schema: { type: 'object' },
        render: (_args, value) => [{ type: 'text', text: setText(value) }],
      },
      host: 'independent',
      async execute(args) { return setNoteStatus(args) },
    },
    {
      name: 'doc_review_read_document',
      description: 'Read a reviewed document as plain text — the same text map that anchors use. Use this before creating a note so the quote matches exactly. Returns document metadata, total character count and a page of text; use offset and limit to continue.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          doc: { type: 'string', description: 'Document slug from doc_review_list.' },
          project: { type: 'string', description: 'Project id when the slug could exist in several projects.' },
          offset: { type: 'integer', description: 'Character offset into the document text (default 0).' },
          limit: { type: 'integer', description: 'Maximum characters to return (default 12000, max 50000).' },
        },
        required: ['doc'],
      },
      output: {
        schema: { type: 'object' },
        render: (_args, value) => [{ type: 'text', text: documentText(value) }],
      },
      host: 'independent',
      isConcurrencySafe: () => true,
      async execute(args) { return readDocument(args) },
    },
    {
      name: 'doc_review_create',
      description: 'Create an anchored doc-review note from a passage in a reviewed document. Read the document with doc_review_read_document first; pass doc (slug), text (the feedback) and quote (text from the document). The Host locates the quote in the article text and writes start/end/prefix/suffix through the same review-server writer as the UI. If the quote occurs more than once, pass occurrence (1-based) or a longer quote. Creates an open note and does not wake a session.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          doc: { type: 'string', description: 'Document slug from doc_review_list.' },
          text: { type: 'string', description: 'The review feedback to save (max 8000 characters).' },
          quote: { type: 'string', description: 'A passage from the document text to anchor the note to.' },
          occurrence: { type: 'integer', description: 'Which 1-based occurrence of the quote to use when it repeats.' },
          project: { type: 'string', description: 'Project id when the slug could exist in several projects.' },
        },
        required: ['doc', 'text', 'quote'],
      },
      output: {
        schema: { type: 'object' },
        render: (_args, value) => [{ type: 'text', text: createdText(value) }],
      },
      host: 'independent',
      async execute(args) { return createNote(args) },
    },
    {
      name: 'doc_review_delete',
      description: 'Permanently delete a doc-review note. Prefer doc_review_set_status resolved for feedback you handled; use delete only when the user asks to withdraw or remove the note. It removes the note through the review server and does not wake a session.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          noteId: { type: 'string', description: 'Note id.' },
          project: { type: 'string', description: 'Project id to narrow the lookup; usually unnecessary.' },
          doc: { type: 'string', description: 'Optional document slug to narrow the lookup.' },
        },
        required: ['noteId'],
      },
      output: {
        schema: { type: 'object' },
        render: (_args, value) => [{ type: 'text', text: deletedText(value) }],
      },
      host: 'independent',
      async execute(args) { return deleteNote(args) },
    },
  ]
}

export const DOC_REVIEW_SKILL = {
  name: 'doc-review',
  description: 'Use after a [dsh-doc-review] note message, or when the user asks to read, inspect, create, resolve or delete doc-review notes for zyagent or other configured projects. Shows doc_review_list/get/read_document/create/set_status/delete tools; no shell or CLI is needed.',
  source: 'runtime',
  provider: 'dsh-doc-review',
  invocation: { modelInvocable: true, userInvocable: true },
  content: [
    '# Doc review',
    '',
    'Doc-review notes are anchored feedback on reviewed HTML documents. Use the DSH host tools; do not run a shell CLI to read or update them.',
    '',
    '## Tools',
    '- `doc_review_list` — list notes (defaults to open). Optional: `project`, `doc`, `status` (open/resolved/all), `limit`, `offset`.',
    '  The result also shows each project document and its open count, plus truncated excerpts.',
    '- `doc_review_get` — read one note in full: quote, note text, anchor offsets, prefix/suffix, status and document metadata.',
    '- `doc_review_read_document` — read a reviewed document as plain text (same text map as anchors); optional `offset` / `limit`.',
    '- `doc_review_create` — create an anchored open note from `doc`, `quote`, `text`; optional `occurrence` for repeated quotes.',
    '- `doc_review_set_status` — set one note to `resolved` or reopen it as `open`.',
    '- `doc_review_delete` — permanently remove a note (use when asked to withdraw it; resolving is the normal closure).',
    '',
    '## Workflow',
    '1. After a `[dsh-doc-review]` followup, call `doc_review_list` for that project (or simply list open notes).',
    '2. Before editing, call `doc_review_get` for the full note and its context.',
    '3. Read the actual source document named by the review item and make the change the note asks for.',
    '4. Only after verifying the change, call `doc_review_set_status` with `status: "resolved"`. Reopen it if the fix is wrong or the feedback is not satisfied.',
    '',
    '## Creating and deleting notes',
    'To leave feedback: call `doc_review_read_document` first, choose a short quote from the returned text, then call `doc_review_create` with `doc`, `quote`, `text`. The tool locates the quote and computes start/end/prefix/suffix; do not supply offsets. If the quote occurs more than once, pass `occurrence` (1-based) or a longer quote.',
    'Use `doc_review_delete` only when asked to withdraw or remove a note. Note creation/deletion use the same review server as the UI and do not notify a session.',
    '',
    '`doc_review_list` shows truncated excerpts; use `doc_review_get` before acting. Notes are per project: project id and document slug come from the list result or the followup message.',
    'Never edit docs/reviews/*.json directly — these tools call the review server (the single writer).',
    'Review-note status is not a task-tree node state (a resolved note does not mean a task is done).',
    '',
  ].join('\n'),
}
