/**
 * Host-side approximation of the annotator's text map for reviewable HTML.
 *
 * The browser builds its map with a TreeWalker over text nodes inside
 * `article.doc`: script/style/noscript are ignored, block boundaries do not
 * insert newlines, and HTML character references are decoded. Agent-created
 * notes must use that same coordinate system, so this module mirrors those
 * rules without needing a DOM implementation.
 */

import { readFileSync } from 'node:fs'

const NAMED_ENTITIES = JSON.parse(readFileSync(new URL('./html-entities.json', import.meta.url), 'utf8'))

const ARTICLE_OPEN = /<article\b[^>]*\bclass\s*=\s*["'][^"']*\bdoc\b[^>]*>/i

function decodeEntities(value) {
  return String(value).replace(/&(?:#([0-9]+)|#[xX]([0-9a-fA-F]+)|([A-Za-z][A-Za-z0-9]+));/g, (full, decimal, hex, named) => {
    if (decimal !== undefined || hex !== undefined) {
      const code = Number.parseInt(decimal ?? hex, decimal !== undefined ? 10 : 16)
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return '\ufffd'
      return String.fromCodePoint(code)
    }
    const entity = NAMED_ENTITIES[named + ';']
    return entity === undefined ? full : entity
  })
}

/** Return the inner HTML of the first `article.doc`, or null when absent. */
export function articleHtml(html) {
  const source = String(html ?? '').replace(/\r\n?/g, '\n')
  const open = ARTICLE_OPEN.exec(source)
  if (!open) return null
  const start = open.index + open[0].length
  const end = source.toLowerCase().indexOf('</article>', start)
  if (end === -1) return null
  return source.slice(start, end)
}

/** Decode and collect text nodes (excluding raw-text containers), matching the browser TreeWalker. */
export function htmlToText(html) {
  const source = String(html ?? '').replace(/\r\n?/g, '\n')
  let out = ''
  let i = 0
  while (i < source.length) {
    const lt = source.indexOf('<', i)
    if (lt === -1) {
      out += decodeEntities(source.slice(i))
      break
    }
    if (lt > i) out += decodeEntities(source.slice(i, lt))
    if (source.startsWith('<!--', lt)) {
      const end = source.indexOf('-->', lt + 4)
      i = end === -1 ? source.length : end + 3
      continue
    }
    let j = lt + 1
    let quote = null
    for (; j < source.length; j++) {
      const ch = source[j]
      if (quote) {
        if (ch === quote) quote = null
      } else if (ch === '"' || ch === "'") {
        quote = ch
      } else if (ch === '>') {
        break
      }
    }
    if (j >= source.length) {
      out += decodeEntities(source.slice(lt))
      break
    }
    const tag = source.slice(lt, j + 1)
    const closing = /^<\s*\//.test(tag)
    const nameMatch = /^<\s*\/?\s*([A-Za-z][A-Za-z0-9:-]*)/.exec(tag)
    const name = nameMatch ? nameMatch[1].toLowerCase() : ''
    i = j + 1
    if (!closing && ['script', 'style', 'noscript', 'template', 'xmp', 'iframe', 'noembed', 'noframes'].includes(name)) {
      if (/\/\s*>$/.test(tag)) continue
      const close = new RegExp('</\\s*' + name + '\\s*>', 'i').exec(source.slice(i))
      i = close ? i + close.index + close[0].length : source.length
    }
  }
  return out
}

/** Text map for the annotated article (not the page chrome around it). */
export function articleText(html) {
  const body = articleHtml(html)
  return body === null ? null : htmlToText(body)
}

function occurrencesOf(haystack, needle) {
  const hits = []
  if (!needle) return hits
  let at = 0
  while ((at = haystack.indexOf(needle, at)) !== -1) {
    hits.push(at)
    at += Math.max(1, needle.length)
  }
  return hits
}

/**
 * Locate an agent-supplied quote in the document text.
 * Whitespace is ignored only when an exact match does not exist.
 * @returns {{ok: true, start: number, end: number, quote: string, occurrence: number, occurrences: number, match: string}
 *   | {ok: false, error: string, occurrences: number}}
 */
export function locateQuote(text, quote, occurrence) {
  const haystack = String(text ?? '')
  const needle = String(quote ?? '').trim()
  if (!needle) return { ok: false, error: 'quote is required', occurrences: 0 }

  let hits = occurrencesOf(haystack, needle).map((start) => ({ start, end: start + needle.length }))
  let match = 'exact'
  if (hits.length === 0) {
    const compact = (value) => {
      let chars = ''
      const index = []
      for (let i = 0; i < value.length; i++) {
        if (!/\s/.test(value[i])) {
          chars += value[i]
          index.push(i)
        }
      }
      return { chars, index }
    }
    const h = compact(haystack)
    const n = compact(needle)
    if (n.chars.length > 0) {
      hits = occurrencesOf(h.chars, n.chars).map((at) => ({
        start: h.index[at],
        end: h.index[at + n.chars.length - 1] + 1,
      }))
      if (hits.length > 0) match = 'whitespace'
    }
  }

  if (hits.length === 0) {
    return { ok: false, error: 'quote not found in this document text; read doc_review_read_document and quote an exact passage', occurrences: 0 }
  }
  if (occurrence === undefined || occurrence === null) {
    if (hits.length !== 1) {
      return {
        ok: false,
        error: 'quote occurs ' + hits.length + ' times; pass occurrence (1-based) or a longer quote',
        occurrences: hits.length,
      }
    }
    const hit = hits[0]
    return { ok: true, ...hit, quote: haystack.slice(hit.start, hit.end), occurrence: 1, occurrences: 1, match }
  }
  if (!Number.isInteger(occurrence) || occurrence < 1 || occurrence > hits.length) {
    return { ok: false, error: 'occurrence must be an integer from 1 to ' + hits.length, occurrences: hits.length }
  }
  const hit = hits[occurrence - 1]
  return { ok: true, ...hit, quote: haystack.slice(hit.start, hit.end), occurrence, occurrences: hits.length, match }
}
