import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { apply, inject, normalizeProjects } from '../lib/index.js'
import { consumeLegacyNotify } from '../lib/model.js'
import { articleText, locateQuote } from '../lib/document-text.js'

const SLUG = 'ui-data-foundation'
const LIVE = 'session-live'
const FAKE_SERVER = path.join(import.meta.dirname, 'fixtures', 'fake-review-server.mjs')
const HTML = '<!doctype html><html><head><title>Review</title><style>.doc h1{color:red}:root{--bg:#fff}</style></head><body><article class="doc"><h1>Hello</h1></article><script>window.__DOC_REVIEW__={};</script></body></html>'
const REVIEW_PAGE = '<!doctype html><html><head><title>Test Doc</title></head><body><article class="doc"><h1>Heading</h1><p>Hello &amp; <em>anchor</em> world.</p><p>repeat word and repeat word.</p></article></body></html>'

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
    const text = responder.text !== undefined ? responder.text : JSON.stringify(responder.body)
    return new Response(text, {
      status: responder.status ?? 200,
      headers: { 'content-type': responder.text !== undefined ? 'text/html' : 'application/json' },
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

test('declares the Web carrier and agent services so Cordis defers apply until they are ready', () => {
  for (const service of ['webServer', 'tools', 'skills']) {
    assert.ok(inject.includes(service), `inject must declare ${service}`)
  }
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
    server: { script: '/repo/tools/doc_review/server.py', python: 'python3', args: [] },
  })

  const projects = normalizeProjects({
    projects: [
      { id: 'zyagent', label: 'zyagent', reviewServerUrl: 'http://a.test/', repoRoot: '/a' },
      { id: 'dsh-plugin-pack', reviewServerUrl: 'http://b.test/', repoRoot: '/b' },
      { id: 'bad id', reviewServerUrl: 'http://bad.test' },
      { id: 'zyagent', label: 'duplicate', reviewServerUrl: 'http://dup.test' },
    ],
  })
  assert.deepEqual(projects.map((project) => project.id), ['zyagent', 'dsh-plugin-pack'])
  assert.equal(projects[1].label, 'dsh-plugin-pack')
  assert.equal(projects[1].reviewServerUrl, 'http://b.test')
  assert.equal(projects[0].server.script, '/a/tools/doc_review/server.py')
  assert.equal(projects[1].server.script, '/b/tools/doc_review/server.py')

  const custom = normalizeProjects({
    projects: [{
      id: 'custom',
      repoRoot: '/repo/custom',
      server: {
        script: '../../zyagent/tools/doc_review/server.py',
        python: '/usr/bin/python3',
        args: ['--verbose', 42],
      },
    }],
  })
  assert.deepEqual(custom[0].server, {
    script: '/zyagent/tools/doc_review/server.py',
    python: '/usr/bin/python3',
    args: ['--verbose'],
  })

  const fallbackServer = normalizeProjects({
    reviewServerUrl: 'http://single.test',
    repoRoot: '/single',
    server: { script: '/shared/server.py', python: 'python3.12' },
  })
  assert.equal(fallbackServer[0].server.script, '/shared/server.py')
  assert.equal(fallbackServer[0].server.python, 'python3.12')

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

test('plan_tree_list and plan_tree_get read the same tree as the routes without writing', async (t) => {
  const root = await makePlanRoot(t)
  const treeFile = path.join(root, 'docs/plan-tree/tree.json')
  const treeData = JSON.parse(await readFile(treeFile, 'utf8'))
  treeData.nodes.P1.summary = 'x'.repeat(500)
  await writeFile(treeFile, JSON.stringify(treeData))
  const before = await readFile(treeFile, 'utf8')

  const { tools } = makeHarness({
    projects: [
      { id: 'zyagent', label: 'zyagent', reviewServerUrl: 'http://a.test', repoRoot: root },
      { id: 'other', label: 'Other', reviewServerUrl: 'http://b.test', repoRoot: path.join(root, 'missing') },
    ],
  })
  const listTool = tools.find((tool) => tool.name === 'plan_tree_list')
  const getTool = tools.find((tool) => tool.name === 'plan_tree_get')

  let value = await listTool.execute({})
  assert.equal(value.project, 'zyagent')
  assert.equal(value.available, true)
  assert.equal(value.total, 2)
  assert.equal(value.logCount, 1)
  assert.deepEqual(value.nodes.map((node) => node.id), ['P0', 'P1'])
  assert.equal(value.nodes[0].title, 'Root task')
  assert.deepEqual(value.nodes[0].children, ['P1'])
  assert.equal(value.nodes[1].parent, 'P0')
  assert.equal(value.nodes[1].summaryTruncated, true)
  assert.equal(value.nodes[1].summary.length, 241)
  assert.equal(value.nodes[0].markdown, undefined)
  let rendered = listTool.output.render({}, value)
  assert.match(rendered[0].text, /Task tree for zyagent: 2 nodes/)
  assert.match(rendered[0].text, /P0 Root task/)

  const done = await listTool.execute({ kind: 'done' })
  assert.deepEqual(done.nodes.map((node) => node.id), ['P1'])
  const query = await listTool.execute({ query: 'ROOT' })
  assert.deepEqual(query.nodes.map((node) => node.id), ['P0'])
  const both = await listTool.execute({ kind: 'open', query: 'root' })
  assert.deepEqual(both.nodes.map((node) => node.id), ['P0'])
  await assert.rejects(() => listTool.execute({ kind: 'bogus' }), /kind must be one of/)
  await assert.rejects(() => listTool.execute({ project: 'nope' }), /unknown project/)

  const getValue = await getTool.execute({ nodeId: 'P1' })
  assert.equal(getValue.project, 'zyagent')
  assert.equal(getValue.node.id, 'P1')
  assert.match(getValue.markdown, /# P1/)
  assert.match(getValue.markdown, /Child body/)
  rendered = getTool.output.render({}, getValue)
  assert.match(rendered[0].text, /Task node P1/)
  assert.match(rendered[0].text, /Child body/)
  await assert.rejects(() => getTool.execute({ nodeId: 'NOPE' }), /plan-node-not-found/)
  await assert.rejects(() => getTool.execute({}), /nodeId is required/)

  const missing = await listTool.execute({ project: 'other' })
  assert.equal(missing.available, false)
  assert.equal(missing.total, 0)
  assert.deepEqual(missing.nodes, [])
  await assert.rejects(() => getTool.execute({ project: 'other', nodeId: 'P0' }), /plan-tree-missing/)

  assert.equal(await readFile(treeFile, 'utf8'), before)
})

test('plan_tree_get rejects a node whose source escapes the project root', async (t) => {
  const root = await makePlanRoot(t, { escape: true })
  const { tools } = makeHarness({
    projects: [{ id: 'escape', label: 'escape', reviewServerUrl: 'http://a.test', repoRoot: root }],
  })
  const getTool = tools.find((tool) => tool.name === 'plan_tree_get')
  await assert.rejects(() => getTool.execute({ nodeId: 'P0' }), /invalid-plan-node-path/)
})

test('plan feedback routes save and notify; feedback tools list, get, create, resolve and delete', async (t) => {
  const root = await makePlanRoot(t)
  const { route, tools, followups } = makeHarness({
    projects: [{ id: 'zyagent', label: 'zyagent', reviewServerUrl: 'http://a.test', repoRoot: root }],
  })
  const notes = new Map()
  let sequence = 0
  const newNote = (node, text) => {
    sequence += 1
    return {
      id: 'pf-' + sequence, node, text, status: 'open',
      created_at: '2026-12-27T00:00:00Z', updated_at: '2026-12-27T00:00:00Z',
    }
  }
  const calls = installFetch(t, (pathname, init, body) => {
    const method = String(init.method || 'GET').toUpperCase()
    if (pathname === '/api/plan-feedback/P0/notes' && method === 'POST') {
      const note = newNote('P0', body.text)
      notes.set(note.id, note)
      return { status: 201, body: { ok: true, note } }
    }
    if (pathname === '/api/plan-feedback/P0' && method === 'GET') {
      return { status: 200, body: { ok: true, node: 'P0', notes: [...notes.values()].filter((note) => note.node === 'P0') } }
    }
    if (pathname === '/api/plan-feedback' && method === 'GET') {
      return { status: 200, body: { ok: true, notes: [...notes.values()] } }
    }
    if (pathname === '/api/plan-feedback/P0/notes/pf-1/status' && method === 'POST') {
      const note = notes.get('pf-1')
      if (note) note.status = body.status
      return { status: 200, body: { ok: true, note } }
    }
    if (pathname === '/api/plan-feedback/P0/notes/pf-2' && method === 'DELETE') {
      const note = notes.get('pf-2')
      notes.delete('pf-2')
      return { status: 200, body: { ok: true, deleted: true, note } }
    }
    return undefined
  })
  const base = '/zyagent-doc-review/api/projects/zyagent/plan'

  let response = await call(route, {
    method: 'POST',
    url: base + '/node/P0/feedback',
    body: { text: 'please clarify this', sessionId: LIVE },
  })
  assert.equal(response.status, 201)
  let payload = JSON.parse(response.body)
  assert.equal(payload.ok, true)
  assert.equal(payload.note.id, 'pf-1')
  assert.equal(payload.notify.ok, true)
  assert.equal(followups.length, 1)
  const followupText = followups[0].content[0].text
  assert.match(followupText, /新的任务树节点反馈/)
  assert.match(followupText, /任务节点: P0｜Root task/)
  assert.match(followupText, /plan_feedback_get/)
  assert.match(followupText, /please clarify this/)
  assert.ok(calls.some((entry) => entry.pathname === '/api/plan-feedback/P0/notes'
    && entry.method === 'POST' && entry.body.notify === false && entry.body.text === 'please clarify this'))

  const listTool = tools.find((tool) => tool.name === 'plan_feedback_list')
  const getTool = tools.find((tool) => tool.name === 'plan_feedback_get')
  const createTool = tools.find((tool) => tool.name === 'plan_feedback_create')
  const setTool = tools.find((tool) => tool.name === 'plan_feedback_set_status')
  const deleteTool = tools.find((tool) => tool.name === 'plan_feedback_delete')

  let value = await listTool.execute({ project: 'zyagent' })
  assert.equal(value.total, 1)
  assert.equal(value.notes[0].id, 'pf-1')
  assert.equal(value.notes[0].nodeTitle, 'Root task')
  value = await getTool.execute({ noteId: 'pf-1' })
  assert.equal(value.note.text, 'please clarify this')
  assert.equal(value.note.nodeTitle, 'Root task')
  const rendered = getTool.output.render({}, value)
  assert.match(rendered[0].text, /Plan feedback pf-1/)
  assert.match(rendered[0].text, /please clarify this/)

  value = await createTool.execute({ project: 'zyagent', nodeId: 'P0', text: 'tool feedback' })
  assert.equal(value.note.id, 'pf-2')
  assert.equal(value.notified, false)
  assert.equal(followups.length, 1, 'agent tool feedback does not notify a session')
  value = await listTool.execute({ project: 'zyagent', status: 'open' })
  assert.equal(value.total, 2)

  response = await call(route, { method: 'POST', url: base + '/node/P0/feedback/pf-1/status', body: { status: 'resolved' } })
  assert.equal(response.status, 200)
  assert.equal(JSON.parse(response.body).note.status, 'resolved')
  value = await setTool.execute({ noteId: 'pf-1', status: 'open' })
  assert.equal(value.note.status, 'open')
  value = await deleteTool.execute({ noteId: 'pf-2' })
  assert.equal(value.deleted, true)
  assert.equal(value.note.id, 'pf-2')
  value = await listTool.execute({ project: 'zyagent', status: 'all' })
  assert.equal(value.total, 1)

  await assert.rejects(() => getTool.execute({ noteId: 'pf-missing' }), /plan feedback not found/)
})

test('plan node writes require etag and whitelisted fields, report conflicts and regenerate', async (t) => {
  const root = await makePlanRoot(t)
  await writeFile(
    path.join(root, 'plan/nodes/P0.md'),
    '---\nid: P0\nparent: \nstatus: open\nstate: open\ncleanup: pending\nreviewed: 2026-12-27\n---\n'
      + '# P0｜Root task\n\nRoot body.\n',
  )
  const writerDir = path.join(root, 'tools/plan-tree')
  await mkdir(writerDir, { recursive: true })
  const script = [
    '#!/usr/bin/env python3',
    'import json, sys',
    'request = json.loads(sys.stdin.read() or "{}")',
    'if request.get("action") == "update":',
    '    if request.get("etag") == "sha256:stale":',
    '        print(json.dumps({"ok": False, "error": "plan-node-conflict", "detail": "stale", "httpStatus": 409, "currentEtag": "sha256:current"}))',
    '        sys.exit(1)',
    '    print(json.dumps({"ok": True, "action": "update", "nodeId": request.get("nodeId"), "changed": {"state": {"from": "open", "to": "done"}}, "generated": ["docs/plan-tree/tree.json"]}))',
    'elif request.get("action") == "regenerate":',
    '    print(json.dumps({"ok": True, "action": "regenerate", "generated": []}))',
    'else:',
    '    print(json.dumps({"ok": False, "error": "invalid-plan-request", "detail": "bad action", "httpStatus": 400})); sys.exit(1)',
  ].join('\n')
  await writeFile(path.join(writerDir, 'write.py'), script)
  const { route, tools } = makeHarness({
    projects: [{ id: 'zyagent', label: 'zyagent', reviewServerUrl: 'http://a.test', repoRoot: root }],
  })
  const base = '/zyagent-doc-review/api/projects/zyagent/plan'

  let response = await call(route, { url: base + '/node/P0' })
  assert.equal(response.status, 200)
  let payload = JSON.parse(response.body)
  assert.match(payload.etag, /^sha256:[0-9a-f]{16}$/)
  assert.equal(payload.frontmatter.state, 'open')
  assert.equal(payload.frontmatter.cleanup, 'pending')
  const etag = payload.etag

  response = await call(route, {
    method: 'POST', url: base + '/node/P0',
    body: { etag, state: 'done', status: 'updated status' },
  })
  assert.equal(response.status, 200)
  payload = JSON.parse(response.body)
  assert.equal(payload.changed.state.to, 'done')
  assert.deepEqual(payload.generated, ['docs/plan-tree/tree.json'])

  response = await call(route, { method: 'POST', url: base + '/node/P0', body: { etag, parent: 'P9' } })
  assert.equal(response.status, 400)
  assert.equal(JSON.parse(response.body).error, 'invalid-plan-patch')
  response = await call(route, { method: 'POST', url: base + '/node/P0', body: { state: 'done' } })
  assert.equal(response.status, 400)
  assert.equal(JSON.parse(response.body).error, 'plan-etag-required')
  response = await call(route, { method: 'POST', url: base + '/node/P0', body: { etag: 'sha256:stale', state: 'done' } })
  assert.equal(response.status, 409)
  payload = JSON.parse(response.body)
  assert.equal(payload.error, 'plan-node-conflict')
  assert.equal(payload.currentEtag, 'sha256:current')

  response = await call(route, { method: 'POST', url: base + '/regenerate' })
  assert.equal(response.status, 200)
  assert.deepEqual(JSON.parse(response.body).generated, [])

  const getTool = tools.find((tool) => tool.name === 'plan_tree_get')
  const value = await getTool.execute({ nodeId: 'P0' })
  assert.match(value.etag, /^sha256:/)
  assert.equal(value.frontmatter.state, 'open')
  const updateTool = tools.find((tool) => tool.name === 'plan_tree_update')
  const updated = await updateTool.execute({ nodeId: 'P0', etag: value.etag, state: 'done' })
  assert.equal(updated.changed.state.to, 'done')
  assert.ok(updated.generated.includes('docs/plan-tree/tree.json'))
  const regenTool = tools.find((tool) => tool.name === 'plan_tree_regenerate')
  const regenerated = await regenTool.execute({ project: 'zyagent' })
  assert.deepEqual(regenerated.generated, [])
  await assert.rejects(
    () => updateTool.execute({ nodeId: 'P0', state: 'done' }),
    /etag is required/,
  )
  await assert.rejects(
    () => updateTool.execute({ nodeId: 'P0', etag: value.etag }),
    /patch must contain at least one field/,
  )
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

test('document preflight validates HTML and adding a document writes the review file without overwriting', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'doc-review-add-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const { route } = makeHarness({
    projects: [{ id: 'zyagent', label: 'zyagent', reviewServerUrl: 'http://a.test', repoRoot: root }],
  })
  const html = '<!doctype html><html><head><title>New &amp; Review</title></head><body><article class="doc"><h1>New Title</h1><p>Fix this sentence.</p></article><script>ignored()</script></body></html>'
  const base = '/zyagent-doc-review/api/projects/zyagent/docs/'
  const preflight = await call(route, { method: 'POST', url: base + '_preflight', body: { slug: 'new-topic', html } })
  assert.equal(preflight.status, 200)
  const pre = JSON.parse(preflight.body)
  assert.equal(pre.valid, true)
  assert.equal(pre.reviewable, true)
  assert.equal(pre.title, 'New & Review')
  assert.equal(pre.textChars, 27)
  assert.equal(pre.scriptCount, 1)
  assert.equal(pre.slugAvailable, true)
  assert.deepEqual(pre.warnings, ['scripts-ignored'])

  const added = await call(route, { method: 'POST', url: base + '_add', body: { slug: 'new-topic', html } })
  assert.equal(added.status, 201)
  const result = JSON.parse(added.body)
  assert.equal(result.document.slug, 'new-topic')
  assert.equal(result.document.title, 'New & Review')
  assert.equal(result.path, 'docs/architecture/review/new-topic-review.html')
  assert.equal(await readFile(path.join(root, 'docs', 'architecture', 'review', 'new-topic-review.html'), 'utf8'), html)

  const again = await call(route, { method: 'POST', url: base + '_preflight', body: { slug: 'new-topic', html } })
  const againData = JSON.parse(again.body)
  assert.equal(againData.valid, false)
  assert.ok(againData.errors.includes('slug-taken'))
  assert.equal((await call(route, { method: 'POST', url: base + '_add', body: { slug: 'new-topic', html } })).status, 409)
})

test('document preflight rejects non-reviewable HTML, invalid slugs and path escapes', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'doc-review-reject-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const { route } = makeHarness({
    projects: [{ id: 'zyagent', label: 'zyagent', reviewServerUrl: 'http://a.test', repoRoot: root }],
  })
  const base = '/zyagent-doc-review/api/projects/zyagent/docs/'
  const plain = await call(route, {
    method: 'POST',
    url: base + '_preflight',
    body: { slug: 'plain', html: '<!doctype html><html><body><p>plain</p></body></html>' },
  })
  const plainData = JSON.parse(plain.body)
  assert.equal(plainData.valid, false)
  assert.ok(plainData.errors.includes('not-reviewable'))
  assert.equal((await call(route, { method: 'POST', url: base + '_add', body: { slug: 'plain', html: '<p>plain</p>' } })).status, 400)

  const escape = await call(route, {
    method: 'POST',
    url: base + '_add',
    body: { slug: '../escape', html: '<article class="doc">x</article>' },
  })
  assert.equal(escape.status, 400)
  assert.ok(JSON.parse(escape.body).errors.includes('invalid-slug'))
})

test('project document candidates list host-side HTML and read it back safely', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'doc-review-files-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(path.join(root, 'docs', 'architecture', 'review'), { recursive: true })
  await mkdir(path.join(root, 'docs', 'sub'), { recursive: true })
  await writeFile(path.join(root, 'docs', 'guide.html'), '<html><body><article class="doc">Guide</article></body></html>')
  await writeFile(path.join(root, 'docs', 'sub', 'other.html'), '<html><body>Other</body></html>')
  await writeFile(path.join(root, 'docs', 'sub', 'skip.visual-check.html'), '<html>skip</html>')
  await writeFile(path.join(root, 'docs', 'sub', 'notes.txt'), 'not html')
  await writeFile(path.join(root, 'docs', 'architecture', 'review', 'existing-review.html'), REVIEW_PAGE)
  const { route } = makeHarness({
    projects: [{ id: 'zyagent', label: 'zyagent', reviewServerUrl: 'http://a.test', repoRoot: root }],
  })
  const base = '/zyagent-doc-review/api/projects/zyagent/docs/'
  const listed = await call(route, { url: base + '_project-files' })
  assert.equal(listed.status, 200)
  const files = JSON.parse(listed.body).files
  assert.deepEqual(files.map((file) => file.path), ['docs/guide.html', 'docs/sub/other.html'])

  const opened = await call(route, { method: 'POST', url: base + '_project-file', body: { path: 'docs/guide.html' } })
  assert.equal(opened.status, 200)
  assert.match(JSON.parse(opened.body).html, /article class="doc"/)
  assert.equal(JSON.parse(opened.body).path, 'docs/guide.html')

  const escape = await call(route, { method: 'POST', url: base + '_project-file', body: { path: '../etc/passwd' } })
  assert.equal(escape.status, 400)
  const missing = await call(route, { method: 'POST', url: base + '_project-file', body: { path: 'docs/nope.html' } })
  assert.equal(missing.status, 404)
})

test('document management routes proxy rename/replace/delete and preflight replace mode', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'doc-review-manage-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(path.join(root, 'docs', 'architecture', 'review'), { recursive: true })
  await writeFile(path.join(root, 'docs', 'architecture', 'review', 'doc-a-review.html'), REVIEW_PAGE)
  const { route } = makeHarness({
    projects: [{ id: 'zyagent', label: 'zyagent', reviewServerUrl: 'http://a.test', repoRoot: root }],
  })
  const updated = '<!doctype html><html><head><title>Updated Doc</title></head><body><article class="doc"><p>Updated text for replace.</p></article></body></html>'
  const calls = installFetch(t, (pathname, init, body) => {
    if (pathname === '/api/reviews/doc-a/rename') {
      assert.deepEqual(body, { slug: 'doc-b' })
      return { status: 200, body: { ok: true, oldSlug: 'doc-a', slug: 'doc-b', title: 'Doc A' } }
    }
    if (pathname === '/api/reviews/doc-a/replace') {
      assert.equal(body.html, updated)
      return { status: 200, body: { ok: true, slug: 'doc-a', title: 'Doc A', bytes: updated.length } }
    }
    if (pathname === '/api/reviews/doc-a' && String(init.method).toUpperCase() === 'DELETE') {
      return { status: 200, body: { ok: true, slug: 'doc-a', notesDeleted: true } }
    }
    return undefined
  })
  const base = '/zyagent-doc-review/api/projects/zyagent/docs/'

  const rename = await call(route, { method: 'POST', url: base + 'doc-a/_rename', body: { slug: 'doc-b' } })
  assert.equal(rename.status, 200)
  assert.equal(JSON.parse(rename.body).slug, 'doc-b')

  const replacePreflight = await call(route, {
    method: 'POST',
    url: base + '_preflight',
    body: { slug: 'doc-a', html: updated, replace: true },
  })
  const pre = JSON.parse(replacePreflight.body)
  assert.equal(pre.valid, true)
  assert.equal(pre.replacing, true)
  assert.equal(pre.slugAvailable, false)

  const replace = await call(route, { method: 'POST', url: base + 'doc-a/_replace', body: { html: updated } })
  assert.equal(replace.status, 200)
  assert.equal(JSON.parse(replace.body).slug, 'doc-a')

  const removed = await call(route, { method: 'DELETE', url: base + 'doc-a' })
  assert.equal(removed.status, 200)
  assert.equal(JSON.parse(removed.body).notesDeleted, true)
  assert.ok(calls.some((entry) => entry.method === 'DELETE' && entry.pathname === '/api/reviews/doc-a'))

  const missing = await call(route, {
    method: 'POST',
    url: base + '_preflight',
    body: { slug: 'not-a-doc', html: updated, replace: true },
  })
  assert.ok(JSON.parse(missing.body).errors.includes('doc-not-found'))
  const badRename = await call(route, { method: 'POST', url: base + 'doc-a/_rename', body: { slug: '../bad' } })
  assert.equal(badRename.status, 400)
  assert.equal(JSON.parse(badRename.body).error, 'invalid-doc-slug')
})

test('the Host registers discoverable doc-review and plan-tree tools and skills', () => {
  const { tools, skills } = makeHarness()
  assert.deepEqual(tools.map((tool) => tool.name).sort(), [
    'doc_review_create',
    'doc_review_delete',
    'doc_review_get',
    'doc_review_list',
    'doc_review_read_document',
    'doc_review_set_status',
    'plan_feedback_create',
    'plan_feedback_delete',
    'plan_feedback_get',
    'plan_feedback_list',
    'plan_feedback_set_status',
    'plan_tree_get',
    'plan_tree_list',
    'plan_tree_regenerate',
    'plan_tree_update',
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
  assert.match(skill.content, /doc_review_create/)
  assert.deepEqual(skill.invocation, { modelInvocable: true, userInvocable: true })
  const planSkill = skills.find((entry) => entry.name === 'plan-tree')
  assert.ok(planSkill, 'plan-tree skill registered')
  assert.match(planSkill.description, /plan_tree_list/)
  assert.match(planSkill.description, /plan_feedback_/)
  assert.match(planSkill.description, /plan_tree_update/)
  assert.match(planSkill.content, /plan_tree_get/)
  assert.match(planSkill.content, /plan_feedback_create/)
  assert.match(planSkill.content, /plan_tree_update/)
  assert.match(planSkill.content, /gen\.py/)
  assert.deepEqual(planSkill.invocation, { modelInvocable: true, userInvocable: true })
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

test('the Host text map mirrors article text, ignores wrappers/scripts and locates repeated quotes', () => {
  const html = '<p>outside</p><article class="doc"><h1>Heading</h1><p>Hello &amp; <em>anchor</em> world.</p><script>ignored()</script><!-- hidden --><p>repeat word and repeat word.</p></article>'
  const text = articleText(html)
  assert.equal(text, 'HeadingHello & anchor world.repeat word and repeat word.')
  assert.equal(articleText('<p>no article here</p>'), null)
  assert.equal(articleText(REVIEW_PAGE), text.replace('Hello & anchor world.', 'Hello & anchor world.'))

  const located = locateQuote(text, 'Hello & anchor world.')
  assert.equal(located.ok, true)
  assert.equal(located.start, 7)
  assert.equal(located.match, 'exact')

  const loose = locateQuote(text, 'Hello &  anchor\nworld.')
  assert.equal(loose.ok, true)
  assert.equal(loose.match, 'whitespace')
  assert.equal(loose.quote, 'Hello & anchor world.')

  const ambiguous = locateQuote(text, 'repeat word')
  assert.equal(ambiguous.ok, false)
  assert.match(ambiguous.error, /occurs 2 times/)
  const second = locateQuote(text, 'repeat word', 2)
  assert.equal(second.ok, true)
  assert.equal(second.occurrence, 2)
  assert.equal(second.start, text.lastIndexOf('repeat word'))
})

test('doc_review_read_document returns the annotated article text and paging metadata', async (t) => {
  const { tools } = makeHarness({
    projects: [{ id: 'zyagent', label: 'zyagent', reviewServerUrl: 'http://a.test', repoRoot: '/repo' }],
  })
  installFetch(t, (pathname) => {
    if (pathname === '/api/reviews') {
      return { status: 200, body: { ok: true, docs: [{ slug: 'doc-a', title: 'Doc A', notes: 0, open: 0, url: '/review/doc-a' }] } }
    }
    if (pathname === '/review/doc-a') return { status: 200, text: REVIEW_PAGE }
    if (pathname === '/api/reviews/doc-a') return { status: 200, body: { ok: true, meta: { path: 'docs/architecture/review/doc-a-review.html' } } }
    return undefined
  })

  const tool = tools.find((entry) => entry.name === 'doc_review_read_document')
  const value = await tool.execute({ doc: 'doc-a', limit: 12 })
  const full = articleText(REVIEW_PAGE)
  assert.equal(value.reviewable, true)
  assert.equal(value.totalChars, full.length)
  assert.equal(value.text, full.slice(0, 12))
  assert.equal(value.returned, 12)
  assert.equal(value.hasMore, true)
  assert.equal(value.path, 'docs/architecture/review/doc-a-review.html')
  assert.equal(value.standaloneUrl, 'http://a.test/review/doc-a')
})

test('doc_review_create computes an anchor from a quote and writes an open note without notifying', async (t) => {
  const { tools } = makeHarness({
    projects: [{ id: 'zyagent', label: 'zyagent', reviewServerUrl: 'http://a.test', repoRoot: '/repo' }],
  })
  const textmap = articleText(REVIEW_PAGE)
  let createdBody
  installFetch(t, (pathname, init, body) => {
    if (pathname === '/api/reviews') {
      return { status: 200, body: { ok: true, docs: [{ slug: 'doc-a', title: 'Doc A', notes: 0, open: 0, url: '/review/doc-a' }] } }
    }
    if (pathname === '/review/doc-a') return { status: 200, text: REVIEW_PAGE }
    if (pathname === '/api/reviews/doc-a/notes' && String(init.method).toUpperCase() === 'POST') {
      createdBody = body
      return {
        status: 201,
        body: { ok: true, note: { id: 'n-created', doc: 'doc-a', status: 'open', ...body, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' }, notify: { attempted: false } },
      }
    }
    return undefined
  })

  const tool = tools.find((entry) => entry.name === 'doc_review_create')
  const value = await tool.execute({ doc: 'doc-a', quote: 'anchor world.', text: 'Please clarify this.' })
  const start = textmap.indexOf('anchor world.')
  assert.equal(value.id, 'n-created')
  assert.equal(value.start, start)
  assert.equal(value.end, start + 'anchor world.'.length)
  assert.equal(value.status, 'open')
  assert.equal(value.notified, false)
  assert.equal(value.match, 'exact')
  assert.equal(createdBody.quote, 'anchor world.')
  assert.equal(createdBody.text, 'Please clarify this.')
  assert.equal(createdBody.start, start)
  assert.equal(createdBody.end, start + 'anchor world.'.length)
  assert.equal(createdBody.prefix, textmap.slice(Math.max(0, start - 32), start))
  assert.equal(createdBody.suffix, textmap.slice(start + 'anchor world.'.length, start + 'anchor world.'.length + 32))
  assert.equal(createdBody.notify, false)

  await assert.rejects(
    tool.execute({ doc: 'doc-a', quote: 'repeat word', text: 'ambiguous' }),
    /occurs 2 times/,
  )
  const second = await tool.execute({ doc: 'doc-a', quote: 'repeat word', text: 'second occurrence', occurrence: 2 })
  assert.equal(second.start, textmap.lastIndexOf('repeat word'))
  assert.equal(second.occurrence, 2)
  assert.equal(second.occurrences, 2)
})

test('doc_review_delete deletes a located note through the review server', async (t) => {
  const { tools } = makeHarness({
    projects: [{ id: 'zyagent', label: 'zyagent', reviewServerUrl: 'http://a.test', repoRoot: '/repo' }],
  })
  const calls = installFetch(t, (pathname, init) => {
    if (pathname === '/api/reviews/inbox') {
      return { status: 200, body: { ok: true, notes: [{ id: 'n-1', doc: 'doc-a', status: 'open', quote: 'q', text: 't' }] } }
    }
    if (pathname === '/api/reviews/doc-a/notes/n-1' && String(init.method).toUpperCase() === 'DELETE') {
      return { status: 200, body: { ok: true } }
    }
    return undefined
  })
  const tool = tools.find((entry) => entry.name === 'doc_review_delete')
  const value = await tool.execute({ noteId: 'n-1' })
  assert.equal(value.deleted, true)
  assert.equal(value.doc, 'doc-a')
  assert.ok(calls.some((call) => call.method === 'DELETE' && call.pathname === '/api/reviews/doc-a/notes/n-1'))
})

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

async function waitForReviewServer(base, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const response = await fetch(base + '/api/reviews')
      if (response.ok) return true
    } catch { /* not listening yet */ }
    await new Promise((resolve) => setTimeout(resolve, 80))
  }
  return false
}

function processAliveForTest(pid) {
  try { process.kill(pid, 0); return true } catch { return false }
}

test('server control routes report status and start/stop a managed review server process', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'dsh-doc-review-server-'))
  const port = await freePort()
  const base = 'http://127.0.0.1:' + port
  let pid = null
  t.after(async () => {
    if (pid && processAliveForTest(pid)) {
      try { process.kill(pid, 'SIGKILL') } catch { /* already gone */ }
    }
    await rm(dir, { recursive: true, force: true })
  })
  const { route } = makeHarness({
    reviewServerUrl: 'http://unused.test',
    repoRoot: dir,
    serverStateDir: path.join(dir, 'state'),
    projects: [{
      id: 'demo',
      label: 'Demo',
      reviewServerUrl: base,
      repoRoot: dir,
      server: { script: FAKE_SERVER, python: process.execPath },
    }],
  })

  let response = await call(route, { url: '/zyagent-doc-review/api/servers' })
  assert.equal(response.status, 200)
  let server = JSON.parse(response.body).servers[0]
  assert.equal(server.projectId, 'demo')
  assert.equal(server.state, 'stopped')
  assert.equal(server.startable, true)
  assert.equal(server.startError, null)
  assert.equal(server.pid, null)

  response = await call(route, { method: 'POST', url: '/zyagent-doc-review/api/projects/demo/server/start' })
  assert.equal(response.status, 200)
  server = JSON.parse(response.body).server
  assert.equal(server.state, 'running')
  assert.equal(server.managed, true)
  assert.equal(server.stoppable, true)
  assert.ok(Number.isInteger(server.pid) && server.pid > 0)
  pid = server.pid
  assert.equal(processAliveForTest(pid), true)

  response = await call(route, { url: '/zyagent-doc-review/api/servers' })
  assert.equal(JSON.parse(response.body).servers[0].state, 'running')
  assert.equal(JSON.parse(response.body).servers[0].pid, pid)

  response = await call(route, { method: 'POST', url: '/zyagent-doc-review/api/projects/demo/server/start' })
  assert.equal(response.status, 200)
  assert.equal(JSON.parse(response.body).server.pid, pid)

  response = await call(route, { method: 'POST', url: '/zyagent-doc-review/api/projects/demo/server/stop' })
  assert.equal(response.status, 200)
  server = JSON.parse(response.body).server
  assert.equal(server.state, 'stopped')
  assert.equal(server.pid, null)
  assert.equal(processAliveForTest(pid), false)
  pid = null
  assert.equal(await waitForReviewServer(base, 300), false)

  response = await call(route, { url: '/zyagent-doc-review/api/servers' })
  assert.equal(JSON.parse(response.body).servers[0].state, 'stopped')

  response = await call(route, { method: 'POST', url: '/zyagent-doc-review/api/projects/demo/server/stop' })
  assert.equal(response.status, 200)
  assert.equal(JSON.parse(response.body).server.state, 'stopped')
})

test('server control stops a review server that was started outside the plugin', async (t) => {
  const hasLsof = spawnSync('lsof', ['-v'], { stdio: 'ignore' }).status === 0
  const hasSs = spawnSync('ss', ['-V'], { stdio: 'ignore' }).status === 0
  if (!hasLsof && !hasSs) {
    t.skip('lsof and ss are unavailable; listener PID discovery cannot run')
    return
  }
  const dir = await mkdtemp(path.join(tmpdir(), 'dsh-doc-review-external-'))
  const port = await freePort()
  const base = 'http://127.0.0.1:' + port
  const child = spawn(process.execPath, [
    FAKE_SERVER, '--host', '127.0.0.1', '--port', String(port), '--root', dir,
  ], { stdio: 'ignore' })
  t.after(async () => {
    try { child.kill('SIGKILL') } catch { /* already gone */ }
    await rm(dir, { recursive: true, force: true })
  })
  assert.equal(await waitForReviewServer(base), true)

  const { route } = makeHarness({
    reviewServerUrl: 'http://unused.test',
    repoRoot: dir,
    serverStateDir: path.join(dir, 'state'),
    projects: [{
      id: 'external',
      label: 'External',
      reviewServerUrl: base,
      repoRoot: dir,
      server: { script: FAKE_SERVER, python: process.execPath },
    }],
  })

  let response = await call(route, { url: '/zyagent-doc-review/api/servers' })
  assert.equal(response.status, 200)
  let server = JSON.parse(response.body).servers[0]
  assert.equal(server.state, 'running')
  assert.equal(server.managed, false)
  assert.equal(server.pid, child.pid)
  assert.equal(server.stoppable, true)

  response = await call(route, { method: 'POST', url: '/zyagent-doc-review/api/projects/external/server/stop' })
  assert.equal(response.status, 200)
  server = JSON.parse(response.body).server
  assert.equal(server.state, 'stopped')
  assert.equal(server.pid, null)
  const exitDeadline = Date.now() + 2000
  while (Date.now() < exitDeadline && processAliveForTest(child.pid)) {
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  assert.equal(processAliveForTest(child.pid), false)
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
