/**
 * zyagent rich-document review — DSH WebUI panel host.
 *
 * The Browser half renders a review document inside the DSH main panel. This
 * host half exposes an authenticated same-origin API that proxies the
 * standalone review server's JSON endpoints. The standalone server remains the
 * single writer of docs/reviews/*.json; this plugin never opens those files.
 *
 * Note creation through this API sets the review server's `notify:false`
 * flag, then wakes the DSH session that owns the current main view with a
 * complete UserMessage via agent.followup(). The old anonymous notify route
 * stays in projects/dsh-doc-review-notify for the standalone page.
 */

import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'

import {
  buildFollowupText,
  buildPlanFeedbackFollowupText,
  claimLegacyNotify,
  createFollowupMessage,
  prepareDocument,
} from './model.js'
import { readPlanNode, readPlanTree } from './plan.js'
import { PLAN_EDIT_FIELDS, runPlanWriter, sanitizePlanPatch } from './plan-write.js'
import { createDocReviewTools, DOC_REVIEW_SKILL } from './note-tools.js'
import { createPlanTools, PLAN_TREE_SKILL } from './plan-tools.js'
import { articleText } from './document-text.js'
import { createServerController, normalizeServerSpec } from './servers.js'

export const name = 'dsh-doc-review'
// DSH 0.4 can activate user bundles before the Web carrier is available.
// Declaring the services makes Cordis defer this plugin's apply until they
// exist instead of letting the early `ctx.get('webServer')` check return
// before tools, skills and routes are registered.
export const inject = ['webServer', 'tools', 'skills']

const API_PREFIX = '/zyagent-doc-review/api'
const DEFAULT_REVIEW_SERVER_URL = 'http://100.64.0.1:12627'
const DEFAULT_REPO_ROOT = '/Users/zhou/workspace/zyagent'
const DEFAULT_PROJECT_ID = 'zyagent'
const PROJECT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/
const BODY_LIMIT = 128 * 1024
const REVIEW_DOC_MAX_BYTES = 2 * 1024 * 1024
const REVIEW_DOC_BODY_LIMIT = REVIEW_DOC_MAX_BYTES * 2 + 64 * 1024
const UPSTREAM_TIMEOUT_MS = 12000

function normalizeServerUrl(value, fallback) {
  const raw = typeof value === 'string' ? value.trim() : ''
  return (raw === '' ? fallback : raw).replace(/\/+$/, '')
}

/**
 * Normalize the optional multi-project config. The old single-project
 * `reviewServerUrl` + `repoRoot` shape stays valid and becomes project
 * `zyagent`.
 * @param {Record<string, unknown>} [config]
 * @returns {Array<{id: string, label: string, reviewServerUrl: string, repoRoot: string, server: {script: string, python: string, args: string[]}}>}
 */
export function normalizeProjects(config) {
  const source = config && typeof config === 'object' ? config : {}
  const fallbackUrl = normalizeServerUrl(source.reviewServerUrl, DEFAULT_REVIEW_SERVER_URL)
  const fallbackRoot = typeof source.repoRoot === 'string' && source.repoRoot.trim() !== ''
    ? source.repoRoot.trim()
    : DEFAULT_REPO_ROOT
  const fallbackServer = source.server
  const raw = Array.isArray(source.projects) ? source.projects : []
  const projects = []
  const seen = new Set()
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const id = typeof item.id === 'string' ? item.id.trim() : ''
    if (!PROJECT_ID_RE.test(id) || seen.has(id)) continue
    seen.add(id)
    const label = typeof item.label === 'string' && item.label.trim() !== '' ? item.label.trim() : id
    const reviewServerUrl = normalizeServerUrl(item.reviewServerUrl, fallbackUrl)
    const repoRoot = typeof item.repoRoot === 'string' && item.repoRoot.trim() !== ''
      ? item.repoRoot.trim()
      : fallbackRoot
    const server = normalizeServerSpec(item.server !== undefined ? item.server : fallbackServer, repoRoot)
    projects.push({ id, label, reviewServerUrl, repoRoot, server })
  }
  if (projects.length > 0) return projects
  return [{
    id: DEFAULT_PROJECT_ID,
    label: 'zyagent',
    reviewServerUrl: fallbackUrl,
    repoRoot: fallbackRoot,
    server: normalizeServerSpec(fallbackServer, fallbackRoot),
  }]
}

function isSlug(value) {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,100}$/.test(value)
}

function reviewDocsDir(project) {
  return path.join(project.repoRoot, 'docs', 'architecture', 'review')
}

function reviewFileSlug(name) {
  const stem = name.endsWith('.html') ? name.slice(0, -5) : name
  return stem.endsWith('-review') ? stem.slice(0, -7) : stem
}

async function reviewDocSlugs(project) {
  let names
  try {
    names = await readdir(reviewDocsDir(project))
  } catch (error) {
    if (error && error.code === 'ENOENT') return []
    throw error
  }
  return names
    .filter((name) => name.endsWith('.html') && !name.includes('visual-check'))
    .map((name) => reviewFileSlug(name))
}

async function projectReviewCandidates(project) {
  const docsRoot = path.resolve(project.repoRoot, 'docs')
  const reviewRoot = path.resolve(reviewDocsDir(project))
  const out = []
  async function walk(directory) {
    if (out.length >= 200) return
    let entries
    try {
      entries = await readdir(directory, { withFileTypes: true })
    } catch (error) {
      if (error && error.code === 'ENOENT') return
      throw error
    }
    for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
      if (out.length >= 200) return
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
      const full = path.join(directory, entry.name)
      if (entry.isDirectory()) {
        await walk(full)
      } else if (entry.isFile() && entry.name.endsWith('.html') && !entry.name.includes('visual-check')) {
        if (full === reviewRoot || full.startsWith(reviewRoot + path.sep)) continue
        const info = await stat(full)
        if (info.size > REVIEW_DOC_MAX_BYTES) continue
        out.push({
          path: path.relative(project.repoRoot, full).split(path.sep).join('/'),
          bytes: info.size,
        })
      }
    }
  }
  await walk(docsRoot)
  return out.sort((left, right) => left.path.localeCompare(right.path))
}

function readProjectReviewFile(project, candidatePath) {
  if (typeof candidatePath !== 'string' || candidatePath.trim() === '') {
    throw Object.assign(new Error('project document path is required'), { httpStatus: 400 })
  }
  if (candidatePath.includes('\0') || path.isAbsolute(candidatePath)) {
    throw Object.assign(new Error('invalid project document path'), { httpStatus: 400 })
  }
  const root = path.resolve(project.repoRoot)
  const absolute = path.resolve(root, candidatePath)
  if (!absolute.startsWith(root + path.sep)) {
    throw Object.assign(new Error('invalid project document path'), { httpStatus: 400 })
  }
  if (!absolute.toLowerCase().endsWith('.html')) {
    throw Object.assign(new Error('project document must be an .html file'), { httpStatus: 400 })
  }
  return {
    absolute,
    relative: path.relative(root, absolute).split(path.sep).join('/'),
  }
}

function reviewScriptCounts(html) {
  const scriptCount = (String(html).match(/<script\b/gi) || []).length
  const inlineHandlerCount = (String(html).match(/\son[a-z]+\s*=/gi) || []).length
  return { scriptCount, inlineHandlerCount }
}

async function preflightReviewDocument(project, body) {
  const html = typeof body.html === 'string' ? body.html : ''
  const slug = typeof body.slug === 'string' ? body.slug.trim() : ''
  const replacing = body.replace === true
  const errors = []
  const warnings = []
  const bytes = Buffer.byteLength(html, 'utf8')
  if (!html.trim()) errors.push('html-required')
  if (bytes > REVIEW_DOC_MAX_BYTES) errors.push('html-too-large')
  if (!slug || !isSlug(slug)) errors.push('invalid-slug')

  let prepared = null
  let textChars = 0
  if (html.trim() && bytes <= REVIEW_DOC_MAX_BYTES) {
    prepared = prepareDocument(html)
    if (!prepared.reviewable) {
      errors.push('not-reviewable')
    } else {
      textChars = (articleText(prepared.html) || '').length
      if (textChars === 0) errors.push('empty-article-text')
    }
    if (!prepared.title) warnings.push('title-fallback')
  }

  let slugAvailable = true
  if (slug && isSlug(slug)) {
    const existing = await reviewDocSlugs(project)
    slugAvailable = !existing.includes(slug)
    if (replacing) {
      if (slugAvailable) errors.push('doc-not-found')
    } else if (!slugAvailable) {
      errors.push('slug-taken')
    }
  }
  const counts = reviewScriptCounts(html)
  if (counts.scriptCount > 0) warnings.push('scripts-ignored')
  if (counts.inlineHandlerCount > 0) warnings.push('inline-handlers-ignored')

  return {
    valid: errors.length === 0,
    slug,
    replacing,
    title: prepared ? (prepared.title || slug) : slug,
    reviewable: !!(prepared && prepared.reviewable),
    textChars,
    bytes,
    maxBytes: REVIEW_DOC_MAX_BYTES,
    scriptCount: counts.scriptCount,
    inlineHandlerCount: counts.inlineHandlerCount,
    slugAvailable,
    errors,
    warnings,
  }
}

function sendJson(response, status, data) {
  if (response.headersSent) {
    try { response.end() } catch { /* ignore a half-closed response */ }
    return
  }
  const body = JSON.stringify(data)
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  })
  response.end(body)
}

function readJsonBody(request, limit = BODY_LIMIT) {
  return new Promise((resolve, reject) => {
    let size = 0
    let settled = false
    const chunks = []
    const fail = (error) => {
      if (settled) return
      settled = true
      reject(error)
      try { request.destroy() } catch { /* ignore */ }
    }
    request.on('data', (chunk) => {
      if (settled) return
      size += chunk.length
      if (size > limit) {
        fail(Object.assign(new Error('request body too large'), { httpStatus: 413 }))
        return
      }
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
    })
    request.on('end', () => {
      if (settled) return
      settled = true
      if (size === 0) { resolve({}); return }
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))) } catch {
        reject(Object.assign(new Error('invalid JSON body'), { httpStatus: 400 }))
      }
    })
    request.on('error', fail)
  })
}

async function fetchReview(reviewServerUrl, pathname, init = {}) {
  const base = reviewServerUrl.endsWith('/') ? reviewServerUrl : reviewServerUrl + '/'
  const target = new URL(pathname.replace(/^\/+/, ''), base)
  const response = await fetch(target, {
    ...init,
    signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
  })
  const text = await response.text()
  let data
  try { data = text ? JSON.parse(text) : {} } catch { data = undefined }
  return { status: response.status, data, text }
}

function upstreamUnreachable(response, error) {
  sendJson(response, 502, {
    ok: false,
    error: 'review-server-unreachable',
    detail: String((error && error.message) || error),
  })
}

function upstreamInvalid(response, upstream) {
  sendJson(response, 502, {
    ok: false,
    error: 'invalid-review-server-response',
    status: upstream.status,
    body: String(upstream.text || '').slice(0, 400),
  })
}

function standaloneUrl(reviewServerUrl, slug) {
  return reviewServerUrl + '/review/' + encodeURIComponent(slug)
}

function addStandaloneUrls(data, reviewServerUrl) {
  if (!data || !Array.isArray(data.docs)) return data
  return {
    ...data,
    docs: data.docs.map((row) => ({
      ...row,
      standaloneUrl: standaloneUrl(reviewServerUrl, String(row.slug || '')),
    })),
  }
}

async function proxyGet(response, reviewServerUrl, pathname) {
  try {
    const upstream = await fetchReview(reviewServerUrl, pathname)
    if (upstream.data === undefined) {
      upstreamInvalid(response, upstream)
      return
    }
    sendJson(response, upstream.status, upstream.data)
  } catch (error) {
    upstreamUnreachable(response, error)
  }
}

async function proxyWrite(response, reviewServerUrl, pathname, init) {
  try {
    const upstream = await fetchReview(reviewServerUrl, pathname, init)
    if (upstream.data === undefined) {
      upstreamInvalid(response, upstream)
      return
    }
    sendJson(response, upstream.status, upstream.data)
  } catch (error) {
    upstreamUnreachable(response, error)
  }
}

/** Wake one live DSH session with a complete UserMessage; failures never undo a saved note. */
async function notifySession(ctx, sessionId, input) {
  const agents = ctx.get('agents')
  const agent = agents && typeof agents.get === 'function' ? agents.get(sessionId) : undefined
  if (!agent) return { attempted: true, ok: false, sessionId, reason: 'session-not-live' }
  if (typeof agent.followup !== 'function') {
    return { attempted: true, ok: false, sessionId, reason: 'followup-unavailable' }
  }
  try {
    const text = input && input.nodeId
      ? buildPlanFeedbackFollowupText(input)
      : buildFollowupText(input)
    await agent.followup(createFollowupMessage(text))
    return { attempted: true, ok: true, queued: true, sessionId }
  } catch (error) {
    return {
      attempted: true,
      ok: false,
      sessionId,
      reason: 'followup-failed',
      error: String((error && error.message) || error),
    }
  }
}

async function createNote(ctx, response, project, slug, request) {
  let body
  try { body = await readJsonBody(request) } catch (error) {
    sendJson(response, error.httpStatus || 400, { ok: false, error: error.message })
    return
  }

  const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : ''
  // Forward only the note fields; the review server's legacy notification
  // would target the fixed DOC_REVIEW_SESSION_ID from process startup.
  const payload = {
    quote: body.quote,
    start: body.start,
    end: body.end,
    prefix: body.prefix,
    suffix: body.suffix,
    text: body.text,
    notify: false,
  }

  // While the running review server predates `notify:false`, it still POSTs
  // its legacy fixed-session notification before answering. Claim this exact
  // note so that route consumes the claim and stays silent; we then wake the
  // session derived from the DSH UI. The claim is released after the round-trip.
  const releaseLegacyClaim = claimLegacyNotify(slug, body.quote, body.text)
  let upstream
  try {
    upstream = await fetchReview(
      project.reviewServerUrl,
      '/api/reviews/' + encodeURIComponent(slug) + '/notes',
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) },
    )
  } catch (error) {
    upstreamUnreachable(response, error)
    return
  } finally {
    releaseLegacyClaim()
  }
  if (upstream.data === undefined) { upstreamInvalid(response, upstream); return }
  if (upstream.status < 200 || upstream.status >= 300 || !upstream.data.ok) {
    sendJson(response, upstream.status, upstream.data)
    return
  }

  const note = upstream.data.note
  const notification = sessionId
    ? await notifySession(ctx, sessionId, {
      slug,
      note,
      repoRoot: project.repoRoot,
      projectId: project.id,
      projectLabel: project.label,
    })
    : { attempted: false, ok: false, reason: 'no-session-context' }
  sendJson(response, 201, { ...upstream.data, notify: notification })
}

async function summarizeProject(project) {
  const base = { id: project.id, label: project.label }
  try {
    const upstream = await fetchReview(project.reviewServerUrl, '/api/reviews')
    if (upstream.data === undefined) {
      return { ...base, docs: [], open: 0, total: 0, error: 'invalid-review-server-response' }
    }
    if (upstream.status < 200 || upstream.status >= 300 || upstream.data.ok === false) {
      const message = (upstream.data && (upstream.data.error || upstream.data.detail)) || ('HTTP ' + upstream.status)
      return { ...base, docs: [], open: 0, total: 0, error: String(message) }
    }
    const data = addStandaloneUrls(upstream.data, project.reviewServerUrl)
    const docs = Array.isArray(data.docs) ? data.docs : []
    return {
      ...base,
      docs,
      total: docs.length,
      open: docs.reduce((sum, row) => sum + (Number(row.open) || 0), 0),
      error: null,
    }
  } catch (error) {
    return { ...base, docs: [], open: 0, total: 0, error: String((error && error.message) || error) }
  }
}

function sendPlanError(response, error) {
  if (error && (error.code || error.httpStatus)) {
    const payload = {
      ok: false,
      error: error.code || 'plan-error',
      detail: String(error.message || error),
    }
    if (typeof error.currentEtag === 'string') payload.currentEtag = error.currentEtag
    sendJson(response, error.httpStatus || 502, payload)
    return
  }
  sendJson(response, 502, { ok: false, error: 'plan-error', detail: String((error && error.message) || error) })
}

function sendServerError(response, error) {
  sendJson(response, (error && error.httpStatus) || 500, {
    ok: false,
    error: (error && error.code) || 'server-control-failed',
    detail: String((error && (error.detail || error.message)) || error),
  })
}

const PLAN_FEEDBACK_STATUSES = ['open', 'resolved', 'all']

function planFeedbackStatus(url, fallback) {
  const status = url.searchParams.get('status') || fallback
  if (!PLAN_FEEDBACK_STATUSES.includes(status)) {
    throw Object.assign(new Error('status must be open, resolved or all'), {
      code: 'invalid-status',
      httpStatus: 400,
    })
  }
  return status
}

async function createPlanFeedback(ctx, response, project, nodeId, request) {
  let body
  try { body = await readJsonBody(request) } catch (error) {
    sendJson(response, error.httpStatus || 400, { ok: false, error: error.message })
    return
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    sendJson(response, 400, { ok: false, error: 'invalid-json-body' })
    return
  }
  if (typeof body.text !== 'string' || body.text.trim() === '') {
    sendJson(response, 400, { ok: false, error: 'text-required' })
    return
  }
  const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : ''
  let upstream
  try {
    upstream = await fetchReview(
      project.reviewServerUrl,
      '/api/plan-feedback/' + encodeURIComponent(nodeId) + '/notes',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: body.text, notify: false }),
      },
    )
  } catch (error) {
    upstreamUnreachable(response, error)
    return
  }
  if (upstream.data === undefined) { upstreamInvalid(response, upstream); return }
  if (upstream.status < 200 || upstream.status >= 300 || !upstream.data.ok) {
    sendJson(response, upstream.status, upstream.data)
    return
  }
  let nodeTitle = ''
  try {
    const current = await readPlanNode(project.repoRoot, nodeId)
    nodeTitle = (current.node && current.node.title) || ''
  } catch {
    // The title only enriches the followup; the saved feedback is authoritative.
  }
  const notification = sessionId
    ? await notifySession(ctx, sessionId, {
      nodeId,
      nodeTitle,
      note: upstream.data.note,
      repoRoot: project.repoRoot,
      projectId: project.id,
      projectLabel: project.label,
    })
    : { attempted: false, ok: false, reason: 'no-session-context' }
  sendJson(response, 201, { ...upstream.data, notify: notification })
}

async function routePlan(ctx, project, parts, method, url, request, response) {
  if (!parts.length) { sendJson(response, 404, { ok: false, error: 'not-found' }); return }

  if (parts.length === 1 && parts[0] === 'tree') {
    if (method !== 'GET') { sendJson(response, 405, { ok: false, error: 'method-not-allowed' }); return }
    try {
      const tree = await readPlanTree(project.repoRoot)
      if (!tree) {
        sendJson(response, 200, { ok: true, available: false })
        return
      }
      sendJson(response, 200, { ok: true, available: true, ...tree })
    } catch (error) {
      sendPlanError(response, error)
    }
    return
  }

  if (parts.length === 1 && parts[0] === 'regenerate') {
    if (method !== 'POST') { sendJson(response, 405, { ok: false, error: 'method-not-allowed' }); return }
    try {
      const result = await runPlanWriter(project, { action: 'regenerate' })
      sendJson(response, 200, {
        ok: true,
        action: 'regenerate',
        generated: Array.isArray(result.generated) ? result.generated : [],
      })
    } catch (error) {
      sendPlanError(response, error)
    }
    return
  }

  if (parts.length === 1 && parts[0] === 'feedback') {
    if (method !== 'GET') { sendJson(response, 405, { ok: false, error: 'method-not-allowed' }); return }
    let status
    try { status = planFeedbackStatus(url, 'open') } catch (error) {
      sendPlanError(response, error)
      return
    }
    await proxyGet(response, project.reviewServerUrl, '/api/plan-feedback?status=' + encodeURIComponent(status))
    return
  }

  if (parts[0] !== 'node' || parts.length < 2) {
    sendJson(response, 404, { ok: false, error: 'not-found' })
    return
  }

  const nodeId = parts[1]
  if (parts.length === 2) {
    if (method === 'GET') {
      try {
        const data = await readPlanNode(project.repoRoot, nodeId)
        sendJson(response, 200, { ok: true, available: true, ...data })
      } catch (error) {
        sendPlanError(response, error)
      }
      return
    }
    if (method !== 'POST') { sendJson(response, 405, { ok: false, error: 'method-not-allowed' }); return }
    let body
    try { body = await readJsonBody(request) } catch (error) {
      sendJson(response, error.httpStatus || 400, { ok: false, error: error.message })
      return
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      sendJson(response, 400, { ok: false, error: 'invalid-json-body' })
      return
    }
    try {
      for (const key of Object.keys(body)) {
        if (key !== 'etag' && !PLAN_EDIT_FIELDS.includes(key)) {
          throw Object.assign(new Error('unexpected field: ' + key), {
            code: 'invalid-plan-patch',
            httpStatus: 400,
          })
        }
      }
      const etag = typeof body.etag === 'string' ? body.etag.trim() : ''
      if (etag === '') {
        throw Object.assign(new Error('etag is required; read the node before updating'), {
          code: 'plan-etag-required',
          httpStatus: 400,
        })
      }
      const patchInput = {}
      for (const key of PLAN_EDIT_FIELDS) {
        if (Object.prototype.hasOwnProperty.call(body, key)) patchInput[key] = body[key]
      }
      const patch = sanitizePlanPatch(patchInput)
      const result = await runPlanWriter(project, { action: 'update', nodeId, etag, patch })
      const fresh = await readPlanNode(project.repoRoot, nodeId)
      sendJson(response, 200, {
        ok: true,
        action: 'update',
        node: fresh.node,
        frontmatter: fresh.frontmatter,
        etag: fresh.etag,
        changed: result.changed || {},
        generated: Array.isArray(result.generated) ? result.generated : [],
      })
    } catch (error) {
      sendPlanError(response, error)
    }
    return
  }

  if (parts[2] !== 'feedback') { sendJson(response, 404, { ok: false, error: 'not-found' }); return }

  if (parts.length === 3) {
    if (method === 'GET') {
      let status
      try { status = planFeedbackStatus(url, 'all') } catch (error) {
        sendPlanError(response, error)
        return
      }
      await proxyGet(
        response,
        project.reviewServerUrl,
        '/api/plan-feedback/' + encodeURIComponent(nodeId) + '?status=' + encodeURIComponent(status),
      )
      return
    }
    if (method === 'POST') {
      await createPlanFeedback(ctx, response, project, nodeId, request)
      return
    }
    sendJson(response, 405, { ok: false, error: 'method-not-allowed' })
    return
  }

  const noteId = parts[3]
  if (parts.length === 4) {
    if (method !== 'DELETE') { sendJson(response, 405, { ok: false, error: 'method-not-allowed' }); return }
    try {
      const upstream = await fetchReview(
        project.reviewServerUrl,
        '/api/plan-feedback/' + encodeURIComponent(nodeId) + '/notes/' + encodeURIComponent(noteId),
        { method: 'DELETE' },
      )
      if (upstream.data === undefined) { upstreamInvalid(response, upstream); return }
      sendJson(response, upstream.status, upstream.data)
    } catch (error) {
      upstreamUnreachable(response, error)
    }
    return
  }

  if (parts.length === 5 && parts[4] === 'status') {
    if (method !== 'POST') { sendJson(response, 405, { ok: false, error: 'method-not-allowed' }); return }
    let body
    try { body = await readJsonBody(request) } catch (error) {
      sendJson(response, error.httpStatus || 400, { ok: false, error: error.message })
      return
    }
    await proxyWrite(
      response,
      project.reviewServerUrl,
      '/api/plan-feedback/' + encodeURIComponent(nodeId) + '/notes/' + encodeURIComponent(noteId) + '/status',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: body && body.status }),
      },
    )
    return
  }

  sendJson(response, 404, { ok: false, error: 'not-found' })
}

async function route(ctx, options, request, response) {
  const url = new URL(request.url || '/', 'http://127.0.0.1')
  let rest = url.pathname
  if (rest === API_PREFIX) rest = ''
  else if (rest.startsWith(API_PREFIX + '/')) rest = rest.slice(API_PREFIX.length)
  else { sendJson(response, 404, { ok: false, error: 'not-found' }); return }

  let segments
  try {
    segments = rest.split('/').filter(Boolean).map(decodeURIComponent)
  } catch {
    sendJson(response, 400, { ok: false, error: 'bad-path-encoding' })
    return
  }
  const method = String(request.method || 'GET').toUpperCase()
  const { projects } = options
  const defaultProject = projects[0]

  if (segments.length === 1 && segments[0] === 'projects') {
    if (method !== 'GET') { sendJson(response, 405, { ok: false, error: 'method-not-allowed' }); return }
    const summaries = await Promise.all(projects.map((project) => summarizeProject(project)))
    sendJson(response, 200, { ok: true, projects: summaries })
    return
  }

  if (segments.length === 1 && segments[0] === 'servers') {
    if (method !== 'GET') { sendJson(response, 405, { ok: false, error: 'method-not-allowed' }); return }
    try {
      const servers = await options.servers.statusAll()
      sendJson(response, 200, { ok: true, servers })
    } catch (error) {
      sendServerError(response, error)
    }
    return
  }

  if (segments.length === 1 && segments[0] === 'inbox') {
    if (method !== 'GET') { sendJson(response, 405, { ok: false, error: 'method-not-allowed' }); return }
    await proxyGet(response, defaultProject.reviewServerUrl, '/api/reviews/inbox' + url.search)
    return
  }

  let project
  let docSegments
  if (segments[0] === 'projects') {
    if (segments.length < 2) { sendJson(response, 404, { ok: false, error: 'unknown-project' }); return }
    project = projects.find((entry) => entry.id === segments[1])
    if (!project) { sendJson(response, 404, { ok: false, error: 'unknown-project' }); return }
    const tail = segments.slice(2)
    if (tail.length === 1 && tail[0] === 'inbox') {
      if (method !== 'GET') { sendJson(response, 405, { ok: false, error: 'method-not-allowed' }); return }
      await proxyGet(response, project.reviewServerUrl, '/api/reviews/inbox' + url.search)
      return
    }
    if (tail[0] === 'server') {
      if (tail.length === 1) {
        if (method !== 'GET') { sendJson(response, 405, { ok: false, error: 'method-not-allowed' }); return }
        try {
          sendJson(response, 200, { ok: true, server: await options.servers.status(project.id) })
        } catch (error) {
          sendServerError(response, error)
        }
        return
      }
      if (tail.length === 2 && (tail[1] === 'start' || tail[1] === 'stop')) {
        if (method !== 'POST') { sendJson(response, 405, { ok: false, error: 'method-not-allowed' }); return }
        try {
          const server = tail[1] === 'start'
            ? await options.servers.start(project.id)
            : await options.servers.stop(project.id)
          sendJson(response, 200, { ok: true, server })
        } catch (error) {
          sendServerError(response, error)
        }
        return
      }
      sendJson(response, 404, { ok: false, error: 'not-found' })
      return
    }
    if (tail[0] === 'plan') {
      await routePlan(ctx, project, tail.slice(1), method, url, request, response)
      return
    }
    if (tail[0] !== 'docs') { sendJson(response, 404, { ok: false, error: 'not-found' }); return }
    docSegments = tail.slice(1)
  } else if (segments[0] === 'docs') {
    project = defaultProject
    docSegments = segments.slice(1)
  } else {
    sendJson(response, 404, { ok: false, error: 'not-found' })
    return
  }

  const reviewServerUrl = project.reviewServerUrl

  if (docSegments.length === 1 && docSegments[0] === '_preflight') {
    if (method !== 'POST') { sendJson(response, 405, { ok: false, error: 'method-not-allowed' }); return }
    let body
    try { body = await readJsonBody(request, REVIEW_DOC_BODY_LIMIT) } catch (error) {
      sendJson(response, error.httpStatus || 400, { ok: false, error: error.message })
      return
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      sendJson(response, 400, { ok: false, error: 'invalid-json-body' })
      return
    }
    try {
      const result = await preflightReviewDocument(project, body)
      sendJson(response, 200, { ok: true, ...result })
    } catch (error) {
      sendJson(response, 500, { ok: false, error: 'preflight-failed', detail: String((error && error.message) || error) })
    }
    return
  }

  if (docSegments.length === 1 && docSegments[0] === '_project-files') {
    if (method !== 'GET') { sendJson(response, 405, { ok: false, error: 'method-not-allowed' }); return }
    try {
      const files = await projectReviewCandidates(project)
      sendJson(response, 200, { ok: true, files })
    } catch (error) {
      sendJson(response, 500, { ok: false, error: 'project-files-failed', detail: String((error && error.message) || error) })
    }
    return
  }

  if (docSegments.length === 1 && docSegments[0] === '_project-file') {
    if (method !== 'POST') { sendJson(response, 405, { ok: false, error: 'method-not-allowed' }); return }
    let body
    try { body = await readJsonBody(request) } catch (error) {
      sendJson(response, error.httpStatus || 400, { ok: false, error: error.message })
      return
    }
    try {
      const resolved = readProjectReviewFile(project, body && body.path)
      const info = await stat(resolved.absolute)
      if (!info.isFile()) { sendJson(response, 400, { ok: false, error: 'project document is not a file' }); return }
      if (info.size > REVIEW_DOC_MAX_BYTES) {
        sendJson(response, 413, { ok: false, error: 'project document is larger than 2 MiB' })
        return
      }
      const html = await readFile(resolved.absolute, 'utf8')
      sendJson(response, 200, { ok: true, path: resolved.relative, bytes: info.size, html })
    } catch (error) {
      const status = (error && error.httpStatus) || (error && error.code === 'ENOENT' ? 404 : 500)
      sendJson(response, status, { ok: false, error: status === 404 ? 'project document not found' : String((error && error.message) || error) })
    }
    return
  }

  if (docSegments.length === 1 && docSegments[0] === '_add') {
    if (method !== 'POST') { sendJson(response, 405, { ok: false, error: 'method-not-allowed' }); return }
    let body
    try { body = await readJsonBody(request, REVIEW_DOC_BODY_LIMIT) } catch (error) {
      sendJson(response, error.httpStatus || 400, { ok: false, error: error.message })
      return
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      sendJson(response, 400, { ok: false, error: 'invalid-json-body' })
      return
    }
    try {
      const preflight = await preflightReviewDocument(project, body)
      if (!preflight.valid) {
        sendJson(response, preflight.errors.includes('slug-taken') ? 409 : 400, {
          ok: false,
          error: 'invalid-review-document',
          detail: preflight.errors.join(', '),
          ...preflight,
        })
        return
      }
      const directory = reviewDocsDir(project)
      const fileName = preflight.slug + '-review.html'
      const target = path.resolve(directory, fileName)
      if (!target.startsWith(path.resolve(directory) + path.sep)) {
        sendJson(response, 400, { ok: false, error: 'invalid-doc-slug' })
        return
      }
      try {
        await mkdir(directory, { recursive: true })
        await writeFile(target, body.html, { encoding: 'utf8', flag: 'wx' })
      } catch (error) {
        if (error && error.code === 'EEXIST') {
          sendJson(response, 409, { ok: false, error: 'slug-taken' })
          return
        }
        throw error
      }
      sendJson(response, 201, {
        ok: true,
        document: {
          slug: preflight.slug,
          title: preflight.title,
          notes: 0,
          open: 0,
          url: '/review/' + encodeURIComponent(preflight.slug),
        },
        path: 'docs/architecture/review/' + fileName,
        textChars: preflight.textChars,
        warnings: preflight.warnings,
      })
    } catch (error) {
      sendJson(response, 500, { ok: false, error: 'write-document-failed', detail: String((error && error.message) || error) })
    }
    return
  }

  if (docSegments.length === 0) {
    if (method !== 'GET') { sendJson(response, 405, { ok: false, error: 'method-not-allowed' }); return }
    const summary = await summarizeProject(project)
    if (summary.error) { sendJson(response, 502, { ok: false, error: 'review-server-unreachable', detail: summary.error }); return }
    sendJson(response, 200, { ok: true, docs: summary.docs, total: summary.total, open: summary.open })
    return
  }

  const slug = docSegments[0]
  if (!isSlug(slug)) { sendJson(response, 400, { ok: false, error: 'invalid-doc-slug' }); return }
  const encodedSlug = encodeURIComponent(slug)

  if (docSegments.length === 1) {
    if (method === 'DELETE') {
      await proxyWrite(response, reviewServerUrl, '/api/reviews/' + encodedSlug, { method: 'DELETE' })
      return
    }
    if (method !== 'GET') { sendJson(response, 405, { ok: false, error: 'method-not-allowed' }); return }
    await proxyGet(response, reviewServerUrl, '/api/reviews/' + encodedSlug)
    return
  }

  if (docSegments.length === 2 && docSegments[1] === '_rename') {
    if (method !== 'POST') { sendJson(response, 405, { ok: false, error: 'method-not-allowed' }); return }
    let body
    try { body = await readJsonBody(request) } catch (error) {
      sendJson(response, error.httpStatus || 400, { ok: false, error: error.message })
      return
    }
    const nextSlug = typeof body.slug === 'string' ? body.slug.trim() : ''
    if (!isSlug(nextSlug)) { sendJson(response, 400, { ok: false, error: 'invalid-doc-slug' }); return }
    await proxyWrite(
      response,
      reviewServerUrl,
      '/api/reviews/' + encodedSlug + '/rename',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ slug: nextSlug }),
      },
    )
    return
  }

  if (docSegments.length === 2 && docSegments[1] === '_replace') {
    if (method !== 'POST') { sendJson(response, 405, { ok: false, error: 'method-not-allowed' }); return }
    let body
    try { body = await readJsonBody(request, REVIEW_DOC_BODY_LIMIT) } catch (error) {
      sendJson(response, error.httpStatus || 400, { ok: false, error: error.message })
      return
    }
    try {
      const preflight = await preflightReviewDocument(project, {
        slug,
        html: body.html,
        replace: true,
      })
      if (!preflight.valid) {
        sendJson(response, preflight.errors.includes('doc-not-found') ? 404 : 400, {
          ok: false,
          error: 'invalid-review-document',
          detail: preflight.errors.join(', '),
          ...preflight,
        })
        return
      }
      await proxyWrite(
        response,
        reviewServerUrl,
        '/api/reviews/' + encodedSlug + '/replace',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ html: body.html }),
        },
      )
    } catch (error) {
      sendJson(response, 500, { ok: false, error: 'replace-document-failed', detail: String((error && error.message) || error) })
    }
    return
  }

  if (docSegments.length === 2 && docSegments[1] === 'document') {
    if (method !== 'GET') { sendJson(response, 405, { ok: false, error: 'method-not-allowed' }); return }
    try {
      const upstream = await fetchReview(reviewServerUrl, '/review/' + encodedSlug)
      if (upstream.status !== 200) {
        sendJson(response, upstream.status, upstream.data ?? { ok: false, error: 'review-page-unavailable' })
        return
      }
      const doc = prepareDocument(upstream.text)
      sendJson(response, 200, {
        ok: true,
        projectId: project.id,
        slug,
        title: doc.title || slug,
        html: doc.html,
        css: doc.css,
        reviewable: doc.reviewable,
        bytes: doc.bytes,
      })
    } catch (error) { upstreamUnreachable(response, error) }
    return
  }

  if (docSegments.length === 2 && docSegments[1] === 'notes') {
    if (method !== 'POST') { sendJson(response, 405, { ok: false, error: 'method-not-allowed' }); return }
    await createNote(ctx, response, project, slug, request)
    return
  }

  if (docSegments.length === 3 && docSegments[1] === 'notes') {
    if (method !== 'DELETE') { sendJson(response, 405, { ok: false, error: 'method-not-allowed' }); return }
    await proxyWrite(
      response,
      reviewServerUrl,
      '/api/reviews/' + encodedSlug + '/notes/' + encodeURIComponent(docSegments[2]),
      { method: 'DELETE' },
    )
    return
  }

  if (docSegments.length === 4 && docSegments[1] === 'notes' && docSegments[3] === 'status') {
    if (method !== 'POST') { sendJson(response, 405, { ok: false, error: 'method-not-allowed' }); return }
    let body
    try { body = await readJsonBody(request) } catch (error) {
      sendJson(response, error.httpStatus || 400, { ok: false, error: error.message })
      return
    }
    await proxyWrite(
      response,
      reviewServerUrl,
      '/api/reviews/' + encodedSlug + '/notes/' + encodeURIComponent(docSegments[2]) + '/status',
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: body.status }) },
    )
    return
  }

  sendJson(response, 404, { ok: false, error: 'not-found' })
}

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {{ reviewServerUrl?: string, repoRoot?: string, serverStateDir?: string, server?: {script?: string, python?: string, args?: string[]}, projects?: Array<{id: string, label?: string, reviewServerUrl?: string, repoRoot?: string, server?: {script?: string, python?: string, args?: string[]}}> }} [config]
 */
export function apply(ctx, config = {}) {
  const webServer = ctx.get('webServer')
  if (!webServer || typeof webServer.register !== 'function') {
    console.warn('[dsh-doc-review] webServer.register unavailable; no review API registered')
    return
  }
  const projects = normalizeProjects(config)
  const servers = createServerController({
    projects,
    stateDir: typeof config.serverStateDir === 'string' && config.serverStateDir.trim() !== ''
      ? config.serverStateDir.trim()
      : undefined,
  })

  // Agent-facing surface: the tools make notes visible without a shell, and
  // the runtime skill adds one short routing description to the session's
  // skill catalog. Both use the same projects + review-server proxy as the UI.
  // The plan-tree tools are read-only and read the same tree/node sources as
  // the Task tree routes; they never write plan files or run gen.py.
  const tools = ctx.get('tools')
  if (tools && typeof tools.register === 'function') {
    for (const tool of [
      ...createDocReviewTools({ projects, fetchReview, standaloneUrl, prepareDocument }),
      ...createPlanTools({ projects, fetchReview, runPlanWriter }),
    ]) {
      ctx.effect(() => tools.register(tool), 'dsh-doc-review: tool ' + tool.name)
    }
  } else {
    console.warn('[dsh-doc-review] tools service unavailable; agent tools not registered')
  }
  const skills = ctx.get('skills')
  if (skills && typeof skills.register === 'function') {
    ctx.effect(() => skills.register(DOC_REVIEW_SKILL), 'dsh-doc-review: doc-review skill')
    ctx.effect(() => skills.register(PLAN_TREE_SKILL), 'dsh-doc-review: plan-tree skill')
  } else {
    console.warn('[dsh-doc-review] skills service unavailable; agent skills not registered')
  }

  // No `auth` value: the webServer default is `required`, so only a live DSH
  // Peer (the authenticated WebUI session or its LAN/Tailscale proxy) can call
  // this route. Never add `anonymous` here.
  ctx.effect(() => webServer.register({
    kind: 'prefix',
    path: API_PREFIX,
    auth: 'required',
    handler: (request, response) => route(ctx, { projects, servers }, request, response).catch((error) => {
      console.warn('[dsh-doc-review] API handler failed:', error)
      sendJson(response, 500, { ok: false, error: 'internal-error' })
    }),
  }), 'dsh-doc-review: authenticated review API')

  console.log(`[dsh-doc-review] UI API ready at ${API_PREFIX} -> ${projects
    .map((project) => `${project.id} (${project.reviewServerUrl})`).join(', ')}`)
}
