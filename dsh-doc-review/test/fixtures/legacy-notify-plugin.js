/**
 * zyagent rich-document review → DSH session event bridge.
 *
 * The standalone review server posts here after a note is stored. This host
 * plugin looks up the live Agent by session id and calls Agent.followup(), the
 * same wake-up path as a new user input. No polling, no scheduler.
 */

import { randomUUID } from 'node:crypto'

export const name = 'zyagent-doc-review-notify';

// Shared with projects/dsh-doc-review (same symbol, no cross-package import so
// this linked bundle works when only this two-file package is installed).
const NOTIFY_CLAIMS = Symbol.for('zyagent.doc-review.notify-claims')

function claimFields(slug, quote, text) {
  return {
    slug: String(slug || '').trim(),
    quote: String(quote || '').slice(0, 1400).trim(),
    text: String(text || '').trim().slice(0, 4000).trim(),
  }
}

/** Consume a short-lived claim created by the DSH review UI host before its save. */
function consumeLegacyNotify(slug, quote, text) {
  const list = globalThis[NOTIFY_CLAIMS]
  if (!Array.isArray(list)) return false
  const wanted = claimFields(slug, quote, text)
  const index = list.findIndex((claim) => claim
    && claim.slug === wanted.slug
    && claim.quote === wanted.quote
    && claim.text === wanted.text)
  if (index < 0) return false
  list.splice(index, 1)
  return true
}

export function apply(ctx) {
  const webServer = ctx.get('webServer');
  if (!webServer || typeof webServer.register !== 'function') {
    console.warn('[zyagent-doc-review-notify] webServer.register unavailable; no notify route registered');
    return;
  }

  const handler = async (request, response) => {
    if (request.method !== 'POST') {
      sendJson(response, 405, { ok: false, error: 'method-not-allowed' });
      return;
    }

    let body;
    try {
      body = await readBody(request);
    } catch {
      sendJson(response, 400, { ok: false, error: 'invalid-json' });
      return;
    }

    const sessionId = typeof body?.sessionId === 'string' ? body.sessionId.trim() : '';
    if (!sessionId) {
      sendJson(response, 400, { ok: false, error: 'sessionId-required' });
      return;
    }

    const doc = clean(body?.doc, 160);
    const noteId = clean(body?.noteId, 80);
    const quote = clean(body?.quote, 1400);
    const note = clean(body?.text, 4000);

    // While the running server predates `notify:false`, the DSH review UI
    // claims its own saves so this legacy fixed-session route stays silent;
    // the UI host wakes the session derived from the DSH WebUI itself.
    if (consumeLegacyNotify(doc, quote, note)) {
      sendJson(response, 200, { ok: true, doc, noteId, queued: false, suppressed: true });
      return;
    }

    try {
      const agents = ctx.get('agents');
      const agent = agents && typeof agents.get === 'function' ? agents.get(sessionId) : undefined;
      if (!agent) {
        sendJson(response, 404, { ok: false, error: 'session-not-live' });
        return;
      }
      if (typeof agent.followup !== 'function') {
        sendJson(response, 500, { ok: false, error: 'followup-unavailable' });
        return;
      }

      const message = [
        '[dsh-doc-review] 新的文档 review 批注已创建（事件触发，不是轮询）',
        doc ? '文档: ' + doc : '',
        noteId ? 'note: ' + noteId : '',
        quote ? '引用: ' + quote : '',
        note ? '批注: ' + note : '',
        '',
        '请运行 `python3 tools/doc_review/cli.py inbox --json` 读取完整 notes 及上下文；',
        '按批注修改对应设计稿（必要时重新生成 review HTML），完成后用',
        '`python3 tools/doc_review/cli.py set <note-id> resolved` 标记。只处理这（些）批注，不要重读全文。',
      ].filter(Boolean).join('\n');

      await agent.followup(createFollowupMessage(message));
      sendJson(response, 200, { ok: true, sessionId, doc, noteId, queued: true });
    } catch (error) {
      sendJson(response, 500, { ok: false, error: String(error?.message || error) });
    }
  };

  ctx.effect(() => webServer.register({
    kind: 'exact',
    path: '/zyagent-doc-review/notify',
    auth: 'anonymous',
    handler,
  }));

  console.log('[zyagent-doc-review-notify] POST /zyagent-doc-review/notify ready');
}

/** Build a complete DSH UserMessage: followup() needs the identified role-bearing shape. */
function createFollowupMessage(text) {
  return {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: 'doc-review' },
  }
}

function clean(value, max) {
  return typeof value === 'string' ? value.slice(0, max).trim() : '';
}

function sendJson(response, status, data) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(data));
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    let body = '';
    request.on('data', (chunk) => {
      body += chunk;
      if (body.length > 256 * 1024) {
        reject(new Error('body-too-large'));
        request.destroy();
      }
    });
    request.on('end', () => {
      try { resolve(JSON.parse(body || '{}')); } catch (error) { reject(error); }
    });
    request.on('error', reject);
  });
}
