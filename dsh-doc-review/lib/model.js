/**
 * Pure helpers shared by the Host half and its tests.
 *
 * The review protocol (notes JSON, anchor offsets, inbox) stays in
 * tools/doc_review/. This file only adapts an existing review HTML page into
 * an isolated, DSH-theme-aware presentation fragment and builds the same
 * complete UserMessage shape the notify path needs.
 */

import { randomUUID } from 'node:crypto'

/** The wrapper class the Client puts around a reviewed document. */
export const DOC_SCOPE = 'zyr-doc-scope'

/**
 * Transitional bridge for a review server process that predates `notify:false`.
 *
 * The running standalone server (started before this change, so it cannot be
 * restarted while a reviewer is using it) always posts a legacy notification
 * to /zyagent-doc-review/notify with its fixed DOC_REVIEW_SESSION_ID after a
 * note is stored. The DSH UI reports the correct session itself. To stop the
 * legacy route from also waking that fixed session, the UI host claims the
 * note by its exact payload just before saving; the legacy handler consumes
 * the claim and returns without calling followup.
 *
 * A claim expires as soon as the save round-trip ends, so standalone notes
 * keep their old notify behavior. Once the server has the new code it sends
 * no legacy POST for UI-created notes and the claim simply goes unused.
 */
const NOTIFY_CLAIMS = Symbol.for('zyagent.doc-review.notify-claims')

function claimList() {
  const existing = globalThis[NOTIFY_CLAIMS]
  if (Array.isArray(existing)) return existing
  const created = []
  globalThis[NOTIFY_CLAIMS] = created
  return created
}

/** Normalize the fields both sides compare (the server slices quote/text). */
export function notifyClaimKey(slug, quote, text) {
  return {
    slug: String(slug || '').trim(),
    quote: String(quote || '').slice(0, 1400).trim(),
    text: String(text || '').trim().slice(0, 4000).trim(),
  }
}

/** Claim one upcoming legacy notification; call the returned disposer after the save. */
export function claimLegacyNotify(slug, quote, text) {
  const claim = notifyClaimKey(slug, quote, text)
  claimList().push(claim)
  return () => {
    const list = claimList()
    const index = list.indexOf(claim)
    if (index >= 0) list.splice(index, 1)
  }
}

/** Called by the legacy notify handler; returns true when this note is owned by the DSH UI. */
export function consumeLegacyNotify(slug, quote, text) {
  const wanted = notifyClaimKey(slug, quote, text)
  const list = claimList()
  const index = list.findIndex((claim) => claim
    && claim.slug === wanted.slug
    && claim.quote === wanted.quote
    && claim.text === wanted.text)
  if (index < 0) return false
  list.splice(index, 1)
  return true
}

/**
 * Build a complete DSH UserMessage. `id` and `role` are required: a message
 * without them is persisted and every later model request fails validation.
 * @param {string} text
 * @returns {{id: string, role: 'user', content: Array<{type: 'text', text: string}>, source: {kind: string}}}
 */
export function createFollowupMessage(text) {
  return {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: 'doc-review' },
  }
}

/** Truncate a review value the same way the standalone notify route does. */
function clip(value, max) {
  return typeof value === 'string' ? value.slice(0, max) : ''
}

/**
 * Text of the followup that wakes the session shown in the DSH WebUI.
 * Includes the repository root because the review lives in another DSH
 * workspace than the one a reviewer may currently be reading.
 * @param {{slug: string, note: Record<string, unknown>, repoRoot?: string, projectId?: string, projectLabel?: string}} input
 * @returns {string}
 */
export function buildFollowupText({ slug, note, repoRoot, projectId, projectLabel }) {
  const noteId = clip(note?.id, 80)
  const quote = clip(note?.quote, 1400)
  const text = clip(note?.text, 4000)
  const projectName = clip(projectLabel || projectId || '', 120)
  const projectSuffix = projectId && projectId !== projectName ? ` (${clip(projectId, 60)})` : ''
  const repoHint = typeof repoRoot === 'string' && repoRoot.trim() !== ''
    ? `仓库: ${repoRoot.trim()}`
    : ''
  const toolNoteId = noteId || '<note-id>'
  const toolProject = projectId ? `, project: "${clip(projectId, 60)}"` : ''
  return [
    '[dsh-doc-review] 新的文档 review 批注已创建（事件触发，不是轮询）',
    projectName ? `项目: ${projectName}${projectSuffix}` : '',
    slug ? `文档: ${slug}` : '',
    noteId ? `note: ${noteId}` : '',
    quote ? `引用: ${quote}` : '',
    text ? `批注: ${text}` : '',
    '',
    repoHint,
    '请使用 DSH 的 doc_review 工具（不需要 shell）处理这条批注：',
    `1) doc_review_get(noteId: "${toolNoteId}"${toolProject}) 读取完整 quote / text / anchor 上下文；`,
    '2) 按批注修改对应的文档或源文件（必要时重新生成 review HTML）；',
    `3) 验证后调用 doc_review_set_status(noteId: "${toolNoteId}", status: "resolved") 标记。`,
    '只处理这（些）批注，不要重读全文。',
  ].filter(Boolean).join('\n')
}

/**
 * Text of the followup for a task-node feedback note created in the Task tree
 * view. Node feedback is separate from plan/nodes Markdown and from document
 * review notes; the agent reads it through the plan_feedback tools.
 */
export function buildPlanFeedbackFollowupText({ nodeId, nodeTitle, note, repoRoot, projectId, projectLabel }) {
  const noteId = clip(note?.id, 80)
  const text = clip(note?.text, 4000)
  const projectName = clip(projectLabel || projectId || '', 120)
  const projectSuffix = projectId && projectId !== projectName ? ` (${clip(projectId, 60)})` : ''
  const repoHint = typeof repoRoot === 'string' && repoRoot.trim() !== ''
    ? `仓库: ${repoRoot.trim()}`
    : ''
  const nodeLabel = [clip(nodeId, 100), clip(nodeTitle, 200)].filter(Boolean).join('｜')
  const toolNoteId = noteId || '<feedback-id>'
  const toolProject = projectId ? `, project: "${clip(projectId, 60)}"` : ''
  return [
    '[dsh-doc-review] 新的任务树节点反馈已创建（事件触发，不是轮询）',
    projectName ? `项目: ${projectName}${projectSuffix}` : '',
    nodeLabel ? `任务节点: ${nodeLabel}` : '',
    noteId ? `feedback: ${noteId}` : '',
    text ? `反馈: ${text}` : '',
    '',
    repoHint,
    '请使用 DSH 的 plan_feedback / plan_tree 工具（不需要 shell）处理这条反馈：',
    `1) plan_feedback_get(noteId: "${toolNoteId}"${toolProject}) 读取全文；`,
    '2) 需要时用 plan_tree_get 读取节点详情，按反馈决定是否调整任务；',
    `3) 验证后调用 plan_feedback_set_status(noteId: "${toolNoteId}", status: "resolved") 标记。`,
    '只处理这（些）反馈，不要重读整个计划。',
  ].filter(Boolean).join('\n')
}

/** Decode the small entity set an HTML <title> can contain. */
function decodeEntities(text) {
  return String(text ?? '')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

/**
 * Whether the rendered body still contains the annotatable review article.
 * Only these documents can anchor a new note (same rule as annotator.js).
 */
export function isReviewable(html) {
  return /<article\b[^>]*\bclass\s*=\s*["'][^"']*\bdoc\b/i.test(html)
}

/**
 * Turn a full review page served by the standalone server into a body
 * fragment plus its stylesheet. Injected annotator assets and every script
 * are removed: the DSH Client owns annotation and does not execute page
 * scripts. The article DOM is left byte-for-byte intact so text offsets keep
 * matching the anchors written by the standalone annotator.
 * @param {string} page
 * @returns {{title: string, html: string, css: string, reviewable: boolean, bytes: number}}
 */
export function extractDocument(page) {
  const source = String(page ?? '')
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(source)
  const title = titleMatch ? decodeEntities(titleMatch[1].replace(/\s+/g, ' ').trim()) : ''

  const cssParts = []
  source.replace(/<style\b[^>]*>([\s\S]*?)<\/style>/gi, (_, css) => {
    cssParts.push(css)
    return ''
  })
  const css = cssParts.join('\n')

  const bodyOpen = /<body\b[^>]*>/i.exec(source)
  let html = bodyOpen
    ? source.slice(bodyOpen.index + bodyOpen[0].length, (() => {
      const close = source.toLowerCase().lastIndexOf('</body>')
      return close >= 0 ? close : source.length
    })())
    : source

  // The standalone server injects these right before </body>. Keep the
  // fragment free of them; scripts are inert under innerHTML anyway and would
  // only execute if someone deliberately reintroduced them.
  html = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<script\b[^>]*\/>/gi, '')
    .replace(/<link\b[^>]*\/review-assets\/[^>]*>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
  // Some hand-authored pages keep an inline event handler. It is harmless
  // (its script is gone) but strip it so no dead control pretends to work.
  html = html.replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*')/gi, '')

  return { title, html: html.trim(), css, reviewable: isReviewable(html), bytes: Buffer.byteLength(html) }
}

/** Split a selector list on top-level commas (quotes, parens and brackets aware). */
function splitTopLevel(list, separator) {
  const out = []
  let current = ''
  let quote = null
  let paren = 0
  let bracket = 0
  for (let i = 0; i < list.length; i++) {
    const char = list[i]
    if (quote) {
      current += char
      if (char === '\\') { current += list[++i] ?? ''; continue }
      if (char === quote) quote = null
      continue
    }
    if (char === '"' || char === "'") { quote = char; current += char; continue }
    if (char === '(') paren++
    else if (char === ')') paren--
    else if (char === '[') bracket++
    else if (char === ']') bracket--
    if (char === separator && paren === 0 && bracket === 0) { out.push(current); current = ''; continue }
    current += char
  }
  out.push(current)
  return out
}

/** Prefix one selector so it only matches inside the document scope. */
function scopeSelector(selector, scope) {
  const sel = selector.trim()
  if (!sel) return sel
  const root = '.' + scope
  if (sel === ':root' || sel === 'html' || sel === 'body') return root
  if (sel === '*') return root + ' *'
  const lead = /^(?::root|html|body)(?=$|[\s>+~.:#\[])/.exec(sel)
  if (lead) {
    let rest = sel.slice(lead[0].length)
    if (/^\s*[>+~]/.test(rest)) rest = ' ' + rest.replace(/^\s*[>+~]\s*/, '')
    return root + rest
  }
  if (sel.startsWith('&')) return root + sel.slice(1)
  return root + ' ' + sel
}

/**
 * Scope a document stylesheet under one wrapper class. Handles @media /
 * @supports / @layer recursively and leaves keyframes and font-face bodies
 * untouched. prefers-color-scheme blocks are dropped: the surrounding DSH
 * theme tokens (not the OS preference) choose light or dark.
 * @param {string} css
 * @param {string} [scope]
 * @returns {string}
 */
export function scopeCss(css, scope = DOC_SCOPE) {
  let i = 0
  const n = css.length
  let out = ''

  const readSpace = () => {
    const start = i
    while (i < n) {
      if (/\s/.test(css[i])) i++
      else if (css[i] === '/' && css[i + 1] === '*') {
        const close = css.indexOf('*/', i + 2)
        i = close < 0 ? n : close + 2
      } else break
    }
    return css.slice(start, i)
  }

  while (i < n) {
    out += readSpace()
    if (i >= n) break
    if (css[i] === '}') { i++; continue }

    const start = i
    let quote = null
    let paren = 0
    let bracket = 0
    while (i < n) {
      const char = css[i]
      if (quote) {
        if (char === '\\') { i += 2; continue }
        if (char === quote) quote = null
        i++
        continue
      }
      if (char === '"' || char === "'") { quote = char; i++; continue }
      if (char === '/' && css[i + 1] === '*') {
        const close = css.indexOf('*/', i + 2)
        i = close < 0 ? n : close + 2
        continue
      }
      if (char === '(') paren++
      else if (char === ')') paren--
      else if (char === '[') bracket++
      else if (char === ']') bracket--
      else if (paren === 0 && bracket === 0 && (char === '{' || char === ';')) break
      i++
    }
    const prelude = css.slice(start, i).trim()
    if (i >= n) { out += prelude; break }
    if (css[i] === ';') { out += prelude + ';'; i++; continue }

    let depth = 0
    let j = i
    let bodyQuote = null
    while (j < n) {
      const char = css[j]
      if (bodyQuote) {
        if (char === '\\') j += 2
        else { if (char === bodyQuote) bodyQuote = null; j++ }
        continue
      }
      if (char === '"' || char === "'") { bodyQuote = char; j++; continue }
      if (char === '/' && css[j + 1] === '*') {
        const close = css.indexOf('*/', j + 2)
        j = close < 0 ? n : close + 2
        continue
      }
      if (char === '{') depth++
      else if (char === '}') { depth--; if (depth === 0) break }
      j++
    }
    const body = css.slice(i + 1, j)

    if (prelude.startsWith('@')) {
      const atName = (/^@([\w-]+)/.exec(prelude) || [])[1] || ''
      if (/prefers-color-scheme\s*:\s*dark/i.test(prelude)) {
        // DSH theme tokens drive the color scheme instead.
      } else if (['media', 'supports', 'layer', 'container', 'document', 'scope'].includes(atName)) {
        out += prelude + '{' + scopeCss(body, scope) + '}'
      } else {
        out += prelude + '{' + body + '}'
      }
    } else {
      out += splitTopLevel(prelude, ',').map(part => scopeSelector(part, scope)).join(',') + '{' + body + '}'
    }
    i = j + 1
  }
  return out
}

/**
 * Tokens used by the review packet, remapped to DSH theme aliases. Later
 * !important declarations win over the document's own :root and dark blocks.
 * Literal colors stay only for artwork embedded in the document itself.
 * @param {string} [scope]
 * @returns {string}
 */
export function themeOverrides(scope = DOC_SCOPE) {
  const root = '.' + scope
  return [
    `${root} {`,
    '  --bg: var(--dsw-alias-bg-base) !important;',
    '  --paper: var(--dsw-alias-bg-base) !important;',
    '  --panel: var(--dsw-alias-bg-layer-1) !important;',
    '  --ink: var(--dsw-alias-label-primary) !important;',
    '  --text: var(--dsw-alias-label-primary) !important;',
    '  --dim: var(--dsw-alias-label-secondary) !important;',
    '  --muted: var(--dsw-alias-label-secondary) !important;',
    '  --text-muted: var(--dsw-alias-label-secondary) !important;',
    '  --line: var(--dsw-alias-border-l1) !important;',
    '  --hair: var(--dsw-alias-border-l1) !important;',
    '  --accent: var(--dsw-alias-brand-primary) !important;',
    '  --cyan: var(--dsw-alias-brand-primary) !important;',
    '  --accent-soft: color-mix(in srgb, var(--dsw-alias-brand-primary) 14%, var(--dsw-alias-bg-layer-1)) !important;',
    '  --soft: color-mix(in srgb, var(--dsw-alias-brand-primary) 10%, var(--dsw-alias-bg-layer-1)) !important;',
    '  --cyan-soft: color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, var(--dsw-alias-bg-layer-1)) !important;',
    '  --green: var(--dsw-alias-state-success-primary) !important;',
    '  --green-soft: color-mix(in srgb, var(--dsw-alias-state-success-primary) 12%, var(--dsw-alias-bg-layer-1)) !important;',
    '  --amber: var(--dsw-alias-state-warn-primary) !important;',
    '  --amber-soft: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 14%, var(--dsw-alias-bg-layer-1)) !important;',
    '  --rose: var(--dsw-alias-state-error-primary) !important;',
    '  --rose-soft: color-mix(in srgb, var(--dsw-alias-state-error-primary) 12%, var(--dsw-alias-bg-layer-1)) !important;',
    '  --code: var(--dsw-alias-bg-layer-2) !important;',
    '  --codeink: var(--dsw-alias-label-primary) !important;',
    '}',
    `${root} a { color: var(--dsw-alias-brand-primary); }`,
  ].join('\n')
}

/** The wire payload ready to send to the Client: isolated CSS + fragment. */
export function prepareDocument(page, scope = DOC_SCOPE) {
  const doc = extractDocument(page)
  return {
    ...doc,
    css: scopeCss(doc.css, scope) + '\n' + (doc.reviewable ? themeOverrides(scope) : ''),
  }
}
