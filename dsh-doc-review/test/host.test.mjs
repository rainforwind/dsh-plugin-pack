import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { apply, normalizeProjects } from '../lib/index.js'
import { consumeLegacyNotify } from '../lib/model.js'

const SLUG = 'ui-data-foundation'
const LIVE = 'session-live'
const HTML = '<!doctype html><html><head><title>Review</title><style>.doc h1{color:red}:root{--bg:#fff}</style></head><body><article class="doc"><h1>Hello</h1></article><script>window.__DOC_REVIEW__={};</script></body></html>'

function makeHarness(config = { reviewServerUrl: 'http://review.test', repoRoot: '/repo' }) {
  const routes = new Map()
  const followups = []
  const tools = []
  const skills = []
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
      if (name === 'tools') {
        return {
          register(tool) { tools.push(tool); return () => {} },
        }
      }
      if (name === 'skills') {
        return {
          register(skill) { skills.push(skill); return () => {} },
        }
      }
      return undefined
    },
    effect(fn) { return fn() },
  }
  apply(ctx, config)
  const route = routes.get('/zyagent-doc-review/api')
  assert.ok(route, 'API route registered')
  return { route, followups, tools, skills }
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
    calls.push({ pathname: url.pathname, host: url.host, method: String(init.method || 'GET').toUpperCase(), body })
    const responder = responders(url.pathname, init, body, url)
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

test('normalizeProjects keeps the legacy single-project config and validates multi-project entries', () => {
  const legacy = normalizeProjects({ reviewServerUrl: 'http://review.test/', repoRoot: '/repo' })
  assert.equal(legacy.length, 1)
  assert.deepEqual(legacy[0], {
    id: 'zyagent',
    label: 'zyagent',
    reviewServerUrl: 'http://review.test',
    repoRoot: '/repo',
  })

  const projects = normalizeProjects({
    projects: [
      { id: 'zyagent', label: 'zyagent', reviewServerUrl: 'http://a.test/', repoRoot: '/a' },
      { id: 'dsh-plugin-pack', reviewServerUrl: 'http://b.test/' },
      { id: 'bad id', reviewServerUrl: 'http://bad.test' },
      { id: 'zyagent', label: 'duplicate', reviewServerUrl: 'http://dup.test' },
    ],
  })
  assert.deepEqual(projects.map((project) => project.id), ['zyagent', 'dsh-plugin-pack'])
  assert.equal(projects[1].label, 'dsh-plugin-pack')
  assert.equal(projects[1].reviewServerUrl, 'http://b.test')

  const fallback = normalizeProjects({ projects: [{ id: 'bad id' }] })
  assert.equal(fallback[0].id, 'zyagent')
  assert.equal(fallback[0].reviewServerUrl, 'http://100.64.0.1:12627')
})

test('projects summary lists every project and isolates a dead review server', async (t) => {
  const { route } = makeHarness({
    projects: [
      { id: 'zyagent', label: 'zyagent', reviewServerUrl: 'http://a.test', repoRoot: '/a' },
      { id: 'dsh-plugin-pack', label: 'dsh-plugin-pack', reviewServerUrl: 'http://b.test', repoRoot: '/b' },
      { id: 'down', label: 'down', reviewServerUrl: 'http://down.test', repoRoot: '/d' },
    ],
  })
  const calls = installFetch(t, (pathname, _init, _body, url) => {
    if (pathname !== '/api/reviews') return undefined
    if (url.host === 'a.test') {
      return { status: 200, body: { ok: true, docs: [{ slug: SLUG, title: 'A', notes: 1, open: 1, url: '/review/' + SLUG }] } }
    }
    if (url.host === 'b.test') {
      return { status: 200, body: { ok: true, docs: [{ slug: 'todo', title: 'TODO', notes: 2, open: 0, url: '/review/todo' }] } }
    }
    if (url.host === 'down.test') throw new Error('down.test refused')
    return undefined
  })

  const response = await call(route, { url: '/zyagent-doc-review/api/projects' })
  assert.equal(response.status, 200)
  const payload = JSON.parse(response.body)
  assert.equal(payload.ok, true)
  assert.equal(payload.projects.length, 3)

  const zyagent = payload.projects.find((project) => project.id === 'zyagent')
  assert.equal(zyagent.open, 1)
  assert.equal(zyagent.total, 1)
  assert.equal(zyagent.docs[0].standaloneUrl, 'http://a.test/review/' + SLUG)

  const pack = payload.projects.find((project) => project.id === 'dsh-plugin-pack')
  assert.equal(pack.open, 0)
  assert.equal(pack.docs[0].slug, 'todo')

  const down = payload.projects.find((project) => project.id === 'down')
  assert.equal(down.docs.length, 0)
  assert.match(down.error, /down\.test refused/)
  assert.equal(calls.length, 3)
})

test('project-scoped document routes use that project server; unknown projects are rejected', async (t) => {
  const { route } = makeHarness({
    projects: [
      { id: 'zyagent', label: 'zyagent', reviewServerUrl: 'http://a.test', repoRoot: '/a' },
      { id: 'pack', label: 'pack', reviewServerUrl: 'http://b.test', repoRoot: '/b' },
    ],
  })
  const calls = installFetch(t, (pathname, _init, _body, url) => {
    if (pathname === '/api/reviews') {
      return { status: 200, body: { ok: true, docs: [{ slug: 'todo', title: 'TODO', notes: 0, open: 0 }] } }
    }
    if (url.host === 'b.test' && pathname === '/api/reviews/todo') {
      return { status: 200, body: { ok: true, doc: 'todo', notes: [] } }
    }
    return undefined
  })

  let response = await call(route, { url: '/zyagent-doc-review/api/projects/pack/docs/todo' })
  assert.equal(response.status, 200)
  assert.equal(JSON.parse(response.body).doc, 'todo')
  assert.equal(calls.at(-1).host, 'b.test')

  response = await call(route, { url: '/zyagent-doc-review/api/projects/pack/docs' })
  assert.equal(response.status, 200)
  assert.equal(JSON.parse(response.body).docs[0].slug, 'todo')

  const before = calls.length
  response = await call(route, { url: '/zyagent-doc-review/api/projects/nope/docs/todo' })
  assert.equal(response.status, 404)
  assert.equal(JSON.parse(response.body).error, 'unknown-project')
  assert.equal(calls.length, before, 'unknown project is rejected before any upstream fetch')
})

test('a project-scoped note followup names the project and its repo root', async (t) => {
  const { route, followups } = makeHarness({
    projects: [
      { id: 'zyagent', label: 'zyagent', reviewServerUrl: 'http://a.test', repoRoot: '/repo/zyagent' },
      { id: 'pack', label: 'dsh-plugin-pack', reviewServerUrl: 'http://b.test', repoRoot: '/repo/pack' },
    ],
  })
  installFetch(t, (pathname, _init, _body, url) => {
    if (url.host === 'b.test' && pathname === '/api/reviews/todo/notes') {
      return { status: 201, body: { ok: true, note: { id: 'n-p', quote: 'Q', text: 'T', status: 'open' } } }
    }
    return undefined
  })

  const response = await call(route, {
    method: 'POST',
    url: '/zyagent-doc-review/api/projects/pack/docs/todo/notes',
    body: { quote: 'Q', start: 1, end: 2, text: 'T', sessionId: LIVE },
  })
  assert.equal(response.status, 201)
  assert.equal(followups.length, 1)
  const text = followups[0].content[0].text
  assert.match(text, /项目: dsh-plugin-pack/)
  assert.match(text, /doc_review_get\(noteId: "n-p", project: "pack"\)/)
  assert.match(text, /仓库: \/repo\/pack/)
})

async function makePlanRoot(t, { escape = false } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'dsh-doc-review-plan-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(path.join(root, 'docs/plan-tree'), { recursive: true })
  await mkdir(path.join(root, 'plan/nodes'), { recursive: true })
  const nodes = {
    P0: {
      id: 'P0', title: 'Root task', parent: null, status: 'open', kind: 'open',
      summary: 'root summary', links: [{ label: 'ctx', href: 'PROJECT_CONTEXT.md#L1' }],
      children: ['P1'], source: escape ? '../outside.md' : 'plan/nodes/P0.md',
    },
    P1: {
      id: 'P1', title: 'Child task', parent: 'P0', status: 'done', kind: 'done',
      summary: 'child summary', links: [], children: [], source: 'plan/nodes/P1.md',
    },
  }
  await writeFile(path.join(root, 'docs/plan-tree/tree.json'), JSON.stringify({
    nodes,
    roots: ['P0'],
    order: ['P0', 'P1'],
    log: [{ date: '2026-01-01', title: 'one', month: '2026-01' }],
  }))
  await writeFile(path.join(root, 'plan/nodes/P0.md'), '# P0｜Root task\n\nRoot body.\n')
  await writeFile(path.join(root, 'plan/nodes/P1.md'), '# P1｜Child task\n\nChild body.\n')
  return root
}

test('project plan routes read tree.json and node markdown from that project root', async (t) => {
  const root = await makePlanRoot(t)
  const { route } = makeHarness({
    projects: [{ id: 'zyagent', label: 'zyagent', reviewServerUrl: 'http://a.test', repoRoot: root }],
  })

  let response = await call(route, { url: '/zyagent-doc-review/api/projects/zyagent/plan/tree' })
  assert.equal(response.status, 200)
  let payload = JSON.parse(response.body)
  assert.equal(payload.ok, true)
  assert.equal(payload.available, true)
  assert.equal(payload.roots[0], 'P0')
  assert.equal(payload.nodes.P0.title, 'Root task')
  assert.equal(payload.nodes.P1.kind, 'done')
  assert.equal(payload.logCount, 1)

  response = await call(route, { url: '/zyagent-doc-review/api/projects/zyagent/plan/node/P0' })
  assert.equal(response.status, 200)
  payload = JSON.parse(response.body)
  assert.equal(payload.node.id, 'P0')
  assert.match(payload.markdown, /Root body/)

  response = await call(route, { url: '/zyagent-doc-review/api/projects/zyagent/plan/node/NOPE' })
  assert.equal(response.status, 404)
  assert.equal(JSON.parse(response.body).error, 'plan-node-not-found')
})

test('a project without a task tree answers available:false; bad source paths are rejected', async (t) => {
  const noTree = await mkdtemp(path.join(tmpdir(), 'dsh-doc-review-no-plan-'))
  t.after(() => rm(noTree, { recursive: true, force: true }))
  const { route } = makeHarness({
    projects: [{ id: 'empty', label: 'empty', reviewServerUrl: 'http://a.test', repoRoot: noTree }],
  })

  let response = await call(route, { url: '/zyagent-doc-review/api/projects/empty/plan/tree' })
  assert.equal(response.status, 200)
  assert.deepEqual(JSON.parse(response.body), { ok: true, available: false })

  const escapeRoot = await makePlanRoot(t, { escape: true })
  const escapeHarness = makeHarness({
    projects: [{ id: 'escape', label: 'escape', reviewServerUrl: 'http://a.test', repoRoot: escapeRoot }],
  })
  response = await call(escapeHarness.route, { url: '/zyagent-doc-review/api/projects/escape/plan/node/P0' })
  assert.equal(response.status, 400)
  assert.equal(JSON.parse(response.body).error, 'invalid-plan-node-path')
})

test('the Host registers discoverable doc-review tools and a doc-review skill', () => {
  const { tools, skills } = makeHarness()
  assert.deepEqual(tools.map((tool) => tool.name).sort(), [
    'doc_review_get',
    'doc_review_list',
    'doc_review_set_status',
  ])
  for (const tool of tools) {
    assert.equal(typeof tool.description, 'string')
    assert.equal(tool.parameters.type, 'object')
    assert.equal(typeof tool.execute, 'function')
    assert.equal(typeof tool.output.render, 'function')
    assert.equal(tool.host, 'independent')
  }
  const skill = skills.find((entry) => entry.name === 'doc-review')
  assert.ok(skill, 'doc-review skill registered')
  assert.match(skill.description, /doc_review_list/)
  assert.match(skill.content, /doc_review_get/)
  assert.deepEqual(skill.invocation, { modelInvocable: true, userInvocable: true })
})

test('doc_review_list returns bounded notes and document context without a shell', async (t) => {
  const { tools } = makeHarness({
    projects: [{ id: 'zyagent', label: 'zyagent', reviewServerUrl: 'http://a.test', repoRoot: '/repo' }],
  })
  const notes = [
    { id: 'n-old', doc: 'doc-a', status: 'open', quote: 'old quote', text: 'old text', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' },
    { id: 'n-new', doc: 'doc-a', status: 'open', quote: 'Q'.repeat(300), text: 'T'.repeat(700), created_at: '2026-01-02T00:00:00Z', updated_at: '2026-01-02T00:00:00Z' },
    { id: 'n-res', doc: 'doc-b', status: 'resolved', quote: 'resolved quote', text: 'resolved text', created_at: '2026-01-03T00:00:00Z', updated_at: '2026-01-03T00:00:00Z' },
  ]
  installFetch(t, (pathname, _init, _body, url) => {
    if (pathname === '/api/reviews') {
      return { status: 200, body: { ok: true, docs: [
        { slug: 'doc-a', title: 'Doc A', notes: 2, open: 2, url: '/review/doc-a' },
        { slug: 'doc-b', title: 'Doc B', notes: 1, open: 0, url: '/review/doc-b' },
      ] } }
    }
    if (pathname === '/api/reviews/inbox') {
      const status = url.searchParams.get('status')
      return { status: 200, body: { ok: true, notes: notes.filter((note) => status === 'all' || note.status === status) } }
    }
    return undefined
  })

  const tool = tools.find((entry) => entry.name === 'doc_review_list')
  const value = await tool.execute({ status: 'open', limit: 1 })
  assert.equal(value.total, 2)
  assert.equal(value.returned, 1)
  assert.equal(value.hasMore, true)
  assert.equal(value.notes[0].id, 'n-new')
  assert.equal(value.notes[0].truncated, true)
  assert.equal(value.notes[0].docTitle, 'Doc A')
  assert.equal(value.projects[0].docs.length, 2)
  assert.equal(value.projects[0].docs[0].open, 2)

  const next = await tool.execute({ status: 'open', limit: 1, offset: 1 })
  assert.equal(next.notes[0].id, 'n-old')
  assert.equal(next.hasMore, false)

  await assert.rejects(
    tool.execute({ project: 'nope' }),
    /unknown project/,
  )
})

test('doc_review_get returns full anchor context and doc_review_set_status writes through the review server', async (t) => {
  const { tools } = makeHarness({
    projects: [{ id: 'zyagent', label: 'zyagent', reviewServerUrl: 'http://a.test', repoRoot: '/repo' }],
  })
  const note = {
    id: 'n-1', doc: 'doc-a', status: 'open',
    quote: 'the quoted paragraph', text: 'please fix this',
    start: 10, end: 50, prefix: 'before ', suffix: ' after',
    created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
  }
  const calls = installFetch(t, (pathname, init, body, url) => {
    if (pathname === '/api/reviews') {
      return { status: 200, body: { ok: true, docs: [{ slug: 'doc-a', title: 'Doc A', notes: 1, open: 1, url: '/review/doc-a' }] } }
    }
    if (pathname === '/api/reviews/inbox') {
      return { status: 200, body: { ok: true, notes: [note] } }
    }
    if (pathname === '/api/reviews/doc-a/notes/n-1/status' && String(init.method).toUpperCase() === 'POST') {
      assert.deepEqual(JSON.parse(String(init.body)), { status: 'resolved' })
      return { status: 200, body: { ok: true, note: { ...note, status: 'resolved', updated_at: '2026-01-03T00:00:00Z' } } }
    }
    return undefined
  })

  const get = tools.find((entry) => entry.name === 'doc_review_get')
  const value = await get.execute({ noteId: 'n-1' })
  assert.equal(value.quote, 'the quoted paragraph')
  assert.equal(value.text, 'please fix this')
  assert.equal(value.prefix, 'before ')
  assert.equal(value.suffix, ' after')
  assert.equal(value.docTitle, 'Doc A')
  assert.equal(value.standaloneUrl, 'http://a.test/review/doc-a')

  const set = tools.find((entry) => entry.name === 'doc_review_set_status')
  const result = await set.execute({ noteId: 'n-1', status: 'resolved' })
  assert.equal(result.previous, 'open')
  assert.equal(result.status, 'resolved')
  assert.ok(calls.some((call) => call.pathname === '/api/reviews/doc-a/notes/n-1/status' && call.method === 'POST'))
})

test('the legacy notify route stays silent for a claimed UI note and follows up unclaimed notes', async () => {
  const notify = await import('./fixtures/legacy-notify-plugin.js')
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
