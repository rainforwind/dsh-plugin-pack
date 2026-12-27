/**
 * Agent-facing task-tree tools.
 *
 * `plan_tree_list` / `plan_tree_get` read the generated tree and node Markdown.
 * `plan_feedback_*` manage feedback notes kept separately under
 * `plan/feedback/<nodeId>.json` (written by the standalone server).
 * `plan_tree_update` changes only the generated front-matter fields
 * state/status/cleanup/reviewed through the guarded write.py helper, and
 * `plan_tree_regenerate` explicitly refreshes generated views. Node bodies and
 * structure are never edited by these tools, and gen.py is never run directly
 * by an agent.
 */

import { PlanDataError, readPlanNode, readPlanTree } from './plan.js'
import { sanitizePlanPatch } from './plan-write.js'

const KINDS = ['all', 'done', 'active', 'confirmed', 'partial', 'open', 'paused', 'other']
const NODE_STATES = ['done', 'active', 'confirmed', 'partial', 'open', 'paused', 'other']
const FEEDBACK_STATUSES = ['open', 'resolved', 'all']
const UPDATE_FIELDS = ['state', 'status', 'cleanup', 'reviewed']
const SUMMARY_MAX = 240
const SUMMARY_PREVIEW_MAX = 100
const FEEDBACK_PREVIEW_MAX = 600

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

function findProject(projects, projectArg) {
  const wanted = readString(projectArg)
  if (wanted === '') {
    if (projects.length === 0) throw new Error('no projects are configured for the task tree')
    return projects[0]
  }
  const project = projects.find((item) => item.id === wanted)
  if (!project) {
    throw new Error('unknown project "' + wanted + '"; available: ' + projects.map((item) => item.id).join(', '))
  }
  return project
}

function planFailure(action, project, error) {
  if (error instanceof PlanDataError || (error && error.code)) {
    throw new Error(
      action + ' failed for ' + project.id + ': ' + (error.code || 'plan-error') + ': '
        + String(error.message || error),
    )
  }
  throw error
}

async function listPlanTree(projects, args = {}) {
  const input = isObject(args) ? args : {}
  const project = findProject(projects, input.project)
  const kind = input.kind === undefined ? 'all' : input.kind
  if (!KINDS.includes(kind)) throw new Error('kind must be one of: ' + KINDS.join(', '))
  const queryRaw = readString(input.query)
  const query = queryRaw.toLowerCase()

  let tree
  try {
    tree = await readPlanTree(project.repoRoot)
  } catch (error) {
    planFailure('read task tree', project, error)
  }
  if (!tree) {
    return {
      project: project.id,
      label: project.label,
      available: false,
      total: 0,
      matched: 0,
      roots: [],
      logCount: 0,
      filter: { kind, query: queryRaw },
      nodes: [],
    }
  }

  const seen = new Set()
  const ids = []
  for (const id of [...tree.order, ...Object.keys(tree.nodes)]) {
    if (typeof id !== 'string' || seen.has(id) || !Object.prototype.hasOwnProperty.call(tree.nodes, id)) continue
    seen.add(id)
    ids.push(id)
  }
  const rows = []
  for (const id of ids) {
    const node = tree.nodes[id]
    if (!node || typeof node !== 'object') continue
    if (kind !== 'all' && node.kind !== kind) continue
    if (query !== '') {
      const haystack = [node.id, node.title, node.status, node.summary].join(' ').toLowerCase()
      if (!haystack.includes(query)) continue
    }
    const children = Array.isArray(node.children)
      ? node.children.filter((child) => typeof child === 'string')
      : []
    const summary = String(node.summary == null ? '' : node.summary)
    rows.push({
      id: node.id || id,
      title: node.title || node.id || id,
      parent: node.parent || null,
      kind: node.kind || '',
      status: node.status || '',
      summary: clip(summary, SUMMARY_MAX),
      summaryTruncated: summary.length > SUMMARY_MAX,
      children,
      source: node.source || '',
    })
  }
  return {
    project: project.id,
    label: project.label,
    available: true,
    total: Object.keys(tree.nodes).length,
    matched: rows.length,
    roots: tree.roots,
    logCount: tree.logCount,
    filter: { kind, query: queryRaw },
    nodes: rows,
  }
}

async function getPlanNode(projects, args = {}) {
  const input = isObject(args) ? args : {}
  const project = findProject(projects, input.project)
  const nodeId = readString(input.nodeId)
  if (nodeId === '') throw new Error('nodeId is required')
  let result
  try {
    result = await readPlanNode(project.repoRoot, nodeId)
  } catch (error) {
    planFailure('read plan node', project, error)
  }
  return {
    project: project.id,
    label: project.label,
    available: true,
    node: result.node,
    frontmatter: result.frontmatter,
    etag: result.etag,
    markdown: result.markdown,
  }
}

async function nodeTitles(project) {
  try {
    const tree = await readPlanTree(project.repoRoot)
    const map = new Map()
    if (tree && tree.nodes) {
      for (const [id, node] of Object.entries(tree.nodes)) map.set(id, (node && node.title) || id)
    }
    return map
  } catch {
    return new Map()
  }
}

function fullFeedback(project, note, titles) {
  const node = readString(note && note.node)
  const text = String(note && note.text != null ? note.text : '')
  return {
    id: note && note.id,
    project: project.id,
    node,
    nodeTitle: titles.get(node) || node,
    status: note && note.status,
    text,
    created_at: (note && note.created_at) || '',
    updated_at: (note && note.updated_at) || '',
  }
}

function previewFeedback(project, note, titles) {
  const text = String(note && note.text != null ? note.text : '')
  return {
    ...fullFeedback(project, note, titles),
    text: clip(text, FEEDBACK_PREVIEW_MAX),
    textLength: text.length,
    truncated: text.length > FEEDBACK_PREVIEW_MAX,
  }
}

function createFeedbackOps({ projects, fetchReview }) {
  async function request(project, pathname, init, action) {
    if (typeof fetchReview !== 'function') {
      throw new Error(action + ' failed for ' + project.id + ': review server proxy is unavailable')
    }
    let upstream
    try {
      upstream = await fetchReview(project.reviewServerUrl, pathname, init)
    } catch (error) {
      throw new Error(action + ' failed for ' + project.id + ': ' + String((error && error.message) || error))
    }
    if (upstream.data === undefined) {
      throw new Error(action + ' failed for ' + project.id + ': review server returned non-JSON (HTTP ' + upstream.status + ')')
    }
    if (upstream.status < 200 || upstream.status >= 300 || upstream.data.ok === false) {
      const message = upstream.data.error || upstream.data.detail || ('HTTP ' + upstream.status)
      throw new Error(action + ' failed for ' + project.id + ': ' + message)
    }
    return upstream.data
  }

  async function findFeedback(project, noteId, nodeArg) {
    const nodeId = readString(nodeArg)
    const pathname = nodeId
      ? '/api/plan-feedback/' + encodeURIComponent(nodeId) + '?status=all'
      : '/api/plan-feedback?status=all'
    const data = await request(project, pathname, undefined, 'read plan feedback')
    const notes = Array.isArray(data.notes) ? data.notes : []
    const note = notes.find((entry) => entry.id === noteId)
    if (!note) throw new Error('plan feedback not found: ' + noteId)
    return { note, nodeId: nodeId || readString(note.node) || readString(data.node) }
  }

  async function listFeedback(args = {}) {
    const input = isObject(args) ? args : {}
    const project = findProject(projects, input.project)
    const status = input.status === undefined ? 'open' : input.status
    if (!FEEDBACK_STATUSES.includes(status)) {
      throw new Error('status must be one of: ' + FEEDBACK_STATUSES.join(', '))
    }
    const nodeId = readString(input.nodeId)
    const pathname = nodeId
      ? '/api/plan-feedback/' + encodeURIComponent(nodeId) + '?status=' + encodeURIComponent(status)
      : '/api/plan-feedback?status=' + encodeURIComponent(status)
    const data = await request(project, pathname, undefined, 'read plan feedback')
    const titles = await nodeTitles(project)
    const notes = Array.isArray(data.notes) ? data.notes : []
    return {
      project: project.id,
      label: project.label,
      nodeId: nodeId || null,
      status,
      total: notes.length,
      notes: notes.map((note) => previewFeedback(project, note, titles)),
    }
  }

  async function getFeedback(args = {}) {
    const input = isObject(args) ? args : {}
    const noteId = readString(input.noteId)
    if (noteId === '') throw new Error('noteId is required')
    const project = findProject(projects, input.project)
    const found = await findFeedback(project, noteId, input.nodeId)
    const titles = await nodeTitles(project)
    return {
      project: project.id,
      label: project.label,
      note: fullFeedback(project, found.note, titles),
    }
  }

  async function createFeedback(args = {}) {
    const input = isObject(args) ? args : {}
    const project = findProject(projects, input.project)
    const nodeId = readString(input.nodeId)
    if (nodeId === '') throw new Error('nodeId is required')
    const text = typeof input.text === 'string' ? input.text.trim() : ''
    if (text === '') throw new Error('text is required')
    const data = await request(
      project,
      '/api/plan-feedback/' + encodeURIComponent(nodeId) + '/notes',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, notify: false }),
      },
      'create plan feedback',
    )
    const titles = await nodeTitles(project)
    return {
      project: project.id,
      label: project.label,
      note: fullFeedback(project, data.note, titles),
      notified: false,
    }
  }

  async function setFeedbackStatus(args = {}) {
    const input = isObject(args) ? args : {}
    const noteId = readString(input.noteId)
    if (noteId === '') throw new Error('noteId is required')
    if (!['open', 'resolved'].includes(input.status)) {
      throw new Error('status must be open or resolved')
    }
    const project = findProject(projects, input.project)
    const found = await findFeedback(project, noteId, input.nodeId)
    const data = await request(
      project,
      '/api/plan-feedback/' + encodeURIComponent(found.nodeId) + '/notes/' + encodeURIComponent(noteId) + '/status',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: input.status }),
      },
      'update plan feedback',
    )
    const titles = await nodeTitles(project)
    return {
      project: project.id,
      label: project.label,
      note: fullFeedback(project, data.note, titles),
    }
  }

  async function deleteFeedback(args = {}) {
    const input = isObject(args) ? args : {}
    const noteId = readString(input.noteId)
    if (noteId === '') throw new Error('noteId is required')
    const project = findProject(projects, input.project)
    const found = await findFeedback(project, noteId, input.nodeId)
    const data = await request(
      project,
      '/api/plan-feedback/' + encodeURIComponent(found.nodeId) + '/notes/' + encodeURIComponent(noteId),
      { method: 'DELETE' },
      'delete plan feedback',
    )
    const titles = await nodeTitles(project)
    return {
      project: project.id,
      label: project.label,
      note: fullFeedback(project, data.note || found.note, titles),
      deleted: true,
    }
  }

  return { listFeedback, getFeedback, createFeedback, setFeedbackStatus, deleteFeedback }
}

function createWriteOps({ projects, runPlanWriter }) {
  async function updatePlanNode(args = {}) {
    const input = isObject(args) ? args : {}
    const project = findProject(projects, input.project)
    if (typeof runPlanWriter !== 'function') throw new Error('plan writes are unavailable in this Host')
    const nodeId = readString(input.nodeId)
    if (nodeId === '') throw new Error('nodeId is required')
    const etag = readString(input.etag)
    if (etag === '') throw new Error('etag is required; call plan_tree_get first')
    const patchInput = {}
    for (const key of UPDATE_FIELDS) {
      if (input[key] !== undefined) patchInput[key] = input[key]
    }
    const patch = sanitizePlanPatch(patchInput)
    let result
    try {
      result = await runPlanWriter(project, { action: 'update', nodeId, etag, patch })
    } catch (error) {
      const suffix = error && error.currentEtag ? ' (currentEtag: ' + error.currentEtag + ')' : ''
      throw new Error(
        'update plan node failed for ' + project.id + ': '
        + String((error && (error.detail || error.message)) || error) + suffix,
      )
    }
    let fresh
    try {
      fresh = await readPlanNode(project.repoRoot, nodeId)
    } catch (error) {
      planFailure('read plan node', project, error)
    }
    return {
      project: project.id,
      label: project.label,
      nodeId,
      node: fresh.node,
      frontmatter: fresh.frontmatter,
      etag: fresh.etag,
      changed: result.changed || {},
      generated: Array.isArray(result.generated) ? result.generated : [],
    }
  }

  async function regeneratePlanTree(args = {}) {
    const input = isObject(args) ? args : {}
    const project = findProject(projects, input.project)
    if (typeof runPlanWriter !== 'function') throw new Error('plan writes are unavailable in this Host')
    let result
    try {
      result = await runPlanWriter(project, { action: 'regenerate' })
    } catch (error) {
      throw new Error(
        'regenerate task tree failed for ' + project.id + ': '
        + String((error && (error.detail || error.message)) || error),
      )
    }
    return {
      project: project.id,
      label: project.label,
      generated: Array.isArray(result.generated) ? result.generated : [],
    }
  }

  return { updatePlanNode, regeneratePlanTree }
}

function listText(value) {
  if (!value.available) {
    return value.project + ': no task tree (docs/plan-tree/tree.json is missing).'
  }
  const lines = [
    'Task tree for ' + value.project + ': ' + value.total + ' nodes, '
      + value.matched + ' matched, ' + value.logCount + ' log entries.',
  ]
  if (value.filter.kind !== 'all' || value.filter.query !== '') {
    lines.push('filter: kind=' + value.filter.kind + (value.filter.query !== '' ? ', query=' + value.filter.query : ''))
  }
  if (value.nodes.length === 0) {
    lines.push('No task nodes match.')
    return lines.join('\n')
  }
  const depth = new Map()
  const rows = new Map(value.nodes.map((row) => [row.id, row]))
  for (const row of value.nodes) {
    let level = 0
    let parent = row.parent
    const visited = new Set([row.id])
    while (parent && rows.has(parent) && !visited.has(parent)) {
      visited.add(parent)
      level += 1
      parent = rows.get(parent).parent
    }
    depth.set(row.id, level)
  }
  for (const row of value.nodes) {
    const indent = '  '.repeat(depth.get(row.id) || 0)
    const tags = [row.kind || 'other', row.status].filter(Boolean).join(' · ')
    const preview = row.summary ? ' — ' + clip(row.summary, SUMMARY_PREVIEW_MAX) : ''
    lines.push(indent + row.id + ' ' + row.title + ' [' + tags + ']' + preview)
  }
  lines.push('Use plan_tree_get with nodeId to read a node\'s full Markdown source and etag.')
  return lines.join('\n')
}

function nodeText(value) {
  const node = value.node || {}
  return [
    'Task node ' + (node.id || '') + ' — ' + (node.title || ''),
    'project: ' + value.project,
    'kind: ' + (node.kind || ''),
    'status: ' + (node.status || ''),
    'parent: ' + (node.parent || '(none)'),
    'source: ' + (node.source || ''),
    'etag: ' + (value.etag || ''),
    '',
    value.markdown,
  ].join('\n')
}

function feedbackListText(value) {
  const lines = [
    'Plan feedback for ' + value.project + (value.nodeId ? ' / ' + value.nodeId : '')
      + ': ' + value.total + ' ' + value.status + ' note(s).',
  ]
  if (value.notes.length === 0) {
    lines.push('No feedback notes match.')
    return lines.join('\n')
  }
  for (const note of value.notes) {
    const title = note.nodeTitle && note.nodeTitle !== note.node ? '｜' + note.nodeTitle : ''
    lines.push(note.id + ' [' + note.status + '] ' + note.node + title + ': ' + note.text
      + (note.truncated ? ' (truncated; use plan_feedback_get)' : ''))
  }
  return lines.join('\n')
}

function feedbackNoteText(value, prefix) {
  const note = value.note || {}
  const title = note.nodeTitle && note.nodeTitle !== note.node ? '｜' + note.nodeTitle : ''
  return [
    prefix,
    'feedback: ' + (note.id || '') + ' [' + (note.status || '') + ']',
    'project: ' + value.project,
    'node: ' + (note.node || '') + title,
    'text: ' + (note.text || ''),
    note.created_at ? 'created: ' + note.created_at : '',
    note.updated_at ? 'updated: ' + note.updated_at : '',
    value.notified === false ? 'No session notification was sent.' : '',
  ].filter(Boolean).join('\n')
}

function updatePlanText(value) {
  const changes = Object.entries(value.changed || {}).map(([key, change]) => (
    key + ': ' + JSON.stringify(change.from) + ' → ' + JSON.stringify(change.to)
  ))
  return [
    'Updated plan node ' + value.nodeId + ' (' + value.project + '); etag ' + value.etag + '.',
    changes.length > 0 ? 'changed: ' + changes.join('; ') : 'No field changed.',
    Array.isArray(value.generated) && value.generated.length > 0
      ? 'regenerated: ' + value.generated.join(', ')
      : 'generated files unchanged.',
  ].join('\n')
}

function regenerateText(value) {
  const files = Array.isArray(value.generated) ? value.generated : []
  return 'Regenerated task tree for ' + value.project + ': '
    + (files.length > 0 ? files.join(', ') : 'already up to date.')
}

export function createPlanTools({ projects, fetchReview, runPlanWriter }) {
  const feedback = createFeedbackOps({ projects, fetchReview })
  const writes = createWriteOps({ projects, runPlanWriter })

  return [
    {
      name: 'plan_tree_list',
      description: 'Read-only: list the project task/plan tree, including node ids, parents, titles, kind, status, clipped summaries, children and source paths. Optional project, kind and query filters. Node Markdown is omitted; call plan_tree_get for one node. Never edits plan files or runs gen.py.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          project: { type: 'string', description: 'Project id such as zyagent. Omit for the first configured project.' },
          kind: { type: 'string', enum: KINDS, description: 'Node kind filter; defaults to all.' },
          query: { type: 'string', description: 'Case-insensitive substring match over id, title, status and summary.' },
        },
      },
      output: {
        schema: { type: 'object' },
        render: (_args, value) => [{ type: 'text', text: listText(value) }],
      },
      host: 'independent',
      isConcurrencySafe: () => true,
      async execute(args) { return listPlanTree(projects, args) },
    },
    {
      name: 'plan_tree_get',
      description: 'Read-only: read one task-tree node by nodeId, returning its metadata, frontmatter, etag (required for plan_tree_update), and full Markdown source. Call plan_tree_list first to find ids. Never edits plan files or runs gen.py.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          nodeId: { type: 'string', description: 'Node id from plan_tree_list, for example P3.4.8.' },
          project: { type: 'string', description: 'Project id such as zyagent. Omit for the first configured project.' },
        },
        required: ['nodeId'],
      },
      output: {
        schema: { type: 'object' },
        render: (_args, value) => [{ type: 'text', text: nodeText(value) }],
      },
      host: 'independent',
      isConcurrencySafe: () => true,
      async execute(args) { return getPlanNode(projects, args) },
    },
    {
      name: 'plan_feedback_list',
      description: 'Read-only: list task-node feedback notes for a project, optionally narrowed by nodeId and status (open/resolved/all; default open). Feedback notes are stored separately from the plan Markdown; this does not change task status. Text is truncated to 600 characters; use plan_feedback_get for the full note.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          project: { type: 'string', description: 'Project id such as zyagent. Omit for the first configured project.' },
          nodeId: { type: 'string', description: 'Optional task node id to list feedback for.' },
          status: { type: 'string', enum: FEEDBACK_STATUSES, description: 'Feedback status filter; defaults to open.' },
        },
      },
      output: {
        schema: { type: 'object' },
        render: (_args, value) => [{ type: 'text', text: feedbackListText(value) }],
      },
      host: 'independent',
      isConcurrencySafe: () => true,
      async execute(args) { return feedback.listFeedback(args) },
    },
    {
      name: 'plan_feedback_get',
      description: 'Read-only: read one task-node feedback note in full by noteId, including node, status and timestamps. Use after plan_feedback_list before handling it.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          noteId: { type: 'string', description: 'Feedback id (pf-…) from plan_feedback_list or a followup message.' },
          project: { type: 'string', description: 'Project id to narrow the lookup; usually unnecessary.' },
          nodeId: { type: 'string', description: 'Optional task node id to narrow the lookup.' },
        },
        required: ['noteId'],
      },
      output: {
        schema: { type: 'object' },
        render: (_args, value) => [{
          type: 'text',
          text: feedbackNoteText(value, 'Plan feedback ' + (value.note && value.note.id) + '.'),
        }],
      },
      host: 'independent',
      isConcurrencySafe: () => true,
      async execute(args) { return feedback.getFeedback(args) },
    },
    {
      name: 'plan_feedback_create',
      description: 'Create an open feedback note on a task node with text. Does not modify plan/nodes Markdown or task status, and does not wake a session. Use only when the user asks to leave feedback on a task node.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          project: { type: 'string', description: 'Project id such as zyagent. Omit for the first configured project.' },
          nodeId: { type: 'string', description: 'Task node id from plan_tree_list, for example P3.4.8.' },
          text: { type: 'string', description: 'The feedback text to save on this node.' },
        },
        required: ['nodeId', 'text'],
      },
      output: {
        schema: { type: 'object' },
        render: (_args, value) => [{ type: 'text', text: feedbackNoteText(value, 'Created plan feedback.') }],
      },
      host: 'independent',
      async execute(args) { return feedback.createFeedback(args) },
    },
    {
      name: 'plan_feedback_set_status',
      description: 'Set one task-node feedback note to resolved or reopen it as open. This changes only the feedback note status, not the task node state.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          noteId: { type: 'string', description: 'Feedback id from plan_feedback_list.' },
          status: { type: 'string', enum: ['open', 'resolved'], description: 'New feedback status.' },
          project: { type: 'string', description: 'Project id to narrow the lookup; usually unnecessary.' },
          nodeId: { type: 'string', description: 'Optional task node id to narrow the lookup.' },
        },
        required: ['noteId', 'status'],
      },
      output: {
        schema: { type: 'object' },
        render: (_args, value) => [{
          type: 'text',
          text: feedbackNoteText(value, 'Updated plan feedback to ' + (value.note && value.note.status) + '.'),
        }],
      },
      host: 'independent',
      async execute(args) { return feedback.setFeedbackStatus(args) },
    },
    {
      name: 'plan_feedback_delete',
      description: 'Permanently delete one task-node feedback note. Resolve is the normal closure; delete only when asked to withdraw/remove the feedback.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          noteId: { type: 'string', description: 'Feedback id from plan_feedback_list.' },
          project: { type: 'string', description: 'Project id to narrow the lookup; usually unnecessary.' },
          nodeId: { type: 'string', description: 'Optional task node id to narrow the lookup.' },
        },
        required: ['noteId'],
      },
      output: {
        schema: { type: 'object' },
        render: (_args, value) => [{ type: 'text', text: feedbackNoteText(value, 'Deleted plan feedback.') }],
      },
      host: 'independent',
      async execute(args) { return feedback.deleteFeedback(args) },
    },
    {
      name: 'plan_tree_update',
      description: 'Update only the structured task fields state, status, cleanup and reviewed on one plan node. Requires the etag from plan_tree_get (read first). The guarded writer checks conflicts under a lock, edits only those frontmatter fields, then runs and verifies gen.py, rolling back on failure; it never edits the node body, id or parent and never commits git. Use only when the user explicitly asks to change task state/status.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          project: { type: 'string', description: 'Project id such as zyagent. Omit for the first configured project.' },
          nodeId: { type: 'string', description: 'Task node id, for example P3.4.8.' },
          etag: { type: 'string', description: 'etag from plan_tree_get for the current node file.' },
          state: { type: 'string', enum: NODE_STATES, description: 'New explicit state (done/active/confirmed/partial/open/paused/other).' },
          status: { type: 'string', description: 'New one-line status text (up to 500 characters).' },
          cleanup: { type: 'string', enum: ['done', 'pending'], description: 'New cleanup state.' },
          reviewed: { type: 'string', description: 'New reviewed date (YYYY-MM-DD).' },
        },
        required: ['nodeId', 'etag'],
      },
      output: {
        schema: { type: 'object' },
        render: (_args, value) => [{ type: 'text', text: updatePlanText(value) }],
      },
      host: 'independent',
      async execute(args) { return writes.updatePlanNode(args) },
    },
    {
      name: 'plan_tree_regenerate',
      description: 'Explicitly run and verify the project\'s gen.py so generated task-tree views pick up manual plan edits. Validates sources and rolls back generated files on failure. Normal plan_tree_update calls already regenerate; use this only when generated files are stale or after editing plan files with other tools. Never edits node sources; never commits git.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          project: { type: 'string', description: 'Project id such as zyagent. Omit for the first configured project.' },
        },
      },
      output: {
        schema: { type: 'object' },
        render: (_args, value) => [{ type: 'text', text: regenerateText(value) }],
      },
      host: 'independent',
      async execute(args) { return writes.regeneratePlanTree(args) },
    },
  ]
}

export const PLAN_TREE_SKILL = {
  name: 'plan-tree',
  description: 'Use when the user asks about the project task tree, plan nodes, task feedback or task status in zyagent or another configured project. Shows plan_tree_list/get, plan_feedback_* for node feedback notes, and plan_tree_update for guarded state/status/cleanup/reviewed updates with regeneration; never edits node body/id/parent or runs arbitrary commands.',
  source: 'runtime',
  provider: 'dsh-doc-review',
  invocation: { modelInvocable: true, userInvocable: true },
  content: [
    '# Task tree, feedback notes and guarded updates',
    '',
    'The Review Workbench Task tree view reads each project\'s generated `docs/plan-tree/tree.json` and `plan/nodes/*.md`. The plan source files are still the source of truth; generated views are never edited by these tools directly.',
    '',
    '## Reading',
    '- `plan_tree_list` — list task nodes: id, parent, title, kind, status, clipped summary, children, source. Optional `project`, `kind` (all/done/active/confirmed/partial/open/paused/other) and `query` (matches id/title/status/summary). `available: false` means the project has no tree.',
    '- `plan_tree_get` — read one node\'s metadata, frontmatter, `etag` and full Markdown by `nodeId`. Read this before an update and reuse its `etag`.',
    '',
    '## Task-node feedback notes',
    'Feedback notes are stored separately under `plan/feedback/<nodeId>.json`; they are not task state and do not change plan Markdown. They are written by the standalone review server, not by a shell script.',
    '- `plan_feedback_list` — list notes for a project or optional `nodeId`; `status` defaults to open (open/resolved/all). Text is truncated to 600 characters.',
    '- `plan_feedback_get` — full note text by `noteId`; optional `project` / `nodeId` narrow the lookup.',
    '- `plan_feedback_create` — create an open feedback note from `nodeId` + `text`; it does not notify a session or change task status.',
    '- `plan_feedback_set_status` — set a feedback note to `resolved` or reopen it; this does not change the task node state.',
    '- `plan_feedback_delete` — permanently delete a feedback note; prefer resolving unless asked to withdraw it.',
    '',
    '## Structured task updates (explicit only)',
    '- `plan_tree_update` — update only `state` (done/active/confirmed/partial/open/paused/other), `status` (one line, ≤500 chars), `cleanup` (done/pending) and/or `reviewed` (YYYY-MM-DD). Requires `nodeId` and the current `etag` from `plan_tree_get`. The writer checks conflicts under a lock, writes the node atomically, runs and verifies `gen.py`, and rolls back on failure. It never edits the node body, id or parent and never commits git. Use it only when the user explicitly asks to change task state/status.',
    '- `plan_tree_regenerate` — explicit `gen.py` refresh after manual plan edits; validates sources and rolls back generated outputs on failure. `plan_tree_update` already regenerates automatically.',
    '',
    '## Workflow',
    '1. Call `plan_tree_list` (use `query`/`kind` to narrow) and `plan_tree_get` for the node you care about.',
    '2. For feedback: `plan_feedback_create` or handle an existing note via `plan_feedback_list` → `plan_feedback_get` → verify → `plan_feedback_set_status`. Do not run a shell CLI.',
    '3. For a requested task-state change: `plan_tree_get` → `plan_tree_update` with that `etag` → report the changed fields. On `plan-node-conflict`, re-read the node instead of retrying with the old etag.',
    '4. Omit `project` only for the first configured project (zyagent); pass it for another project such as dsh-plugin-pack.',
    '',
    'Task-node status is unrelated to doc-review note status. Resolving a review note or feedback note does not change a task node. Do not edit `plan/nodes` bodies or `docs/plan-tree/tree.json` by hand through these tools; use the repository\'s normal plan workflow for body edits.',
    '',
  ].join('\n'),
}
