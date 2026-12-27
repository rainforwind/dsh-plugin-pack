/**
 * Read-only agent-facing task-tree tools (no shell or gen.py required).
 *
 * These tools read the same sources as the authenticated
 * `/projects/<pid>/plan/tree` and `/plan/node/<nodeId>` routes:
 * `<repoRoot>/docs/plan-tree/tree.json` and `plan/nodes/<id>.md`. They never
 * write plan files, change node state or run zyagent's plan-tree generator.
 */

import { PlanDataError, readPlanNode, readPlanTree } from './plan.js'

const KINDS = ['all', 'done', 'active', 'confirmed', 'partial', 'open', 'paused', 'other']
const SUMMARY_MAX = 240
const SUMMARY_PREVIEW_MAX = 100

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
    markdown: result.markdown,
  }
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
  lines.push('Use plan_tree_get with nodeId to read a node\'s full Markdown source.')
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
    '',
    value.markdown,
  ].join('\n')
}

export function createPlanTools({ projects }) {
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
      description: 'Read-only: read one task-tree node by nodeId, returning its metadata (title, parent, kind, status, summary, children, source, links) and full Markdown source. Call plan_tree_list first to find ids. Never edits plan files or runs gen.py.',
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
  ]
}

export const PLAN_TREE_SKILL = {
  name: 'plan-tree',
  description: 'Use when the user asks about the project task tree, plan nodes or task status in zyagent or another configured project. Read-only: plan_tree_list and plan_tree_get expose the task tree without a shell; no plan writes and no gen.py.',
  source: 'runtime',
  provider: 'dsh-doc-review',
  invocation: { modelInvocable: true, userInvocable: true },
  content: [
    '# Task tree (read-only)',
    '',
    'The Review Workbench Task tree view reads each project\'s generated `docs/plan-tree/tree.json` and `plan/nodes/*.md`. These DSH tools read the same sources; they never write plan files, change node state or run zyagent\'s `tools/plan-tree/gen.py`.',
    '',
    '## Tools',
    '- `plan_tree_list` — list task nodes for one project: id, parent, title, kind, status, clipped summary, children and source. Optional `project`, `kind` (all/done/active/confirmed/partial/open/paused/other) and `query` (matches id/title/status/summary). `available: false` means the project has no tree. The result has no node Markdown.',
    '- `plan_tree_get` — read one node\'s metadata and full Markdown by `nodeId` (required), with optional `project`.',
    '',
    '## Workflow',
    '1. Call `plan_tree_list` to find the node id (use `query` or `kind` to narrow a large tree).',
    '2. Call `plan_tree_get` with that `nodeId` before reasoning about the task\'s details.',
    '3. Omit `project` only for the first configured project (zyagent); pass `project` to read another project such as dsh-plugin-pack.',
    '',
    'Plan node status is unrelated to doc-review note status. Resolving a review note does not change a task node. Changing the plan itself is outside these read-only tools; use the repository\'s normal plan workflow for edits.',
    '',
  ].join('\n'),
}
