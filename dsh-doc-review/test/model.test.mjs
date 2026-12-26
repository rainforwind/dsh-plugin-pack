import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import {
  buildFollowupText,
  createFollowupMessage,
  extractDocument,
  prepareDocument,
  scopeCss,
  themeOverrides,
} from '../lib/model.js'

test('createFollowupMessage builds a complete DSH UserMessage', () => {
  const message = createFollowupMessage('hello')
  assert.equal(message.role, 'user')
  assert.equal(typeof message.id, 'string')
  assert.ok(message.id.length > 0)
  assert.deepEqual(message.content, [{ type: 'text', text: 'hello' }])
  assert.equal(message.source.kind, 'doc-review')
})

test('the followup text carries the note and the repo root', () => {
  const text = buildFollowupText({
    slug: 'ui-data-foundation',
    note: { id: 'n-1', quote: 'SlotRef', text: 'rename this' },
    repoRoot: '/repo/zyagent',
    projectId: 'zyagent',
    projectLabel: 'zyagent',
  })
  assert.match(text, /ui-data-foundation/)
  assert.match(text, /n-1/)
  assert.match(text, /SlotRef/)
  assert.match(text, /rename this/)
  assert.match(text, /项目: zyagent/)
  assert.match(text, /仓库: \/repo\/zyagent/)
  assert.match(text, /doc_review_get\(noteId: "n-1", project: "zyagent"\)/)
  assert.match(text, /doc_review_set_status\(noteId: "n-1", status: "resolved"\)/)
  assert.match(text, /不需要 shell/)
})

test('the followup text names a non-default project and can omit project fields', () => {
  const text = buildFollowupText({
    slug: 'todo',
    note: { id: 'n-2', quote: '项目', text: '改成两级' },
    repoRoot: '/repo/dsh-plugin-pack',
    projectId: 'dsh-plugin-pack',
    projectLabel: 'dsh-plugin-pack',
  })
  assert.match(text, /项目: dsh-plugin-pack/)
  assert.match(text, /仓库: \/repo\/dsh-plugin-pack/)
  assert.match(text, /doc_review_get\(noteId: "n-2", project: "dsh-plugin-pack"\)/)

  const legacy = buildFollowupText({
    slug: 'x',
    note: { id: 'n-3', quote: 'q', text: 't' },
    repoRoot: '/repo/zyagent',
  })
  assert.ok(!legacy.includes('项目:'), 'legacy callers still get the old text shape')
})

test('extractDocument strips scripts and injected annotator assets, keeping the article', () => {
  const page = [
    '<!doctype html><html><head><title>A &amp; B</title><style>.x{color:red}</style></head><body>',
    '<article class="doc"><p>hello</p></article>',
    '<script>evil()</script>',
    '<script>window.__DOC_REVIEW__={slug:"x"}</script>',
    '<link rel="stylesheet" href="/review-assets/annotator.css">',
    '</body></html>',
  ].join('')
  const doc = extractDocument(page)
  assert.equal(doc.title, 'A & B')
  assert.equal(doc.reviewable, true)
  assert.ok(doc.html.includes('<article class="doc"><p>hello</p></article>'))
  assert.ok(!doc.html.includes('script'))
  assert.ok(!doc.html.includes('review-assets'))
  assert.equal(doc.css.trim(), '.x{color:red}')
})

test('scopeCss scopes roots and selectors, recurses media, drops dark block, keeps keyframes/font-face', () => {
  const css = [
    ':root{--a:1}',
    'body{margin:0}',
    '.x, html .y > a{color:red}',
    '@media (max-width:900px){.x{display:none} body{padding:0}}',
    '@keyframes spin{from{opacity:0}to{opacity:1}}',
    '@font-face{font-family:X;src:url(x)}',
    '@media (prefers-color-scheme:dark){:root{--a:2}}',
  ].join('')
  const out = scopeCss(css)
  assert.match(out, /\.zyr-doc-scope\{--a:1\}/)
  assert.match(out, /\.zyr-doc-scope\{margin:0\}/)
  assert.match(out, /\.zyr-doc-scope \.x,\.zyr-doc-scope \.y > a\{color:red\}/)
  assert.match(out, /@media \(max-width:900px\)\{\.zyr-doc-scope \.x\{display:none\}\s*\.zyr-doc-scope\{padding:0\}\}/)
  assert.match(out, /@keyframes spin\{from\{opacity:0\}to\{opacity:1\}\}/)
  assert.match(out, /@font-face\{font-family:X;src:url\(x\)\}/)
  assert.ok(!out.includes('--a:2'), 'prefers-color-scheme dark block is dropped')
  assert.ok(!out.includes(':root'), 'no unscoped :root selector remains')
})

test('the real review document scopes without unbalanced braces and gets theme overrides', () => {
  const path = new URL('./fixtures/ui-data-foundation-review.html', import.meta.url)
  const page = readFileSync(path, 'utf8')
  const doc = extractDocument(page)
  assert.equal(doc.reviewable, true)
  assert.ok(doc.css.length > 1000)
  assert.ok(!doc.html.includes('<script'))

  const prepared = prepareDocument(page)
  assert.ok(prepared.css.includes('.zyr-doc-scope .doc h1'))
  assert.ok(prepared.css.includes('--dsw-alias-bg-base'))
  assert.ok(!prepared.css.includes(':root'))
  assert.ok(!prepared.css.includes('prefers-color-scheme:dark'))
  const opens = (prepared.css.match(/{/g) || []).length
  const closes = (prepared.css.match(/}/g) || []).length
  assert.equal(opens, closes, 'scoped CSS keeps balanced braces')
})

test('themeOverrides stays with DSH alias tokens', () => {
  const css = themeOverrides()
  assert.match(css, /--bg: var\(--dsw-alias-bg-base\)/)
  assert.match(css, /--accent: var\(--dsw-alias-brand-primary\)/)
})
