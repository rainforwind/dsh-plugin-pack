// Browser half of the zyagent rich-document review panel.
//
// It registers a global sidebar panel (`sidebar.panellist` + `main`) and
// renders the reviewed document as a native React surface: the original
// article HTML is kept (so anchor offsets match standalone), while its
// stylesheet is scoped under one wrapper and its color tokens are remapped to
// DSH theme aliases by the Host. No iframe, no separate app.
//
// Notes are written through the authenticated host proxy, never to
// docs/reviews/*.json directly. The session shown in the main view is read
// from the Session list (`retainedBy.mainView`), not from fixed env vars.
window.__ModuleLoader__.load({
  id: 'dsh-doc-review',
  factory(require) {
    var module = { exports: {} }
    var exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useRef, useMemo } = React

    const NS = 'doc-review'
    const name = 'dsh-doc-review-client'
    const inject = ['slots', 'locale']

    const LS_SLUG = 'zyagent.docReview.slug'
    const LS_PROJECT = 'zyagent.docReview.project'
    const LS_SLUGS = 'zyagent.docReview.slugsByProject'
    const LS_NOTIFY_TARGETS = 'zyagent.docReview.notifyByProject'
    const NOTIFY_NONE = '__none__'
    const NOTIFY_PAGE_SIZE = 6
    const DOC_SCOPE = 'zyr-doc-scope'
    const POLL_MS = 4000

    // ── locale ──────────────────────────────────────────────────────────────

    const en = {
      nav: 'Document review',
      title: 'Document review',
      subtitle: 'Select text to add an anchored note. Saving one wakes the session chosen under Notify.',
      projectSelect: 'Project',
      docSelect: 'Document',
      notifyLabel: 'Notify',
      notifyAuto: 'Auto — {title}',
      notifyAutoNone: 'Auto — no current session',
      notifyNone: 'Do not notify (save only)',
      notifyHint: 'Choose which DSH session a saved note wakes. Auto follows the current main view session.',
      notifyRunning: 'running',
      notifyCurrent: 'current main view',
      notifyUnavailable: 'unavailable session',
      notifyNoGroup: 'No project',
      notifyNoSessions: 'No other sessions.',
      notifyShowMore: 'Show more ({count} left)',
      savedNoNotify: 'Note saved — notifications off for this project',
      allProjects: 'All projects',
      projects: 'Projects',
      projectsHint: 'Pick a project, then a document. Each project remembers its last document.',
      noProjects: 'No review projects are configured.',
      projectsFailed: 'Could not load projects: {error}',
      projectDocsSummary: '{docs} docs · {open} open',
      projectError: 'Unavailable: {error}',
      refresh: 'Refresh',
      loading: 'Loading…',
      loadingDoc: 'Loading document…',
      noDocs: 'There are no review documents under docs/architecture/review/.',
      docsFailed: 'Could not load documents: {error}',
      reviewFailed: 'Could not load notes: {error}',
      docFailed: 'Could not load the document: {error}',
      retry: 'Retry',
      sessionOn: 'Notify: {title}',
      sessionOff: 'No current session · save only',
      sessionOnTitle: 'Saving a note will try to wake this DSH session. The note is still saved if it is not live.',
      sessionOffTitle: 'Switch to a conversation first if the note should wake its session.',
      notes: 'Notes',
      close: 'Close',
      filterOpen: 'Open',
      filterResolved: 'Resolved',
      filterAll: 'All',
      noNotes: 'No notes in this view.',
      noNotesHint: 'Select text in the document, then choose Add note.',
      addNote: 'Add note',
      cancel: 'Cancel',
      save: 'Save note',
      saving: 'Saving…',
      composeLabel: 'On the selected text:',
      placeholder: 'Write your judgement, question, or change request…',
      textRequired: 'Write a note first.',
      jump: 'Jump',
      markResolved: 'Resolve',
      reopen: 'Reopen',
      delete: 'Delete',
      confirmDelete: 'Delete this note?',
      saved: 'Note saved',
      savedNotified: 'Note saved — notified {title}',
      savedNotLive: 'Note saved — that session is not live, so it was not notified',
      savedNoSession: 'Note saved — no current session, so it was not notified',
      savedNotifyFailed: 'Note saved — notification failed: {reason}',
      deleted: 'Note deleted',
      statusChanged: 'Status updated',
      noteOrphan: 'This note’s anchor is no longer in the document',
      notReviewable: 'This document has no annotatable article.doc body. New notes need one; existing notes are still listed.',
      notesToggle: 'Notes {count}',
      quoteShort: 'Selected text',
      loadingNotes: 'Loading notes…',
      saveError: 'Could not save note: {error}',
      updateError: 'Could not update the note: {error}',
      deleteError: 'Could not delete the note: {error}',
      openStandalone: 'Open in standalone',
      notifiedBadge: 'Notified current session',
      notNotifiedBadge: 'Not notified',
      ariaNoteActions: 'Selected text actions',
      ariaFilter: 'Filter notes',
    }

    const zh = {
      nav: '文档 Review',
      title: '文档 Review',
      subtitle: '在正文中选中文字添加锚定批注；保存批注会唤醒「通知」中选择的会话。',
      projectSelect: '项目',
      docSelect: '文档',
      notifyLabel: '通知',
      notifyAuto: '自动：{title}',
      notifyAutoNone: '自动：当前无会话',
      notifyNone: '不通知（仅保存）',
      notifyHint: '选择保存批注时要唤醒的 DSH 会话；「自动」跟随当前主视图会话。',
      notifyRunning: '运行中',
      notifyCurrent: '当前主视图',
      notifyUnavailable: '会话已不可用',
      notifyNoGroup: '未分组',
      notifyNoSessions: '没有其它会话。',
      notifyShowMore: '加载更多（剩余 {count}）',
      savedNoNotify: '已保存批注，此项目已关闭通知（仅保存）',
      allProjects: '所有项目',
      projects: '项目',
      projectsHint: '先选项目，再选文档；每个项目会记住上次看的文档。',
      noProjects: '还没有配置 review 项目。',
      projectsFailed: '加载项目失败：{error}',
      projectDocsSummary: '{docs} 篇文档 · {open} 个未解决',
      projectError: '不可用：{error}',
      refresh: '刷新',
      loading: '加载中…',
      loadingDoc: '加载文档…',
      noDocs: 'docs/architecture/review/ 下还没有可 review 的文档。',
      docsFailed: '加载文档列表失败：{error}',
      reviewFailed: '加载批注失败：{error}',
      docFailed: '加载文档失败：{error}',
      retry: '重试',
      sessionOn: '通知：{title}',
      sessionOff: '无当前会话 · 仅保存',
      sessionOnTitle: '保存批注会尝试唤醒这个 DSH 会话；它不在线时 note 仍会保存。',
      sessionOffTitle: '如果要唤醒会话，请先在侧栏选择一个对话。',
      notes: '批注',
      close: '关闭',
      filterOpen: '未解决',
      filterResolved: '已解决',
      filterAll: '全部',
      noNotes: '这里还没有批注。',
      noNotesHint: '在正文中选中一段文字，然后点“添加批注”。',
      addNote: '添加批注',
      cancel: '取消',
      save: '保存批注',
      saving: '保存中…',
      composeLabel: '对选中的文字：',
      placeholder: '写下你的判断、疑问或要修改的点…',
      textRequired: '请先写批注内容。',
      jump: '跳转',
      markResolved: '标记解决',
      reopen: '重新打开',
      delete: '删除',
      confirmDelete: '删除这条批注？',
      saved: '已保存批注',
      savedNotified: '已保存批注，并已通知：{title}',
      savedNotLive: '已保存批注；目标会话不在线，未通知',
      savedNoSession: '已保存批注；当前没有打开的会话，未通知',
      savedNotifyFailed: '已保存批注；通知失败：{reason}',
      deleted: '已删除批注',
      statusChanged: '已更新状态',
      noteOrphan: '这条批注的锚点在当前文档中找不到了',
      notReviewable: '这篇文档没有可批注的 article.doc 正文，不能添加新批注；已有批注仍会列出。',
      notesToggle: '批注 {count}',
      quoteShort: '选中的文字',
      loadingNotes: '加载批注…',
      saveError: '保存批注失败：{error}',
      updateError: '更新批注失败：{error}',
      deleteError: '删除批注失败：{error}',
      openStandalone: '在 standalone 打开',
      notifiedBadge: '已通知当前会话',
      notNotifiedBadge: '未通知',
      ariaNoteActions: '选中文字操作',
      ariaFilter: '筛选批注',
    }

    let boundT = null

    function interpolate(text, params) {
      if (!params) return text
      return text.replace(/\{(\w+)\}/g, (whole, key) => (
        Object.prototype.hasOwnProperty.call(params, key) ? String(params[key]) : whole
      ))
    }

    function localLocale() {
      const code = (typeof navigator !== 'undefined' && navigator.language) || 'en'
      return String(code).toLowerCase().startsWith('zh') ? zh : en
    }

    function localT(key, params) {
      return interpolate(localLocale()[key] || key, params)
    }

    function composeT(tProp) {
      if (typeof tProp !== 'function') return localT
      return (key, params) => {
        let text
        try { text = tProp(key, params) } catch { text = undefined }
        if (text == null || text === '' || text === key) {
          try { text = boundT ? boundT(key, params) : undefined } catch { text = undefined }
        }
        if (text == null || text === '' || text === key) text = localT(key, params)
        return String(text)
      }
    }

    function useTranslator(tProp) {
      return useMemo(() => composeT(tProp), [tProp])
    }

    function shorten(value, max) {
      const text = String(value == null ? '' : value)
      return text.length > max ? text.slice(0, max - 1) + '…' : text
    }

    function formatTime(value) {
      if (!value) return ''
      const date = new Date(value)
      if (Number.isNaN(date.getTime())) return ''
      try { return date.toLocaleString() } catch { return String(value) }
    }

    function rememberedSlug(projectId) {
      try {
        const map = JSON.parse(localStorage.getItem(LS_SLUGS) || '{}')
        return map && typeof map === 'object' && !Array.isArray(map) ? String(map[projectId] || '') : ''
      } catch { return '' }
    }

    // ── host API ────────────────────────────────────────────────────────────

    function apiUrl(path) {
      const relative = 'zyagent-doc-review/api/' + String(path).replace(/^\/+/, '')
      if (typeof document === 'undefined' || !document.baseURI) return '/' + relative
      const url = new URL(relative, document.baseURI)
      return url.pathname + url.search
    }

    async function requestJson(path, options) {
      let response
      try {
        response = await fetch(apiUrl(path), options)
      } catch (error) {
        throw new Error('network: ' + String((error && error.message) || error))
      }
      let data = {}
      try { data = await response.json() } catch { data = {} }
      if (!response.ok || data.ok === false) {
        const message = data.detail ? (data.error || 'error') + ': ' + data.detail : (data.error || ('HTTP ' + response.status))
        const failure = new Error(String(message))
        failure.status = response.status
        failure.data = data
        throw failure
      }
      return data
    }

    function errorMessage(error) {
      return String((error && error.message) || error)
    }

    // ── anchor helpers (same protocol as tools/doc_review/annotator.js) ──────

    function buildTextMap(article) {
      const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
          if (!node.nodeValue) return NodeFilter.FILTER_REJECT
          const el = node.parentElement
          if (!el || el.closest('script,style,noscript')) return NodeFilter.FILTER_REJECT
          return NodeFilter.FILTER_ACCEPT
        },
      })
      let text = ''
      const nodes = []
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const start = text.length
        text += node.nodeValue
        nodes.push({ node, start, end: text.length })
      }
      return { text, nodes }
    }

    function offsetOf(map, container, offset) {
      if (!container || container.nodeType !== 3) return null
      for (const entry of map.nodes) {
        if (entry.node === container) return entry.start + Math.min(Math.max(offset, 0), entry.end - entry.start)
      }
      return null
    }

    function rangeFromOffsets(map, start, end) {
      if (!map.nodes.length || start < 0 || end <= start) return null
      const first = map.nodes.find(entry => start >= entry.start && start < entry.end) || map.nodes[0]
      const last = map.nodes.find(entry => end > entry.start && end <= entry.end) || map.nodes[map.nodes.length - 1]
      try {
        const range = document.createRange()
        range.setStart(first.node, Math.max(0, Math.min(start - first.start, first.end - first.start)))
        range.setEnd(last.node, Math.max(0, Math.min(end - last.start, last.end - last.start)))
        return range
      } catch { return null }
    }

    function rangeForNote(note, map) {
      if (!note || !note.quote) return null
      if (Number.isInteger(note.start) && Number.isInteger(note.end)
        && map.text.slice(note.start, note.end) === note.quote) {
        return rangeFromOffsets(map, note.start, note.end)
      }
      let best = -1
      let at = 0
      while ((at = map.text.indexOf(note.quote, at)) !== -1) {
        if (best < 0 || Math.abs(at - (note.start || 0)) < Math.abs(best - (note.start || 0))) best = at
        at += Math.max(1, note.quote.length)
      }
      return best >= 0 ? rangeFromOffsets(map, best, best + note.quote.length) : null
    }

    // ── panel styling (only DSH alias tokens; literals are artwork only) ─────

    const PANEL_CSS = String.raw`
.zyr-root{position:relative;display:flex;flex:1 1 auto;flex-direction:column;width:100%;height:100%;min-width:0;min-height:0;overflow:hidden;box-sizing:border-box;container-type:inline-size;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-family:var(--dsw-font-family,-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Noto Sans SC",sans-serif);font-size:13px;line-height:1.5}
.zyr-root *,.zyr-root *::before,.zyr-root *::after{box-sizing:border-box}
.zyr-header{display:flex;flex-direction:column;gap:10px;flex:none;padding:28px 24px 14px;border-bottom:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-base)}
html[data-platform="darwin"] .zyr-header{padding-top:calc(28px + var(--dsh-frame-top-clearance,0px))}
.zyr-headline{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:flex-end;gap:12px 20px;min-width:0}
.zyr-heading{min-width:0}
.zyr-kicker{font-size:11px;letter-spacing:.12em;text-transform:uppercase;font-weight:600;color:var(--dsw-alias-brand-primary)}
.zyr-title{margin:2px 0 0;font-size:20px;line-height:28px;font-weight:500}
.zyr-subtitle{margin:3px 0 0;max-width:620px;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
.zyr-controls{display:flex;flex-wrap:wrap;align-items:center;gap:8px 10px;min-width:0}
.zyr-field{display:flex;align-items:center;gap:8px;min-width:0}
.zyr-field-label{font-size:12px;color:var(--dsw-alias-label-secondary);white-space:nowrap}
.zyr-select{height:32px;max-width:min(360px,58vw);min-width:0;padding:0 8px;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md,8px);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px}
.zyr-notify-field{position:relative;min-width:0}
.zyr-notify-button{display:inline-flex;align-items:center;justify-content:space-between;gap:8px;height:32px;max-width:min(300px,64vw);min-width:0;padding:0 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md,8px);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;cursor:pointer}
@media (hover:hover){.zyr-notify-button:hover{background:var(--dsw-alias-interactive-bg-hover)}}
.zyr-notify-button:focus-visible,.zyr-notify-option:focus-visible,.zyr-notify-group-toggle:focus-visible,.zyr-notify-session:focus-visible,.zyr-notify-more:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.zyr-notify-button-label{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.zyr-notify-chevron{flex:none;color:var(--dsw-alias-label-secondary);font-size:11px}
.zyr-notify-popover{position:absolute;left:0;top:calc(100% + 6px);z-index:60;display:flex;flex-direction:column;width:min(400px,calc(100vw - 64px));max-height:min(70vh,520px);overflow:auto;padding:6px;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-overlay);box-shadow:var(--dsw-shadow-lv2,0 6px 24px rgba(0,0,0,.18))}
.zyr-notify-option{display:block;width:100%;padding:7px 9px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:1.45;text-align:left;cursor:pointer}
@media (hover:hover){.zyr-notify-option:hover,.zyr-notify-group-toggle:hover,.zyr-notify-session:hover,.zyr-notify-more:hover{background:var(--dsw-alias-interactive-bg-hover)}}
.zyr-notify-option[data-on="true"]{background:var(--dsw-alias-interactive-bg-hover);font-weight:600}
.zyr-notify-divider{height:1px;margin:5px 2px;background:var(--dsw-alias-border-l1)}
.zyr-notify-empty{padding:10px 8px;color:var(--dsw-alias-label-secondary);font-size:12px}
.zyr-notify-group + .zyr-notify-group{border-top:1px solid var(--dsw-alias-border-l1)}
.zyr-notify-group-toggle{display:flex;align-items:center;gap:6px;width:100%;padding:7px 8px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;text-align:left;cursor:pointer}
.zyr-notify-group-name{flex:1 1 auto;min-width:0;font-weight:600;overflow-wrap:anywhere}
.zyr-notify-group-count{flex:none;color:var(--dsw-alias-label-secondary);font-size:11px}
.zyr-notify-session{display:block;width:100%;padding:6px 8px 6px 24px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:1.4;text-align:left;cursor:pointer;overflow-wrap:anywhere}
.zyr-notify-session[data-current="true"]{font-weight:600}
.zyr-notify-more{margin:2px 0 4px 22px;padding:4px 8px;border:1px solid var(--dsw-alias-border-l2);border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;cursor:pointer}
.zyr-session{display:inline-flex;align-items:center;gap:6px;min-width:0;max-width:300px;padding:5px 10px;border:1px solid var(--dsw-alias-border-l1);border-radius:999px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.zyr-session-dot{flex:none;width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-brand-primary)}
.zyr-session[data-off="true"] .zyr-session-dot{background:var(--dsw-alias-state-idle-primary)}
.zyr-session-label{overflow:hidden;text-overflow:ellipsis}
.zyr-btn{display:inline-flex;align-items:center;justify-content:center;gap:4px;height:32px;padding:0 12px;border:0;border-radius:var(--dsw-radius-md,8px);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:18px;white-space:nowrap;cursor:pointer}
@media (hover:hover){.zyr-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}}
.zyr-btn:active:not(:disabled){background:var(--dsw-alias-interactive-bg-active)}
.zyr-btn:disabled{opacity:.4;cursor:not-allowed}
.zyr-btn-primary{background:var(--dsw-alias-button-primary-fill,var(--dsw-alias-brand-primary));color:var(--dsw-alias-label-primary-foreground,#fff)}
@media (hover:hover){.zyr-btn-primary:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover,var(--dsw-alias-brand-primary))}}
.zyr-btn-outline{box-shadow:inset 0 0 0 .5px var(--dsw-alias-border-l2)}
.zyr-btn-sm{height:26px;padding:0 8px;font-size:11px}
.zyr-btn-danger{color:var(--dsw-alias-state-error-primary)}
.zyr-iconbtn{width:28px;height:28px;padding:0;font-size:18px;line-height:1;border-radius:6px}
.zyr-btn:focus-visible,.zyr-select:focus-visible,.zyr-tab:focus-visible,.zyr-textarea:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.zyr-body{position:relative;display:flex;flex:1 1 auto;min-width:0;min-height:0;overflow:hidden}
.zyr-reader{position:relative;display:flex;flex:1 1 auto;flex-direction:column;min-width:0;min-height:0;overflow:hidden}
.zyr-doc-scroll{flex:1 1 auto;min-height:0;overflow:auto;scrollbar-gutter:stable;overscroll-behavior:contain}
.zyr-doc-scope{min-height:100%}
.zyr-doc-scope ::highlight(zyr-open){background-color:color-mix(in srgb,var(--dsw-alias-brand-primary) 22%,transparent)}
.zyr-doc-scope ::highlight(zyr-resolved){background-color:color-mix(in srgb,var(--dsw-alias-state-success-primary) 14%,transparent)}
.zyr-banner{flex:none;margin:10px 24px 0;padding:9px 12px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);font-size:12px}
.zyr-state{display:flex;flex:1 1 auto;align-items:center;justify-content:center;padding:48px 24px;color:var(--dsw-alias-label-secondary);font-size:13px;text-align:center}
.zyr-state-box{max-width:560px;display:flex;flex-direction:column;align-items:center;gap:10px}
.zyr-center{flex:1 1 auto;min-height:0;overflow:auto;padding:20px 24px 40px}
.zyr-center-inner{max-width:880px;margin:0 auto;display:flex;flex-direction:column;gap:12px}
.zyr-center-head{display:flex;flex-wrap:wrap;align-items:baseline;justify-content:space-between;gap:6px 16px}
.zyr-center-title{margin:0;font-size:18px;line-height:26px;font-weight:600}
.zyr-center-hint{color:var(--dsw-alias-label-secondary);font-size:12px}
.zyr-project{display:flex;align-items:center;justify-content:space-between;gap:14px;width:100%;padding:14px 16px;border:1px solid var(--dsw-alias-border-l1);border-radius:12px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);text-align:left;font:inherit;cursor:pointer}
@media (hover:hover){.zyr-project:hover{border-color:var(--dsw-alias-border-l2);background:var(--dsw-alias-interactive-bg-hover)}}
.zyr-project:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.zyr-project-main{display:flex;flex-direction:column;gap:4px;min-width:0}
.zyr-project-name{font-size:14px;font-weight:600;overflow-wrap:anywhere}
.zyr-project-sub{color:var(--dsw-alias-label-secondary);font-size:12px;overflow-wrap:anywhere}
.zyr-project-docs{color:var(--dsw-alias-label-secondary);font-size:11px;overflow-wrap:anywhere}
.zyr-project-arrow{flex:none;color:var(--dsw-alias-label-secondary);font-size:18px}
.zyr-project[data-error="true"]{border-color:var(--dsw-alias-state-error-primary)}
.zyr-project[data-error="true"] .zyr-project-sub{color:var(--dsw-alias-state-error-primary)}
.zyr-error{color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:1.5;overflow-wrap:anywhere}
.zyr-link{margin-left:8px;color:var(--dsw-alias-brand-primary);text-decoration:underline}
.zyr-empty{display:flex;flex-direction:column;gap:4px;padding:18px 4px;color:var(--dsw-alias-label-secondary);font-size:12px;text-align:center}
.zyr-hint{color:var(--dsw-alias-label-secondary);font-size:12px;opacity:.8}
.zyr-notes{display:flex;flex:0 0 348px;width:348px;flex-direction:column;min-height:0;border-left:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1)}
.zyr-notes-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex:none;padding:12px 14px 2px}
.zyr-notes-title{display:flex;align-items:center;gap:8px;font-size:13px}
.zyr-count{display:inline-flex;align-items:center;justify-content:center;min-width:20px;height:20px;padding:0 6px;border-radius:999px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-secondary);font-size:11px}
.zyr-notes-close{display:none}
.zyr-tabs{display:flex;flex-wrap:wrap;gap:4px;flex:none;padding:6px 14px 8px}
.zyr-tab{height:26px;padding:0 8px;border:1px solid transparent;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;cursor:pointer}
@media (hover:hover){.zyr-tab:hover{background:var(--dsw-alias-interactive-bg-hover)}}
.zyr-tab[data-on="true"]{border-color:var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-weight:600}
.zyr-notes-list{display:flex;flex:1 1 auto;flex-direction:column;gap:10px;min-height:0;overflow:auto;padding:2px 14px 16px}
.zyr-note{padding:10px 12px;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-base)}
.zyr-note[data-resolved="true"]{opacity:.72}
.zyr-note-quote{margin:0 0 6px;padding-left:8px;border-left:2px solid var(--dsw-alias-brand-primary);color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.5;white-space:pre-wrap;overflow-wrap:anywhere}
.zyr-note-text{margin:0 0 8px;font-size:13px;line-height:1.55;white-space:pre-wrap;overflow-wrap:anywhere}
.zyr-note-meta{display:flex;align-items:center;gap:8px;color:var(--dsw-alias-label-secondary);font-size:11px}
.zyr-status{font-size:11px;font-weight:600}
.zyr-status[data-status="open"]{color:var(--dsw-alias-brand-primary)}
.zyr-status[data-status="resolved"]{color:var(--dsw-alias-state-success-primary)}
.zyr-notify-badge{font-size:10px;line-height:1.4;color:var(--dsw-alias-label-secondary)}
.zyr-notify-badge[data-ok="false"]{color:var(--dsw-alias-state-warn-primary)}
.zyr-note-actions{display:flex;flex-wrap:wrap;gap:2px;margin:8px 0 0}
.zyr-compose{display:flex;flex-direction:column;gap:8px;flex:none;margin:0 14px 10px;padding:10px 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-base)}
.zyr-compose-label{font-size:11px;color:var(--dsw-alias-label-secondary)}
.zyr-compose-quote{margin:0;padding-left:8px;border-left:2px solid var(--dsw-alias-brand-primary);color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.5;white-space:pre-wrap;overflow-wrap:anywhere;max-height:120px;overflow:auto}
.zyr-textarea{width:100%;min-height:84px;resize:vertical;padding:8px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:1.5}
.zyr-compose-actions{display:flex;justify-content:flex-end;gap:6px}
.zyr-selectionbar{position:absolute;left:50%;bottom:16px;z-index:15;transform:translateX(-50%);display:flex;align-items:center;gap:6px;max-width:calc(100% - 32px);padding:6px 8px 6px 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:999px;background:var(--dsw-alias-bg-overlay);box-shadow:var(--dsw-shadow-lv2,0 6px 24px rgba(0,0,0,.18))}
.zyr-selection-quote{max-width:min(46vw,420px);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary);font-size:12px}
.zyr-toast{position:absolute;left:50%;bottom:70px;z-index:30;transform:translateX(-50%);max-width:min(90%,560px);padding:8px 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-overlay);box-shadow:var(--dsw-shadow-lv2,0 6px 24px rgba(0,0,0,.18));color:var(--dsw-alias-label-primary);font-size:12px;line-height:1.45;overflow-wrap:anywhere}
.zyr-toast[data-kind="error"]{border-color:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-state-error-primary)}
.zyr-notes-toggle{display:none;position:absolute;right:16px;bottom:16px;z-index:19;box-shadow:var(--dsw-shadow-lv2,0 4px 18px rgba(0,0,0,.2))}
.zyr-footer-note{flex:none;padding:0 24px 12px;color:var(--dsw-alias-label-secondary);font-size:11px}
@container (max-width: 1080px){
  .zyr-header{padding-left:16px;padding-right:16px}
  .zyr-doc-scroll{scrollbar-gutter:auto}
  .zyr-notes{position:absolute;left:0;right:0;top:auto;bottom:0;z-index:20;width:auto;max-height:72%;border-left:0;border-top:1px solid var(--dsw-alias-border-l2);border-radius:16px 16px 0 0;box-shadow:var(--dsw-shadow-lv3,0 -8px 30px rgba(0,0,0,.22));visibility:hidden;transform:translateY(104%);transition:transform .2s ease,visibility .2s;padding-bottom:env(safe-area-inset-bottom,0px)}
  .zyr-notes[data-open="true"]{visibility:visible;transform:none}
  .zyr-notes-close{display:inline-flex}
  .zyr-notes-toggle{display:inline-flex}
  .zyr-selectionbar{bottom:64px}
  .zyr-selection-quote{display:none}
  .zyr-field-label{display:none}
  .zyr-select{max-width:min(300px,70vw)}
  .zyr-banner{margin-left:16px;margin-right:16px}
  .zyr-center{padding-left:16px;padding-right:16px}
  .zyr-footer-note{padding-left:16px;padding-right:16px}
}
@media (pointer:coarse){
  .zyr-select,.zyr-textarea{font-size:16px}
  .zyr-btn-sm{height:32px;padding:0 10px}
  .zyr-tab{height:32px}
  .zyr-iconbtn{width:36px;height:36px}
}
@media (prefers-reduced-motion:reduce){
  .zyr-notes{transition:none}
}
`

    // ── small components ────────────────────────────────────────────────────

    function SidebarIcon(props) {
      const size = (props && props.size) || 18
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.7,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
      },
        h('path', { d: 'M7 3.5h7l4 4V21H7z' }),
        h('path', { d: 'M14 3.5v4h4' }),
        h('path', { d: 'M10 13h5M10 17h3' }),
      )
    }

    function retryBox(t, message, onRetry) {
      return h('div', { className: 'zyr-state' },
        h('div', { className: 'zyr-state-box' },
          h('div', { className: 'zyr-error' }, message),
          h('button', { type: 'button', className: 'zyr-btn zyr-btn-outline', onClick: onRetry }, t('retry')),
        ),
      )
    }

    function NoteCard(props) {
      const { note, busy, t, onJump, onStatus, onDelete, notify } = props
      const resolved = note.status === 'resolved'
      const notifyOk = !!notify && notify.attempted === true && notify.ok === true
      return h('article', { className: 'zyr-note', 'data-resolved': resolved ? 'true' : 'false' },
        h('blockquote', { className: 'zyr-note-quote' }, '“' + shorten(note.quote, 140) + '”'),
        h('p', { className: 'zyr-note-text' }, note.text),
        h('div', { className: 'zyr-note-meta' },
          h('span', { className: 'zyr-status', 'data-status': resolved ? 'resolved' : 'open' },
            resolved ? t('filterResolved') : t('filterOpen')),
          note.created_at ? h('time', { dateTime: note.created_at }, formatTime(note.created_at)) : null,
          notify
            ? h('span', {
              className: 'zyr-notify-badge',
              'data-ok': notifyOk ? 'true' : 'false',
              title: notifyOk ? (notify.sessionId || '') : (notify.reason || notify.error || ''),
            }, notifyOk ? t('notifiedBadge') : t('notNotifiedBadge'))
            : null,
        ),
        h('div', { className: 'zyr-note-actions' },
          h('button', { type: 'button', className: 'zyr-btn zyr-btn-sm', disabled: busy, onClick: onJump }, t('jump')),
          h('button', {
            type: 'button',
            className: 'zyr-btn zyr-btn-sm',
            disabled: busy,
            onClick: () => onStatus(resolved ? 'open' : 'resolved'),
          }, resolved ? t('reopen') : t('markResolved')),
          h('button', { type: 'button', className: 'zyr-btn zyr-btn-sm zyr-btn-danger', disabled: busy, onClick: onDelete }, t('delete')),
        ),
      )
    }

    // ── main page ───────────────────────────────────────────────────────────

    function ReviewPage(props) {
      const t = useTranslator(props.t)

      const currentSessionId = props.useSessions((state) => {
        if (!state || !state.byId) return null
        for (const id of Object.keys(state.byId)) {
          const row = state.byId[id]
          if (row && ((row.retainedBy && row.retainedBy.mainView) || 0) > 0) return id
        }
        return null
      })
      const currentSessionTitle = props.useSessions((state) => {
        if (!currentSessionId || !state || !state.byId) return ''
        const row = state.byId[currentSessionId]
        return row ? (row.displayTitle || row.title || currentSessionId) : currentSessionId
      })
      const sessionRows = props.useSessions((state) => {
        if (!state || !state.byId) return []
        return Object.values(state.byId)
          .filter((row) => row && row.id && !row.blank && row.origin !== 'subagent')
          .map((row) => ({
            id: row.id,
            title: row.displayTitle || row.title || row.id,
            updatedAt: row.updatedAt || 0,
            running: !!row.running,
            current: row.id === currentSessionId,
            cwd: typeof row.cwd === 'string' ? row.cwd : '',
          }))
          .sort((left, right) => (right.updatedAt || 0) - (left.updatedAt || 0))
      })

      const [projects, setProjects] = useState([])
      const [projectsLoading, setProjectsLoading] = useState(true)
      const [projectsError, setProjectsError] = useState('')
      const [projectsEpoch, setProjectsEpoch] = useState(0)
      const [projectId, setProjectId] = useState(() => {
        try { return localStorage.getItem(LS_PROJECT) || '' } catch { return '' }
      })
      const [showCenter, setShowCenter] = useState(false)
      const [notifyTarget, setNotifyTarget] = useState('')
      const [notifyOpen, setNotifyOpen] = useState(false)
      const [expandedNotifyGroups, setExpandedNotifyGroups] = useState({})
      const [docsEpoch, setDocsEpoch] = useState(0)
      const [slug, setSlug] = useState(() => {
        try { return localStorage.getItem(LS_SLUG) || '' } catch { return '' }
      })
      const [review, setReview] = useState(null)
      const [reviewError, setReviewError] = useState('')
      const [reviewEpoch, setReviewEpoch] = useState(0)
      const [doc, setDoc] = useState(null)
      const [docError, setDocError] = useState('')
      const [filter, setFilter] = useState('open')
      const [selection, setSelection] = useState(null)
      const [compose, setCompose] = useState(null)
      const [draft, setDraft] = useState('')
      const [composeError, setComposeError] = useState('')
      const [saving, setSaving] = useState(false)
      const [busyNoteIds, setBusyNoteIds] = useState({})
      const [notifyOutcomes, setNotifyOutcomes] = useState({})
      const [showNotes, setShowNotes] = useState(false)
      const [notice, setNotice] = useState(null)

      const activeProject = projects.find((project) => project.id === projectId) || null
      const docs = activeProject && Array.isArray(activeProject.docs) ? activeProject.docs : []
      const docsLoading = projectsLoading
      const docsError = projectsError || (activeProject && activeProject.error) || ''
      const selectedNotifyRow = sessionRows.find((row) => row.id === notifyTarget) || null
      const notifyTargetMissing = notifyTarget !== '' && notifyTarget !== NOTIFY_NONE && !selectedNotifyRow
      const effectiveNotifySessionId = notifyTarget === NOTIFY_NONE
        ? null
        : (notifyTarget || currentSessionId)
      const effectiveNotifyTitle = notifyTarget === NOTIFY_NONE
        ? ''
        : (notifyTarget ? (selectedNotifyRow ? selectedNotifyRow.title : notifyTarget) : currentSessionTitle)
      const notifyGroupMap = new Map()
      for (const row of sessionRows) {
        const key = String(row.cwd || '').replace(/[\\/]+$/, '')
        let group = notifyGroupMap.get(key)
        if (!group) {
          const parts = key.split(/[\\/]/).filter(Boolean)
          group = {
            key: key || '__no-project__',
            label: parts.length > 0 ? parts[parts.length - 1] : t('notifyNoGroup'),
            rows: [],
            current: false,
          }
          notifyGroupMap.set(key, group)
        }
        group.rows.push(row)
      }
      const notifyGroups = Array.from(notifyGroupMap.values())
        .map((group) => {
          const rows = group.rows.slice().sort((left, right) => (right.updatedAt || 0) - (left.updatedAt || 0))
          return { ...group, rows, current: rows.some((row) => row.current) }
        })
        .sort((left, right) => Number(right.current) - Number(left.current)
          || (right.rows[0]?.updatedAt || 0) - (left.rows[0]?.updatedAt || 0))

      const scopeRef = useRef(null)
      const captureTimer = useRef(0)
      const notifyRef = useRef(null)

      // Projects with their per-project document summaries. Refreshing this
      // list never resets the current document if it still exists.
      useEffect(() => {
        let cancelled = false
        setProjectsLoading(true)
        setProjectsError('')
        requestJson('/projects').then((data) => {
          if (cancelled) return
          const rows = Array.isArray(data.projects) ? data.projects : []
          setProjects(rows)
          setProjectsLoading(false)
          setProjectId((previous) => {
            if (previous && rows.some((row) => row.id === previous)) return previous
            return rows.length > 0 ? rows[0].id : ''
          })
        }).catch((error) => {
          if (cancelled) return
          setProjectsError(errorMessage(error))
          setProjectsLoading(false)
        })
        return () => { cancelled = true }
      }, [projectsEpoch])

      useEffect(() => {
        if (!projectId) return
        try { localStorage.setItem(LS_PROJECT, projectId) } catch { /* private mode */ }
      }, [projectId])

      useEffect(() => {
        if (!projectId) { setNotifyTarget(''); return }
        let stored = ''
        try {
          const map = JSON.parse(localStorage.getItem(LS_NOTIFY_TARGETS) || '{}')
          if (map && typeof map === 'object' && typeof map[projectId] === 'string') stored = map[projectId]
        } catch { /* private mode / malformed map */ }
        setNotifyTarget(stored)
      }, [projectId])

      useEffect(() => {
        if (!projectId || !slug) return
        try {
          localStorage.setItem(LS_SLUG, slug)
          let map = JSON.parse(localStorage.getItem(LS_SLUGS) || '{}')
          if (!map || typeof map !== 'object' || Array.isArray(map)) map = {}
          map[projectId] = slug
          localStorage.setItem(LS_SLUGS, JSON.stringify(map))
        } catch { /* private mode / malformed map */ }
      }, [projectId, slug])

      // A project switch must not keep a slug that belongs to another project.
      useEffect(() => {
        if (!projectId) return
        const project = projects.find((entry) => entry.id === projectId)
        if (!project) return
        const list = Array.isArray(project.docs) ? project.docs : []
        setSlug((previous) => {
          if (list.some((row) => row.slug === previous)) return previous
          const remembered = rememberedSlug(projectId)
          if (remembered && list.some((row) => row.slug === remembered)) return remembered
          if (list.some((row) => row.slug === 'ui-data-foundation')) return 'ui-data-foundation'
          return list.length > 0 ? list[0].slug : ''
        })
      }, [projects, projectId])

      // A new slug starts with a clean surface so old notes never appear on
      // the next document while its own review/doc requests are in flight.
      useEffect(() => {
        setReview(null)
        setReviewError('')
        setDoc(null)
        setDocError('')
        setSelection(null)
        setCompose(null)
        setComposeError('')
        setDraft('')
        setShowNotes(false)
      }, [projectId, slug])

      // Notes poll (UI list only; notifications are event-driven in the Host).
      useEffect(() => {
        if (!projectId || !slug) return
        let cancelled = false
        const load = () => {
          requestJson('/projects/' + encodeURIComponent(projectId) + '/docs/' + encodeURIComponent(slug)).then((data) => {
            if (cancelled) return
            setReview(data)
            setReviewError('')
          }).catch((error) => {
            if (!cancelled) setReviewError(errorMessage(error))
          })
        }
        load()
        const timer = setInterval(load, POLL_MS)
        return () => { cancelled = true; clearInterval(timer) }
      }, [projectId, slug, reviewEpoch])

      // Document fragment + scoped stylesheet (fetched on selection/refresh only).
      useEffect(() => {
        if (!projectId || !slug) return
        let cancelled = false
        setDocError('')
        requestJson('/projects/' + encodeURIComponent(projectId) + '/docs/' + encodeURIComponent(slug) + '/document').then((data) => {
          if (!cancelled) setDoc(data)
        }).catch((error) => {
          if (!cancelled) setDocError(errorMessage(error))
        })
        return () => { cancelled = true }
      }, [projectId, slug, docsEpoch])

      useEffect(() => {
        if (!notice) return
        const timer = setTimeout(() => setNotice(null), notice.kind === 'error' ? 15000 : 6000)
        return () => clearTimeout(timer)
      }, [notice])

      useEffect(() => () => clearTimeout(captureTimer.current), [])

      useEffect(() => {
        const onKey = (event) => {
          if (event.key !== 'Escape') return
          if (notifyOpen) {
            setNotifyOpen(false)
          } else if (compose) {
            setCompose(null)
            setComposeError('')
            setDraft('')
          } else if (selection) {
            setSelection(null)
          } else if (showNotes) {
            setShowNotes(false)
          }
        }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
      }, [notifyOpen, compose, selection, showNotes])

      useEffect(() => {
        if (!notifyOpen || typeof document === 'undefined' || typeof document.addEventListener !== 'function') return undefined
        const onPointerDown = (event) => {
          if (notifyRef.current && event.target instanceof Node && !notifyRef.current.contains(event.target)) {
            setNotifyOpen(false)
          }
        }
        document.addEventListener('mousedown', onPointerDown)
        return () => document.removeEventListener('mousedown', onPointerDown)
      }, [notifyOpen])

      // Touch selection handles do not produce mouseup/keyup. selectionchange
      // covers mobile and keyboard selection alike; the timer still lets the
      // browser finish updating the range before we read offsets.
      useEffect(() => {
        if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return undefined
        const onSelectionChange = () => {
          if (!scopeRef.current) return
          clearTimeout(captureTimer.current)
          captureTimer.current = setTimeout(captureSelection, 80)
        }
        document.addEventListener('selectionchange', onSelectionChange)
        return () => document.removeEventListener('selectionchange', onSelectionChange)
      }, [])

      function chooseSlug(value) {
        if (value === slug) return
        clearTimeout(captureTimer.current)
        setShowCenter(false)
        setSlug(value)
        setReview(null)
        setReviewError('')
        setDoc(null)
        setDocError('')
        setSelection(null)
        setCompose(null)
        setComposeError('')
        setDraft('')
        setShowNotes(false)
      }

      function chooseNotifyTarget(value) {
        setNotifyTarget(value)
        setNotifyOpen(false)
        if (!projectId) return
        try {
          let map = JSON.parse(localStorage.getItem(LS_NOTIFY_TARGETS) || '{}')
          if (!map || typeof map !== 'object' || Array.isArray(map)) map = {}
          if (value) map[projectId] = value
          else delete map[projectId]
          localStorage.setItem(LS_NOTIFY_TARGETS, JSON.stringify(map))
        } catch { /* private mode / malformed map */ }
      }

      function toggleNotifyMenu() {
        if (notifyOpen) { setNotifyOpen(false); return }
        setExpandedNotifyGroups({})
        setNotifyOpen(true)
      }

      function toggleNotifyGroup(key) {
        setExpandedNotifyGroups((previous) => ({
          ...previous,
          [key]: previous[key] ? 0 : NOTIFY_PAGE_SIZE,
        }))
      }

      function showMoreNotifyGroup(key, shownCount) {
        setExpandedNotifyGroups((previous) => ({
          ...previous,
          [key]: shownCount + NOTIFY_PAGE_SIZE,
        }))
      }

      function chooseProject(value) {
        if (!value) return
        clearTimeout(captureTimer.current)
        setNotifyOpen(false)
        setExpandedNotifyGroups({})
        setProjectId(value)
        setShowCenter(false)
        setDocsEpoch((current) => current + 1)
        setReviewEpoch((current) => current + 1)
        const project = projects.find((entry) => entry.id === value)
        if (project) {
          const list = Array.isArray(project.docs) ? project.docs : []
          const remembered = rememberedSlug(value)
          const picked = list.some((row) => row.slug === remembered)
            ? remembered
            : ((list.find((row) => row.slug === 'ui-data-foundation') || list[0] || {}).slug || '')
          setSlug(picked)
        } else {
          setSlug('')
        }
        setReview(null)
        setReviewError('')
        setDoc(null)
        setDocError('')
        setSelection(null)
        setCompose(null)
        setComposeError('')
        setDraft('')
        setShowNotes(false)
      }

      function openCenter() {
        clearTimeout(captureTimer.current)
        setShowCenter(true)
        setSelection(null)
        setCompose(null)
        setComposeError('')
        setDraft('')
        setShowNotes(false)
      }

      function refreshAll() {
        setProjectsEpoch((value) => value + 1)
        setDocsEpoch((value) => value + 1)
        setReviewEpoch((value) => value + 1)
      }

      function captureSelection() {
        const container = scopeRef.current
        if (!container) return
        const article = container.querySelector('article.doc')
        if (!article) { setSelection(null); return }
        const selectionObject = typeof window.getSelection === 'function' ? window.getSelection() : null
        if (!selectionObject || selectionObject.rangeCount === 0 || selectionObject.isCollapsed) {
          setSelection(null)
          return
        }
        const range = selectionObject.getRangeAt(0)
        if (!article.contains(range.commonAncestorContainer)) { setSelection(null); return }
        const map = buildTextMap(article)
        const start = offsetOf(map, range.startContainer, range.startOffset)
        const end = offsetOf(map, range.endContainer, range.endOffset)
        if (start == null || end == null || end <= start) { setSelection(null); return }
        const quote = map.text.slice(start, end)
        if (!quote.trim()) { setSelection(null); return }
        setSelection({
          quote,
          start,
          end,
          prefix: map.text.slice(Math.max(0, start - 32), start),
          suffix: map.text.slice(end, Math.min(map.text.length, end + 32)),
        })
      }

      function scheduleCapture() {
        clearTimeout(captureTimer.current)
        captureTimer.current = setTimeout(captureSelection, 30)
      }

      function beginCompose() {
        if (!selection) return
        setCompose({
          quote: selection.quote,
          start: selection.start,
          end: selection.end,
          prefix: selection.prefix,
          suffix: selection.suffix,
        })
        setDraft('')
        setComposeError('')
        setShowNotes(true)
      }

      function cancelCompose() {
        setCompose(null)
        setComposeError('')
        setDraft('')
      }

      async function saveCompose(event) {
        if (event && typeof event.preventDefault === 'function') event.preventDefault()
        if (!compose || saving) return
        const text = draft.trim()
        if (!text) { setComposeError(t('textRequired')); return }
        setSaving(true)
        setComposeError('')
        try {
          const body = {
            quote: compose.quote,
            start: compose.start,
            end: compose.end,
            prefix: compose.prefix,
            suffix: compose.suffix,
            text,
          }
          if (effectiveNotifySessionId) body.sessionId = effectiveNotifySessionId
          const data = await requestJson('/projects/' + encodeURIComponent(projectId) + '/docs/' + encodeURIComponent(slug) + '/notes', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          })
          setCompose(null)
          setDraft('')
          setSelection(null)
          setFilter('open')
          setReviewEpoch((value) => value + 1)
          setProjectsEpoch((value) => value + 1)
          try {
            const currentSelection = window.getSelection && window.getSelection()
            if (currentSelection) currentSelection.removeAllRanges()
          } catch { /* ignore */ }
          const notification = data && data.notify
          if (!notification || !notification.attempted) {
            setNotice({
              kind: 'neutral',
              text: t(notifyTarget === NOTIFY_NONE ? 'savedNoNotify' : 'savedNoSession'),
            })
          } else if (notification.ok) {
            setNotice({ kind: 'ok', text: t('savedNotified', { title: effectiveNotifyTitle || effectiveNotifySessionId || '' }) })
          } else if (notification.reason === 'session-not-live') {
            setNotice({ kind: 'neutral', text: t('savedNotLive') })
          } else {
            setNotice({
              kind: 'error',
              text: t('savedNotifyFailed', { reason: notification.error || notification.reason || '?' }),
            })
          }
          if (data && data.note && data.note.id) {
            setNotifyOutcomes((previous) => ({ ...previous, [data.note.id]: notification || null }))
          }
        } catch (error) {
          setComposeError(t('saveError', { error: errorMessage(error) }))
        } finally {
          setSaving(false)
        }
      }

      async function changeStatus(note, status) {
        setBusyNoteIds((previous) => ({ ...previous, [note.id]: true }))
        try {
          await requestJson(
            '/projects/' + encodeURIComponent(projectId) + '/docs/' + encodeURIComponent(slug) + '/notes/' + encodeURIComponent(note.id) + '/status',
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ status }),
            },
          )
          setReviewEpoch((value) => value + 1)
          setProjectsEpoch((value) => value + 1)
          setNotice({ kind: 'ok', text: t('statusChanged') })
        } catch (error) {
          setNotice({ kind: 'error', text: t('updateError', { error: errorMessage(error) }) })
        } finally {
          setBusyNoteIds((previous) => {
            const next = { ...previous }
            delete next[note.id]
            return next
          })
        }
      }

      async function removeNote(note) {
        let confirmed = true
        if (typeof window.confirm === 'function') {
          try { confirmed = window.confirm(t('confirmDelete')) } catch { confirmed = false }
        }
        if (!confirmed) return
        setBusyNoteIds((previous) => ({ ...previous, [note.id]: true }))
        try {
          await requestJson(
            '/projects/' + encodeURIComponent(projectId) + '/docs/' + encodeURIComponent(slug) + '/notes/' + encodeURIComponent(note.id),
            { method: 'DELETE' },
          )
          setReviewEpoch((value) => value + 1)
          setProjectsEpoch((value) => value + 1)
          setNotice({ kind: 'ok', text: t('deleted') })
        } catch (error) {
          setNotice({ kind: 'error', text: t('deleteError', { error: errorMessage(error) }) })
        } finally {
          setBusyNoteIds((previous) => {
            const next = { ...previous }
            delete next[note.id]
            return next
          })
        }
      }

      function jumpTo(note) {
        const container = scopeRef.current
        if (!container) return
        const article = container.querySelector('article.doc')
        if (!article) return
        const range = rangeForNote(note, buildTextMap(article))
        if (!range) {
          setNotice({ kind: 'neutral', text: t('noteOrphan') })
          return
        }
        const element = range.startContainer.parentElement || range.startContainer
        if (element && typeof element.scrollIntoView === 'function') {
          const reduceMotion = typeof window.matchMedia === 'function'
          && window.matchMedia('(prefers-reduced-motion: reduce)').matches
        element.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center' })
        }
        try {
          const selectionObject = window.getSelection()
          if (selectionObject) {
            selectionObject.removeAllRanges()
            selectionObject.addRange(range)
          }
        } catch { /* selection unavailable */ }
        setShowNotes(false)
      }

      const notes = review && Array.isArray(review.notes) ? review.notes : []
      const openCount = notes.filter((note) => note.status === 'open').length
      const resolvedCount = notes.length - openCount
      const shown = notes.filter((note) => filter === 'all' || note.status === filter)
        .slice()
        .sort((left, right) => String(right.created_at || '').localeCompare(String(left.created_at || '')))
      const filterCounts = { open: openCount, resolved: resolvedCount, all: notes.length }

      // Paint CSS Custom Highlight ranges for both states. Falls back to the
      // note list when the browser lacks the Highlight API.
      useEffect(() => {
        if (typeof CSS === 'undefined' || !CSS.highlights || typeof Highlight === 'undefined') return
        const container = scopeRef.current
        if (!container) return undefined
        const article = container.querySelector('article.doc')
        if (!article) return undefined
        const map = buildTextMap(article)
        const open = new Highlight()
        const resolved = new Highlight()
        for (const note of notes) {
          const range = rangeForNote(note, map)
          if (!range) continue
          if (note.status === 'resolved') resolved.add(range)
          else open.add(range)
        }
        try {
          CSS.highlights.set('zyr-open', open)
          CSS.highlights.set('zyr-resolved', resolved)
        } catch { return undefined }
        return () => {
          try {
            CSS.highlights.delete('zyr-open')
            CSS.highlights.delete('zyr-resolved')
          } catch { /* ignore */ }
        }
      }, [review, doc])

      // ── render ────────────────────────────────────────────────────────────

      // Paint containment keeps a document's own position:fixed chrome (e.g.
      // an artifact toolbar) inside the reviewed document's box instead of
      // letting it overlay the DSH window. It is appended after the document
      // CSS so it wins the cascade.
      const DOC_ISOLATION_CSS = '\n.zyr-doc-scope{contain:paint;isolation:isolate;position:relative}\n'
      const cssText = PANEL_CSS + '\n' + (doc && doc.css ? doc.css : '') + DOC_ISOLATION_CSS

      const currentRow = docs.find((row) => row.slug === slug) || null
      const docBlock = docError
        ? retryBox(t, t('docFailed', { error: docError }), refreshAll)
        : !doc
          ? h('div', { className: 'zyr-state' }, t('loadingDoc'))
          : h('div', { className: 'zyr-doc-scroll' },
            h('div', {
              className: DOC_SCOPE,
              ref: scopeRef,
              dangerouslySetInnerHTML: { __html: doc.html },
            }),
          )

      const selectionBar = selection && !compose
        ? h('div', { className: 'zyr-selectionbar', role: 'toolbar', 'aria-label': t('ariaNoteActions') },
          h('span', { className: 'zyr-selection-quote', title: selection.quote },
            '“' + shorten(selection.quote, 64) + '”'),
          h('button', { type: 'button', className: 'zyr-btn zyr-btn-primary', onClick: beginCompose }, t('addNote')),
          h('button', {
            type: 'button',
            className: 'zyr-btn',
            'aria-label': t('cancel'),
            onClick: () => { setSelection(null); setShowNotes(false) },
          }, t('cancel')),
        )
        : null

      const composeCard = compose
        ? h('form', { className: 'zyr-compose', onSubmit: saveCompose },
          h('div', { className: 'zyr-compose-label' }, t('composeLabel')),
          h('blockquote', { className: 'zyr-compose-quote' }, '“' + shorten(compose.quote, 500) + '”'),
          h('textarea', {
            className: 'zyr-textarea',
            value: draft,
            rows: 4,
            maxLength: 8000,
            placeholder: t('placeholder'),
            'aria-label': t('composeLabel'),
            disabled: saving,
            autoFocus: true,
            onChange: (event) => setDraft(event.target.value),
          }),
          composeError ? h('div', { className: 'zyr-error' }, composeError) : null,
          h('div', { className: 'zyr-compose-actions' },
            h('button', { type: 'button', className: 'zyr-btn', disabled: saving, onClick: cancelCompose }, t('cancel')),
            h('button', {
              type: 'submit',
              className: 'zyr-btn zyr-btn-primary',
              disabled: saving || !draft.trim(),
            }, saving ? t('saving') : t('save')),
          ),
        )
        : null

      let notesList
      if (!review) {
        notesList = reviewError
          ? h('div', { className: 'zyr-error' }, t('reviewFailed', { error: reviewError }))
          : h('div', { className: 'zyr-empty' }, t('loadingNotes'))
      } else {
        notesList = [
          reviewError
            ? h('div', { key: 'review-error', className: 'zyr-error' }, t('reviewFailed', { error: reviewError }))
            : null,
          shown.length === 0
            ? h('div', { key: 'empty', className: 'zyr-empty' },
              h('div', null, t('noNotes')),
              doc && doc.reviewable ? h('div', { className: 'zyr-hint' }, t('noNotesHint')) : null,
            )
            : shown.map((note) => h(NoteCard, {
              key: note.id,
              note,
              t,
              busy: !!busyNoteIds[note.id],
              onJump: () => jumpTo(note),
              onStatus: (status) => changeStatus(note, status),
              onDelete: () => removeNote(note),
              notify: notifyOutcomes[note.id] || null,
            })),
        ]
      }

      const filterTabs = [
        { id: 'open', label: 'filterOpen' },
        { id: 'resolved', label: 'filterResolved' },
        { id: 'all', label: 'filterAll' },
      ].map((entry) => h('button', {
        key: entry.id,
        type: 'button',
        className: 'zyr-tab',
        'aria-pressed': filter === entry.id ? 'true' : 'false',
        'data-on': filter === entry.id ? 'true' : 'false',
        onClick: () => setFilter(entry.id),
      }, t(entry.label) + ' ' + filterCounts[entry.id]))

      const notesAside = h('aside', {
        className: 'zyr-notes',
        'data-open': showNotes ? 'true' : 'false',
        'aria-label': t('notes'),
      },
        h('div', { className: 'zyr-notes-head' },
          h('div', { className: 'zyr-notes-title' },
            h('strong', null, t('notes')),
            h('span', { className: 'zyr-count' }, String(notes.length)),
          ),
          h('button', {
            type: 'button',
            className: 'zyr-iconbtn zyr-notes-close',
            'aria-label': t('close'),
            onClick: () => setShowNotes(false),
          }, '×'),
        ),
        h('div', { className: 'zyr-tabs', role: 'group', 'aria-label': t('ariaFilter') }, filterTabs),
        composeCard,
        h('div', { className: 'zyr-notes-list' }, notesList),
      )

      const centerView = !showCenter ? null
        : (projectsError && projects.length === 0)
          ? retryBox(t, t('projectsFailed', { error: projectsError }), refreshAll)
          : (projectsLoading && projects.length === 0)
            ? h('div', { className: 'zyr-state' }, t('loading'))
            : projects.length === 0
              ? h('div', { className: 'zyr-state' }, t('noProjects'))
              : h('div', { className: 'zyr-center' },
                h('div', { className: 'zyr-center-inner' },
                  projectsError ? h('div', { className: 'zyr-error' },
                    t('projectsFailed', { error: projectsError })) : null,
                  h('div', { className: 'zyr-center-head' },
                    h('h2', { className: 'zyr-center-title' }, t('projects')),
                    h('span', { className: 'zyr-center-hint' }, t('projectsHint')),
                  ),
                  projects.map((project) => {
                    const list = Array.isArray(project.docs) ? project.docs : []
                    const open = Number.isFinite(project.open)
                      ? project.open
                      : list.reduce((sum, row) => sum + (Number(row.open) || 0), 0)
                    return h('button', {
                      key: project.id,
                      type: 'button',
                      className: 'zyr-project',
                      'data-error': project.error ? 'true' : 'false',
                      onClick: () => chooseProject(project.id),
                    },
                      h('span', { className: 'zyr-project-main' },
                        h('span', { className: 'zyr-project-name' }, project.label || project.id),
                        h('span', { className: 'zyr-project-sub' },
                          project.error
                            ? t('projectError', { error: project.error })
                            : t('projectDocsSummary', { docs: list.length, open })),
                        !project.error && list.length > 0
                          ? h('span', { className: 'zyr-project-docs' },
                            list.slice(0, 4).map((row) => row.title || row.slug).join(' · '))
                          : null,
                      ),
                      h('span', { className: 'zyr-project-arrow', 'aria-hidden': true }, '→'),
                    )
                  }),
                ),
              )

      const docState = centerView || (docsError && docs.length === 0
        ? retryBox(t, t('docsFailed', { error: docsError }), refreshAll)
        : (!slug && docsLoading)
          ? h('div', { className: 'zyr-state' }, t('loading'))
          : (!slug && !docsLoading && docs.length === 0)
            ? h('div', { className: 'zyr-state' }, t('noDocs'))
            : h('div', { className: 'zyr-body' },
              h('section', { className: 'zyr-reader' },
                docsError ? h('div', { className: 'zyr-banner' }, t('docsFailed', { error: docsError })) : null,
                doc && doc.reviewable === false
                  ? h('div', { className: 'zyr-banner' },
                    t('notReviewable'),
                    currentRow && currentRow.standaloneUrl
                      ? h('a', {
                        className: 'zyr-link',
                        href: currentRow.standaloneUrl,
                        target: '_blank',
                        rel: 'noreferrer noopener',
                      }, t('openStandalone'))
                      : null)
                  : null,
                docBlock,
                selectionBar,
              ),
              notesAside,
              h('button', {
                type: 'button',
                className: 'zyr-btn zyr-btn-primary zyr-notes-toggle',
                onClick: () => setShowNotes(true),
              }, t('notesToggle', { count: notes.length })),
            ))

      const notifyButtonLabel = notifyTarget === NOTIFY_NONE
        ? t('notifyNone')
        : notifyTarget
          ? (selectedNotifyRow ? selectedNotifyRow.title : notifyTarget)
          : currentSessionId
            ? t('notifyAuto', { title: currentSessionTitle || currentSessionId })
            : t('notifyAutoNone')

      return h('div', {
        className: 'zyr-root',
        onMouseUp: scheduleCapture,
        onKeyUp: scheduleCapture,
      },
        h('style', null, cssText),
        h('header', { className: 'zyr-header' },
          h('div', { className: 'zyr-headline' },
            h('div', { className: 'zyr-heading' },
              h('div', { className: 'zyr-kicker' },
                activeProject ? (activeProject.label || activeProject.id) + ' · doc review' : 'doc review · all projects'),
              h('h1', { className: 'zyr-title' }, t('title')),
              h('p', { className: 'zyr-subtitle' }, t('subtitle')),
            ),
            h('div', { className: 'zyr-controls' },
              h('button', {
                type: 'button',
                className: 'zyr-btn zyr-btn-sm',
                'aria-pressed': showCenter ? 'true' : 'false',
                onClick: openCenter,
              }, t('allProjects')),
              h('label', { className: 'zyr-field' },
                h('span', { className: 'zyr-field-label' }, t('projectSelect')),
                h('select', {
                  className: 'zyr-select',
                  value: projectId,
                  disabled: projectsLoading && projects.length === 0,
                  'aria-label': t('projectSelect'),
                  onChange: (event) => chooseProject(event.target.value),
                }, projects.length === 0
                  ? h('option', { value: '' }, t('loading'))
                  : projects.map((project) => h('option', { key: project.id, value: project.id },
                    (project.label || project.id) + ' · ' + (project.docs || []).length + ' docs'))),
              ),
              h('label', { className: 'zyr-field' },
                h('span', { className: 'zyr-field-label' }, t('docSelect')),
                h('select', {
                  className: 'zyr-select',
                  value: slug,
                  disabled: docsLoading && docs.length === 0,
                  'aria-label': t('docSelect'),
                  onChange: (event) => chooseSlug(event.target.value),
                }, docs.length === 0
                  ? h('option', { value: '' }, t('loading'))
                  : docs.map((row) => h('option', { key: row.slug, value: row.slug },
                    (row.title || row.slug) + ' · ' + row.slug))),
              ),
              h('div', { className: 'zyr-field zyr-notify-field', ref: notifyRef },
                h('span', { className: 'zyr-field-label' }, t('notifyLabel')),
                h('button', {
                  type: 'button',
                  className: 'zyr-notify-button',
                  'aria-haspopup': 'dialog',
                  'aria-expanded': notifyOpen ? 'true' : 'false',
                  'aria-label': t('notifyLabel'),
                  title: t('notifyHint'),
                  onClick: toggleNotifyMenu,
                },
                  h('span', { className: 'zyr-notify-button-label' }, notifyButtonLabel),
                  h('span', { className: 'zyr-notify-chevron', 'aria-hidden': true }, notifyOpen ? '▴' : '▾'),
                ),
                notifyOpen ? h('div', {
                  className: 'zyr-notify-popover',
                  role: 'dialog',
                  'aria-label': t('notifyLabel'),
                },
                  h('button', {
                    type: 'button',
                    className: 'zyr-notify-option',
                    'data-on': notifyTarget === '' ? 'true' : 'false',
                    'aria-pressed': notifyTarget === '' ? 'true' : 'false',
                    onClick: () => chooseNotifyTarget(''),
                  }, currentSessionId
                    ? t('notifyAuto', { title: currentSessionTitle || currentSessionId })
                    : t('notifyAutoNone')),
                  h('button', {
                    type: 'button',
                    className: 'zyr-notify-option',
                    'data-on': notifyTarget === NOTIFY_NONE ? 'true' : 'false',
                    'aria-pressed': notifyTarget === NOTIFY_NONE ? 'true' : 'false',
                    onClick: () => chooseNotifyTarget(NOTIFY_NONE),
                  }, t('notifyNone')),
                  notifyTargetMissing ? h('button', {
                    type: 'button',
                    className: 'zyr-notify-option',
                    'data-on': 'true',
                    'aria-pressed': 'true',
                    onClick: () => chooseNotifyTarget(notifyTarget),
                  }, t('notifyUnavailable') + ' · ' + notifyTarget) : null,
                  h('div', { className: 'zyr-notify-divider' }),
                  notifyGroups.length === 0
                    ? h('div', { className: 'zyr-notify-empty' }, t('notifyNoSessions'))
                    : notifyGroups.map((group) => {
                      const shown = expandedNotifyGroups[group.key] || 0
                      const expanded = shown > 0
                      return h('div', { key: group.key, className: 'zyr-notify-group' },
                        h('button', {
                          type: 'button',
                          className: 'zyr-notify-group-toggle',
                          'aria-expanded': expanded ? 'true' : 'false',
                          onClick: () => toggleNotifyGroup(group.key),
                        },
                          h('span', { className: 'zyr-notify-chevron', 'aria-hidden': true }, expanded ? '▾' : '▸'),
                          h('span', { className: 'zyr-notify-group-name' }, group.label),
                          h('span', { className: 'zyr-notify-group-count' }, String(group.rows.length)),
                        ),
                        expanded ? group.rows.slice(0, shown).map((row) => h('button', {
                          key: row.id,
                          type: 'button',
                          className: 'zyr-notify-session',
                          'data-current': row.current ? 'true' : 'false',
                          onClick: () => chooseNotifyTarget(row.id),
                        }, row.title
                          + (row.running ? ' · ' + t('notifyRunning') : '')
                          + (row.current ? ' · ' + t('notifyCurrent') : ''))) : null,
                        expanded && group.rows.length > shown ? h('button', {
                          type: 'button',
                          className: 'zyr-notify-more',
                          onClick: () => showMoreNotifyGroup(group.key, shown),
                        }, t('notifyShowMore', { count: group.rows.length - shown })) : null,
                      )
                    }),
                ) : null,
              ),
              h('button', {
                type: 'button',
                className: 'zyr-btn zyr-btn-outline',
                disabled: docsLoading,
                onClick: refreshAll,
              }, t('refresh')),
            ),
          ),
        ),
        docState,
        notice
          ? h('div', { className: 'zyr-toast', 'data-kind': notice.kind || 'neutral', role: 'status' }, notice.text)
          : null,
      )
    }

    // ── Client plugin ───────────────────────────────────────────────────────

    function apply(ctx) {
      const slots = ctx.get('slots')
      if (!slots || typeof slots.inject !== 'function') {
        console.warn('[dsh-doc-review] slots unavailable; no review UI')
        return
      }

      const locale = ctx.get('locale') || ctx.locale
      if (locale && typeof locale.register === 'function') {
        try {
          ctx.effect(() => locale.register(NS, { zh, en }), 'dsh-doc-review: locale dictionaries')
        } catch (error) {
          console.warn('[dsh-doc-review] locale registration failed:', String(error))
        }
      }
      if (locale && typeof locale.bind === 'function') {
        try { boundT = locale.bind(NS) } catch { boundT = null }
      }

      try {
        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: 'doc-review',
          locale: NS,
        }, ReviewPage))
      } catch (error) {
        console.warn('[dsh-doc-review] main panel unavailable:', String(error))
      }

      try {
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: 'doc-review',
          order: 2,
          label: () => (boundT ? boundT('nav') : localT('nav')),
          locale: NS,
        }, SidebarIcon))
      } catch (error) {
        console.warn('[dsh-doc-review] sidebar entry unavailable:', String(error))
      }

      console.log('[dsh-doc-review] Client plugin initialized')
    }

    exports.apply = apply
    exports.inject = inject
    exports.name = name
    return module.exports
  },
})
