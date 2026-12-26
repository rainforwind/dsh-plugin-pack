import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'

import { apply } from '../lib/index.js'
import { consumeLegacyNotify } from '../lib/model.js'

const SLUG = 'ui-data-foundation'
const LIVE = 'session-live'
const HTML = '<!doctype html><html><head><title>Review</title><style>.doc h1{color:red}:root{--bg:#fff}</style></head><body><article class="doc"><h1>Hello</h1></article><script>window.__DOC_REVIEW__={};</script></body></html>'

function makeHarness() {
  const routes = new Map()
  const followups = []
  const ctx = {
    get(name) {
      if (name === 'webServer') {
        return {
          register(route) { routes.set(route.path, route); return () => {} },
        }
      }
      if (name === 'agents') {
        return {
          get(id) {
            if (id !== LIVE) return undefined
            return { followup: async (message) => { followups.push(message) } }
          },
        }
      }
      return undefined
    },
    effect(fn) { return fn() },
  }
  apply(ctx, { reviewServerUrl: 'http://review.test', repoRoot: '/repo' })
  const route = routes.get('/zyagent-doc-review/api')
  assert.ok(route, 'API route registered')
  return { route, followups }
}

function call(route, { method = 'GET', url, body }) {
  return new Promise((resolve, reject) => {
    const request = new EventEmitter()
    request.method = method
    request.url = url
    const response = {
      status: null,
      headers: null,
      body: '',
      headersSent: false,
      writeHead(status, headers) { this.status = status; this.headers = headers; this.headersSent = true; return this },
      end(body) { this.body = body || ''; resolve(this) },
    }
    try { Promise.resolve(route.handler(request, response)).catch(reject) } catch (error) { reject(error) }
    process.nextTick(() => {
      if (body !== undefined) request.emit('data', typeof body === 'string' ? body : JSON.stringify(body))
      request.emit('end')
    })
  })
}

function installFetch(t, responders) {
  const calls = []
  const original = globalThis.fetch
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input))
    const body = init.body ? JSON.parse(String(init.body)) : undefined
    calls.push({ pathname: url.pathname, method: String(init.method || 'GET').toUpperCase(), body })
    const responder = responders(url.pathname, init, body)
    if (responder === undefined) throw new Error('unexpected fetch ' + url.pathname)
    return new Response(JSON.stringify(responder.body), {
      status: responder.status ?? 200,
      headers: { 'content-type': 'application/json' },
    })
  }
  t.after(() => { globalThis.fetch = original })
  return calls
}

test('routes are registered as an authenticated prefix', () => {
  const { route } = makeHarness()
  assert.equal(route.kind, 'prefix')
  assert.equal(route.auth, 'required')
})

test('creating a note writes via the review server, suppresses its fixed-env notify and wakes the given session', async (t) => {
  const { route, followups } = makeHarness()
  let legacyClaimWasConsumed = false
  const calls = installFetch(t, (pathname) => {
    if (pathname === '/api/reviews/' + SLUG + '/notes') {
      // Simulate the on-disk server still posting to the legacy notify route
      // before answering: the DSH UI host has claimed this exact note.
      legacyClaimWasConsumed = consumeLegacyNotify(SLUG, 'Q', 'T')
      return { status: 201, body: { ok: true, note: { id: 'n-1', quote: 'Q', text: 'T', status: 'open' }, notify: { attempted: false } } }
    }
    return undefined
  })

  const response = await call(route, {
    method: 'POST',
    url: '/zyagent-doc-review/api/docs/' + SLUG + '/notes',
    body: { quote: 'Q', start: 1, end: 2, prefix: '', suffix: '', text: 'T', sessionId: LIVE },
  })

  assert.equal(response.status, 201)
  const payload = JSON.parse(response.body)
  assert.equal(payload.ok, true)
  assert.equal(payload.notify.ok, true)
  assert.equal(payload.notify.queued, true)
  assert.equal(payload.notify.sessionId, LIVE)

  const upstream = calls.find((entry) => entry.pathname.endsWith('/notes'))
  assert.equal(upstream.body.notify, false)
  assert.equal('sessionId' in upstream.body, false, 'sessionId is not forwarded to the review server')
  assert.equal(legacyClaimWasConsumed, true, 'one legacy notification is claimed while the save is in flight')
  assert.equal(consumeLegacyNotify(SLUG, 'Q', 'T'), false, 'the claim is not left behind after the round-trip')

  assert.equal(followups.length, 1)
  const message = followups[0]
  assert.equal(message.role, 'user')
  assert.equal(typeof message.id, 'string')
  assert.equal(message.content[0].type, 'text')
  assert.match(message.content[0].text, /ui-data-foundation/)
  assert.match(message.content[0].text, /n-1/)
  assert.match(message.content[0].text, /\/repo/)
  assert.equal(message.source.kind, 'doc-review')
})

test('without a session context the note still saves and no followup is sent', async (t) => {
  const { route, followups } = makeHarness()
  installFetch(t, (pathname) => {
    if (pathname === '/api/reviews/' + SLUG + '/notes') {
      return { status: 201, body: { ok: true, note: { id: 'n-2', quote: 'Q', text: 'T', status: 'open' } } }
    }
    return undefined
  })

  const response = await call(route, {
    method: 'POST',
    url: '/zyagent-doc-review/api/docs/' + SLUG + '/notes',
    body: { quote: 'Q', start: 1, end: 2, text: 'T' },
  })
  assert.equal(response.status, 201)
  const payload = JSON.parse(response.body)
  assert.equal(payload.notify.attempted, false)
  assert.equal(payload.notify.reason, 'no-session-context')
  assert.equal(followups.length, 0)
})

test('a non-live session is reported without losing the saved note', async (t) => {
  const { route, followups } = makeHarness()
  installFetch(t, (pathname) => {
    if (pathname === '/api/reviews/' + SLUG + '/notes') {
      return { status: 201, body: { ok: true, note: { id: 'n-3', quote: 'Q', text: 'T', status: 'open' } } }
    }
    return undefined
  })

  const response = await call(route, {
    method: 'POST',
    url: '/zyagent-doc-review/api/docs/' + SLUG + '/notes',
    body: { quote: 'Q', start: 1, end: 2, text: 'T', sessionId: 'session-missing' },
  })
  assert.equal(response.status, 201)
  const payload = JSON.parse(response.body)
  assert.equal(payload.notify.attempted, true)
  assert.equal(payload.notify.ok, false)
  assert.equal(payload.notify.reason, 'session-not-live')
  assert.equal(followups.length, 0)
})

test('the document route returns a scoped, script-free presentation fragment', async (t) => {
  const { route } = makeHarness()
  installFetch(t, (pathname) => {
    if (pathname === '/review/' + SLUG) {
      return { status: 200, body: HTML, text: HTML }
    }
    return undefined
  })
  // The fake Response JSON-encodes body above; this route reads response.text().
  // Replace fetch with one that returns the HTML as text for /review/.
  globalThis.fetch = async () => new Response(HTML, { status: 200, headers: { 'content-type': 'text/html' } })

  const response = await call(route, { url: '/zyagent-doc-review/api/docs/' + SLUG + '/document' })
  assert.equal(response.status, 200)
  const payload = JSON.parse(response.body)
  assert.equal(payload.ok, true)
  assert.equal(payload.reviewable, true)
  assert.ok(payload.html.includes('<article class="doc">'))
  assert.ok(!payload.html.includes('<script'))
  assert.ok(payload.css.includes('.zyr-doc-scope .doc h1'))
  assert.ok(payload.css.includes('--dsw-alias-bg-base'))
  assert.ok(!payload.css.includes(':root'))
})

test('the docs list adds a standalone fallback URL', async (t) => {
  const { route } = makeHarness()
  installFetch(t, (pathname) => {
    if (pathname === '/api/reviews') {
      return { status: 200, body: { ok: true, docs: [{ slug: SLUG, title: 'x', notes: 0, open: 0 }] } }
    }
    return undefined
  })
  const response = await call(route, { url: '/zyagent-doc-review/api/docs' })
  assert.equal(response.status, 200)
  const payload = JSON.parse(response.body)
  assert.equal(payload.docs[0].standaloneUrl, 'http://review.test/review/' + SLUG)
})

test('the legacy notify route stays silent for a claimed UI note and follows up unclaimed notes', async () => {
  const notify = await import('../../../zyagent/projects/dsh-doc-review-notify/index.js')
  const routes = new Map()
  const followups = []
  const ctx = {
    get(name) {
      if (name === 'webServer') return { register(route) { routes.set(route.path, route); return () => {} } }
      if (name === 'agents') return { get(id) { return id === 'session-fixed' ? { followup: async (message) => { followups.push(message) } } : undefined } }
      return undefined
    },
    effect(fn) { return fn() },
  }
  notify.apply(ctx)
  const route = routes.get('/zyagent-doc-review/notify')
  assert.ok(route)

  const body = { sessionId: 'session-fixed', doc: SLUG, noteId: 'n-1', quote: 'Q', text: 'T' }
  const { claimLegacyNotify } = await import('../lib/model.js')
  claimLegacyNotify(SLUG, 'Q', 'T')

  let response = await call(route, { method: 'POST', url: '/zyagent-doc-review/notify', body })
  assert.equal(response.status, 200)
  assert.equal(JSON.parse(response.body).suppressed, true)
  assert.equal(followups.length, 0)

  response = await call(route, { method: 'POST', url: '/zyagent-doc-review/notify', body })
  assert.equal(response.status, 200)
  assert.equal(JSON.parse(response.body).queued, true)
  assert.equal(followups.length, 1)
  assert.equal(followups[0].role, 'user')
})
