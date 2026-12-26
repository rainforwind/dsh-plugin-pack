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

import {
  buildFollowupText,
  claimLegacyNotify,
  createFollowupMessage,
  prepareDocument,
} from './model.js'

export const name = 'zyagent-doc-review'

const API_PREFIX = '/zyagent-doc-review/api'
const DEFAULT_REVIEW_SERVER_URL = 'http://100.64.0.1:12627'
const DEFAULT_REPO_ROOT = '/Users/zhou/workspace/zyagent'
const BODY_LIMIT = 128 * 1024
const UPSTREAM_TIMEOUT_MS = 12000

/**
 * @param {Record<string, unknown>} [config]
 * @returns {string}
 */
function normalizeBaseUrl(config) {
  const raw = config && typeof config.reviewServerUrl === 'string' ? config.reviewServerUrl.trim() : ''
  if (raw === '') return DEFAULT_REVIEW_SERVER_URL
  return raw.replace(/\/+$/, '')
}

function isSlug(value) {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,100}$/.test(value)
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

function readJsonBody(request) {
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
      if (size > BODY_LIMIT) {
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
    await agent.followup(createFollowupMessage(buildFollowupText(input)))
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

async function createNote(ctx, response, reviewServerUrl, repoRoot, slug, request) {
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
      reviewServerUrl,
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
    ? await notifySession(ctx, sessionId, { slug, note, repoRoot })
    : { attempted: false, ok: false, reason: 'no-session-context' }
  sendJson(response, 201, { ...upstream.data, notify: notification })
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
  const { reviewServerUrl, repoRoot } = options

  if (segments.length === 1 && segments[0] === 'inbox') {
    if (method !== 'GET') { sendJson(response, 405, { ok: false, error: 'method-not-allowed' }); return }
    await proxyGet(response, reviewServerUrl, '/api/reviews/inbox' + url.search)
    return
  }

  if (segments[0] !== 'docs') { sendJson(response, 404, { ok: false, error: 'not-found' }); return }

  if (segments.length === 1) {
    if (method !== 'GET') { sendJson(response, 405, { ok: false, error: 'method-not-allowed' }); return }
    try {
      const upstream = await fetchReview(reviewServerUrl, '/api/reviews')
      if (upstream.data === undefined) { upstreamInvalid(response, upstream); return }
      sendJson(response, upstream.status, addStandaloneUrls(upstream.data, reviewServerUrl))
    } catch (error) { upstreamUnreachable(response, error) }
    return
  }

  const slug = segments[1]
  if (!isSlug(slug)) { sendJson(response, 400, { ok: false, error: 'invalid-doc-slug' }); return }
  const encodedSlug = encodeURIComponent(slug)

  if (segments.length === 2) {
    if (method !== 'GET') { sendJson(response, 405, { ok: false, error: 'method-not-allowed' }); return }
    await proxyGet(response, reviewServerUrl, '/api/reviews/' + encodedSlug)
    return
  }

  if (segments.length === 3 && segments[2] === 'document') {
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

  if (segments.length === 3 && segments[2] === 'notes') {
    if (method !== 'POST') { sendJson(response, 405, { ok: false, error: 'method-not-allowed' }); return }
    await createNote(ctx, response, reviewServerUrl, repoRoot, slug, request)
    return
  }

  if (segments.length === 4 && segments[2] === 'notes') {
    if (method !== 'DELETE') { sendJson(response, 405, { ok: false, error: 'method-not-allowed' }); return }
    await proxyWrite(
      response,
      reviewServerUrl,
      '/api/reviews/' + encodedSlug + '/notes/' + encodeURIComponent(segments[3]),
      { method: 'DELETE' },
    )
    return
  }

  if (segments.length === 5 && segments[2] === 'notes' && segments[4] === 'status') {
    if (method !== 'POST') { sendJson(response, 405, { ok: false, error: 'method-not-allowed' }); return }
    let body
    try { body = await readJsonBody(request) } catch (error) {
      sendJson(response, error.httpStatus || 400, { ok: false, error: error.message })
      return
    }
    await proxyWrite(
      response,
      reviewServerUrl,
      '/api/reviews/' + encodedSlug + '/notes/' + encodeURIComponent(segments[3]) + '/status',
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: body.status }) },
    )
    return
  }

  sendJson(response, 404, { ok: false, error: 'not-found' })
}

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {{ reviewServerUrl?: string, repoRoot?: string }} [config]
 */
export function apply(ctx, config = {}) {
  const webServer = ctx.get('webServer')
  if (!webServer || typeof webServer.register !== 'function') {
    console.warn('[zyagent-doc-review] webServer.register unavailable; no review API registered')
    return
  }
  const reviewServerUrl = normalizeBaseUrl(config)
  const repoRoot = typeof config.repoRoot === 'string' && config.repoRoot.trim() !== ''
    ? config.repoRoot.trim()
    : DEFAULT_REPO_ROOT

  // No `auth` value: the webServer default is `required`, so only a live DSH
  // Peer (the authenticated WebUI session or its LAN/Tailscale proxy) can call
  // this route. Never add `anonymous` here.
  ctx.effect(() => webServer.register({
    kind: 'prefix',
    path: API_PREFIX,
    auth: 'required',
    handler: (request, response) => route(ctx, { reviewServerUrl, repoRoot }, request, response).catch((error) => {
      console.warn('[zyagent-doc-review] API handler failed:', error)
      sendJson(response, 500, { ok: false, error: 'internal-error' })
    }),
  }), 'zyagent-doc-review: authenticated review API')

  console.log(`[zyagent-doc-review] UI API ready at ${API_PREFIX} -> ${reviewServerUrl}`)
}
