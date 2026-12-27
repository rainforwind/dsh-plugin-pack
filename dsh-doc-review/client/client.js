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
    const LS_VIEW = 'zyagent.docReview.view'
    const LS_PLAN_KIND_COLORS = 'zyagent.docReview.planKindColors'
    const NOTIFY_NONE = '__none__'
    const NOTIFY_PAGE_SIZE = 6
    const PLAN_KIND_ORDER = ['done', 'active', 'confirmed', 'partial', 'open', 'paused', 'other']
    const PLAN_KIND_KEYS = {
      done: 'planKindDone',
      active: 'planKindActive',
      confirmed: 'planKindConfirmed',
      partial: 'planKindPartial',
      open: 'planKindOpen',
      paused: 'planKindPaused',
      other: 'planKindOther',
    }
    // Default state colors follow plan/README.md: green=done, blue=active,
    // cyan=confirmed, purple=partial, amber=open, gray=paused, orange=other.
    const DEFAULT_PLAN_KIND_COLORS = Object.freeze({
      done: '#22c55e',
      active: '#3b82f6',
      confirmed: '#06b6d4',
      partial: '#a855f7',
      open: '#f59e0b',
      paused: '#9ca3af',
      other: '#f97316',
    })
    const DOC_SCOPE = 'zyr-doc-scope'
    const POLL_MS = 4000

    // ── locale ──────────────────────────────────────────────────────────────

    const en = {
      nav: 'Document review',
      title: 'Review Workbench',
      subtitle: 'Select text to add an anchored note. Saving one wakes the session chosen under Notify.',
      viewSwitch: 'Review view',
      viewDocs: 'Documents',
      viewPlan: 'Task tree',
      planSubtitle: 'Browse plan nodes, search or filter them, and read the node source in place.',
      planLoading: 'Loading task tree…',
      planEmpty: 'No task tree is available for this project (docs/plan-tree/tree.json missing).',
      planFailed: 'Could not load the task tree: {error}',
      planNodeLoading: 'Loading node…',
      planNodeFailed: 'Could not load this node: {error}',
      planMeta: '{nodes} nodes · {logs} log entries',
      planSearch: 'Search id / title / status / summary…',
      planFilter: 'Filter by task kind',
      planFilterAll: 'All',
      planKindDone: 'Done',
      planKindActive: 'Active',
      planKindConfirmed: 'Confirmed',
      planKindPartial: 'Partial',
      planKindOpen: 'Open',
      planKindPaused: 'Paused',
      planKindOther: 'Other',
      planColors: 'Colors',
      planColorsTitle: 'Task tree colors',
      planColorsHint: 'Colors distinguish task states in the left tree. Defaults follow the seven state categories; changes are saved in this browser.',
      planColorsReset: 'Reset defaults',
      planColorAria: '{kind} color',
      planNoMatches: 'No nodes match the current search/filter.',
      planSelectNode: 'Select a node to see its details.',
      planLinks: 'Evidence links',
      planChildren: 'Child nodes',
      planToggleChildren: 'Expand or collapse child nodes',
      planBackToTree: 'Task tree',
      planEdit: 'Edit node',
      planEditTitle: 'Edit task node',
      planEditHint: 'Only state, status, cleanup and reviewed change. The node body, id and parent stay untouched; saving runs gen.py under a lock and rolls back on failure.',
      planEditState: 'State',
      planEditStatus: 'Status summary',
      planEditCleanup: 'Cleanup',
      planEditReviewed: 'Reviewed',
      planCleanupDone: 'done',
      planCleanupPending: 'pending',
      planSave: 'Save and regenerate',
      planSaving: 'Saving and regenerating…',
      planUpdated: 'Node updated and task tree regenerated: {id}',
      planRegenerate: 'Regenerate',
      planRegenerating: 'Regenerating…',
      planRegenerated: 'Task tree regenerated: {files}',
      planRegeneratedNoChange: 'Task tree is already up to date',
      planRegenerateError: 'Could not regenerate the task tree: {error}',
      planFeedback: 'Feedback',
      planFeedbackTitle: 'Node feedback',
      planFeedbackHint: 'Feedback is stored separately and does not change the task node. Saving can notify the current session.',
      planFeedbackPlaceholder: 'Write feedback on this task node…',
      planFeedbackSave: 'Save feedback',
      planFeedbackMute: 'Do not notify — save only',
      planFeedbackNotifyOn: 'Will notify the current session: {title}',
      planFeedbackNotifyOff: 'Saved without notifying a session',
      planFeedbackSavedOnly: 'Feedback saved (not notified)',
      planFeedbackSavedNotified: 'Feedback saved — notified {title}',
      planFeedbackSavedNotLive: 'Feedback saved — that session is not live, so it was not notified',
      planFeedbackSavedNotifyFailed: 'Feedback saved — notification failed: {reason}',
      planFeedbackSaveError: 'Could not save feedback: {error}',
      planFeedbackLoadError: 'Could not load node feedback: {error}',
      planFeedbackStatusChanged: 'Feedback status updated',
      planFeedbackStatusError: 'Could not update feedback: {error}',
      planFeedbackDeleted: 'Feedback deleted',
      planFeedbackDeleteError: 'Could not delete feedback: {error}',
      planFeedbackConfirmDelete: 'Delete this node feedback?',
      planFeedbackEmpty: 'No feedback on this node yet.',
      planFeedbackNoMatch: 'No feedback matches this filter.',
      planFeedbackComposeLabel: 'New feedback',
      planOpenInDocs: 'Open in Document review',
      planSource: 'Source: {path}',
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
      addDocument: 'Add document',
      addDocumentTitle: 'Add review document',
      addDocumentHint: 'Add an HTML review document to this project. It is written to docs/architecture/review/<slug>-review.html.',
      addDocProject: 'Project',
      addDocFile: 'Upload from this phone',
      addDocFileHint: 'Choose an .html file on this phone, or paste HTML below.',
      addDocLoaded: 'Loaded: {name}',
      addDocSlug: 'Slug',
      addDocSlugHint: 'Letters, digits, . _ -; a trailing -review is added to the file name.',
      addDocHtml: 'HTML source',
      addDocHtmlHint: 'Max 2 MiB. DSH strips scripts and inline handlers; keep the reviewable content in article.doc.',
      addDocHtmlPlaceholder: 'Paste the complete review HTML here…',
      addDocCheck: 'Check',
      addDocChecking: 'Checking…',
      addDocSave: 'Add document',
      addDocSaving: 'Adding…',
      addDocPreflightTitle: 'Preflight result',
      addDocReady: 'Ready to add — “{title}”, {chars} characters of article text.',
      addDocFixFirst: 'Fix these before adding:',
      addDocWarnings: 'Warnings',
      addDocCounts: 'Scripts: {scripts} · inline handlers: {handlers}',
      addDocSuccess: 'Document added: {title} ({slug})',
      addDocTooLarge: 'That file is larger than 2 MiB.',
      addDocFileReadFailed: 'Could not read that file: {error}',
      addDocPreflightFailed: 'Could not check the document: {error}',
      addDocFailed: 'Could not add the document: {error}',
      addDocProjectUnavailable: 'Pick a project first.',
      addIssue_html_required: 'Choose an HTML file or paste HTML first.',
      addIssue_html_too_large: 'The HTML is over the 2 MiB limit.',
      addIssue_invalid_slug: 'Slug must start with a letter or digit and use only letters, digits, . _ - (max 101 chars).',
      addIssue_slug_taken: 'A review document with this slug already exists in this project.',
      addIssue_not_reviewable: 'The HTML needs an <article class="doc"> body to be annotatable.',
      addIssue_empty_article_text: 'The article body has no text to anchor notes to.',
      addWarn_scripts_ignored: '{count} script tag(s) will not run in DSH; interactions work only in standalone.',
      addWarn_inline_handlers_ignored: '{count} inline event handler(s) will be stripped.',
      addWarn_title_fallback: 'No <title>; the slug will be used as the title.',
      docPickerTitle: 'Choose document',
      docPickerHint: 'Project: {project}. Pick a review document.',
      docPickerCurrent: 'Current',
      docPickerCounts: 'Open {open} · total {notes}',
      composeNoNotify: 'Do not notify — save only',
      addDocProjectFilesTitle: 'Project documents on this computer',
      addDocProjectFilesHint: 'Pick an .html file from the project docs/ folder on the host.',
      addDocProjectFilesEmpty: 'No .html documents were found under docs/.',
      addDocProjectFilesFailed: 'Could not list project documents: {error}',
      addDocProjectFilesLoading: 'Loading project documents…',
      addDocProjectFileFailed: 'Could not load the project document: {error}',
      addDocProjectLoad: 'Load',
      addDocProjectPathLabel: 'Or enter a project file path',
      manageDocument: 'Manage document',
      manageTitle: 'Manage review document',
      manageHint: 'Rename or delete this document, or replace its HTML. Changes apply to the project review folder and notes JSON.',
      manageRenameTitle: 'Rename',
      manageRenameLabel: 'New slug',
      manageRenameHint: 'Renames the HTML file and migrates its notes JSON to the new slug.',
      manageRenameAction: 'Rename document',
      manageRenaming: 'Renaming…',
      manageReplaceTitle: 'Replace HTML',
      manageReplaceLabel: 'Replacement HTML',
      manageReplaceFile: 'Replacement HTML file',
      manageReplaceHint: 'Replaces the document HTML in place. Existing notes stay; anchors may become stale.',
      manageReplaceCheck: 'Check replacement',
      manageReplaceAction: 'Replace document',
      manageReplacing: 'Replacing…',
      manageDeleteTitle: 'Delete document',
      manageDeleteWarn: 'Deletes the HTML and its notes JSON permanently. This cannot be undone.',
      manageDeleteAction: 'Delete document',
      manageDeleteConfirm: 'Delete “{slug}” and its {notes} note(s) permanently?',
      manageDeleting: 'Deleting…',
      manageRenamed: 'Document renamed: {from} → {to}',
      manageReplaced: 'Document HTML replaced',
      manageDeleted: 'Document deleted: {slug}',
      manageRenameError: 'Could not rename: {error}',
      manageReplaceError: 'Could not replace: {error}',
      manageDeleteError: 'Could not delete: {error}',
      managePreflightReady: 'Ready to replace — “{title}”, {chars} characters of article text.',
      addIssue_doc_not_found: 'This document no longer exists in the project.',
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
      saveShortcutLabel: '⌘/Ctrl + Enter',
      saveShortcutTitle: 'Press Command + Enter to save (Ctrl + Enter on Windows/Linux)',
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
      servers: 'Servers',
      serversCount: 'Servers {up}/{total}',
      serversTitle: 'Review servers',
      serversHint: 'Each project has its own standalone review server process. Check its state here and start or stop it; servers started by the plugin keep running after a DSH restart.',
      serverRunning: 'Running',
      serverStopped: 'Stopped',
      serverError: 'Unavailable',
      serverStart: 'Start',
      serverStop: 'Stop',
      serverStarting: 'Starting…',
      serverStopping: 'Stopping…',
      serverStarted: 'Server started: {project}',
      serverStoppedNotice: 'Server stopped: {project}',
      serverStartFailed: 'Could not start: {error}',
      serverStopFailed: 'Could not stop: {error}',
      serverStatusFailed: 'Could not read server status: {error}',
      serverStartUnavailable: 'Cannot start: the configured review server script is missing or the URL is invalid',
      serverStartBlocked: 'Cannot start while the server is not in a stopped state',
      serverStopUnavailable: 'Cannot stop: the running process could not be identified',
      noServers: 'No review servers are configured.',
    }

    const zh = {
      nav: '文档 Review',
      title: 'Review 工作台',
      subtitle: '在正文中选中文字添加锚定批注；保存批注会唤醒「通知」中选择的会话。',
      viewSwitch: 'Review 视图',
      viewDocs: '文档',
      viewPlan: '任务树',
      planSubtitle: '浏览计划任务节点，支持搜索、按状态筛选、展开树并阅读节点正文。',
      planLoading: '加载任务树…',
      planEmpty: '这个项目还没有任务树（缺少 docs/plan-tree/tree.json）。',
      planFailed: '加载任务树失败：{error}',
      planNodeLoading: '加载节点…',
      planNodeFailed: '加载节点失败：{error}',
      planMeta: '{nodes} 个节点 · 日志 {logs} 条',
      planSearch: '搜索 编号 / 标题 / 状态 / 摘要…',
      planFilter: '按任务状态筛选',
      planFilterAll: '全部',
      planKindDone: '完成',
      planKindActive: '进行中',
      planKindConfirmed: '已确认',
      planKindPartial: '局部',
      planKindOpen: '待验证',
      planKindPaused: '暂缓',
      planKindOther: '其它',
      planColors: '配色',
      planColorsTitle: '任务树配色',
      planColorsHint: '颜色用于在左侧目录区分任务状态。默认按七类状态配色；修改保存在当前浏览器。',
      planColorsReset: '恢复默认',
      planColorAria: '{kind} 颜色',
      planNoMatches: '没有匹配的节点。',
      planSelectNode: '选择一个节点查看详情。',
      planLinks: '证据链接',
      planChildren: '子节点',
      planToggleChildren: '展开或折叠子节点',
      planBackToTree: '任务树',
      planEdit: '编辑节点',
      planEditTitle: '编辑任务节点',
      planEditHint: '只修改 state、status、cleanup、reviewed；节点正文、id、parent 不会变。保存时加锁运行 gen.py 并校验，失败会回滚。',
      planEditState: '状态分类',
      planEditStatus: '状态摘要',
      planEditCleanup: '整理状态',
      planEditReviewed: '复核日期',
      planCleanupDone: '已整理（done）',
      planCleanupPending: '待整理（pending）',
      planSave: '保存并重新生成',
      planSaving: '保存并重新生成中…',
      planUpdated: '节点已更新并重新生成任务树：{id}',
      planRegenerate: '重新生成',
      planRegenerating: '重新生成中…',
      planRegenerated: '任务树已重新生成：{files}',
      planRegeneratedNoChange: '任务树已是最新',
      planRegenerateError: '重新生成失败：{error}',
      planFeedback: '反馈',
      planFeedbackTitle: '节点反馈',
      planFeedbackHint: '反馈保存在独立 notes 中，不修改任务节点；保存后可通知当前会话。',
      planFeedbackPlaceholder: '写下对这个任务节点的反馈…',
      planFeedbackSave: '保存反馈',
      planFeedbackMute: '不通知 — 仅保存',
      planFeedbackNotifyOn: '保存后会通知当前会话：{title}',
      planFeedbackNotifyOff: '仅保存，不通知会话',
      planFeedbackSavedOnly: '反馈已保存（未通知）',
      planFeedbackSavedNotified: '反馈已保存，并已通知：{title}',
      planFeedbackSavedNotLive: '反馈已保存；目标会话不在线，未通知',
      planFeedbackSavedNotifyFailed: '反馈已保存；通知失败：{reason}',
      planFeedbackSaveError: '保存反馈失败：{error}',
      planFeedbackLoadError: '加载节点反馈失败：{error}',
      planFeedbackStatusChanged: '反馈状态已更新',
      planFeedbackStatusError: '更新反馈失败：{error}',
      planFeedbackDeleted: '反馈已删除',
      planFeedbackDeleteError: '删除反馈失败：{error}',
      planFeedbackConfirmDelete: '删除这条节点反馈？',
      planFeedbackEmpty: '这个节点还没有反馈。',
      planFeedbackNoMatch: '当前筛选下没有反馈。',
      planFeedbackComposeLabel: '新反馈',
      planOpenInDocs: '在文档 Review 打开',
      planSource: '源文件：{path}',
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
      addDocument: '添加文档',
      addDocumentTitle: '添加 review 文档',
      addDocumentHint: '向本项目添加一篇 HTML review 文档，保存到 docs/architecture/review/<slug>-review.html。',
      addDocProject: '项目',
      addDocFile: '从手机上传',
      addDocFileHint: '从手机选一个 .html 文件，或在下面粘贴 HTML。',
      addDocLoaded: '已载入：{name}',
      addDocSlug: 'Slug',
      addDocSlugHint: '字母、数字、. _ -；文件名会自动加 -review 后缀。',
      addDocHtml: 'HTML 源码',
      addDocHtmlHint: '最大 2 MiB。DSH 会剥离脚本和内联事件；可批注内容请放在 article.doc 内。',
      addDocHtmlPlaceholder: '在这里粘贴完整的 review HTML…',
      addDocCheck: '检查',
      addDocChecking: '检查中…',
      addDocSave: '添加文档',
      addDocSaving: '添加中…',
      addDocPreflightTitle: '预检结果',
      addDocReady: '可以添加 — “{title}”，正文 {chars} 字。',
      addDocFixFirst: '先修正这些问题：',
      addDocWarnings: '提示',
      addDocCounts: '脚本：{scripts} · 内联事件：{handlers}',
      addDocSuccess: '已添加文档：{title}（{slug}）',
      addDocTooLarge: '文件超过 2 MiB。',
      addDocFileReadFailed: '读取文件失败：{error}',
      addDocPreflightFailed: '检查文档失败：{error}',
      addDocFailed: '添加文档失败：{error}',
      addDocProjectUnavailable: '请先选择项目。',
      addIssue_html_required: '请选择 HTML 文件或粘贴 HTML。',
      addIssue_html_too_large: 'HTML 超过 2 MiB。',
      addIssue_invalid_slug: 'Slug 需以字母或数字开头，只含字母、数字、. _ -，最多 101 字符。',
      addIssue_slug_taken: '这个项目里已有同名 slug 的 review 文档。',
      addIssue_not_reviewable: 'HTML 需要包含 <article class="doc"> 正文才可批注。',
      addIssue_empty_article_text: 'article 正文没有可锚定的文字。',
      addWarn_scripts_ignored: '{count} 个脚本不会在 DSH 运行；交互只在 standalone 生效。',
      addWarn_inline_handlers_ignored: '{count} 个内联事件会被剥离。',
      addWarn_title_fallback: '没有 <title>，将用 slug 作为标题。',
      docPickerTitle: '选择文档',
      docPickerHint: '项目：{project}。选择要 review 的文档。',
      docPickerCurrent: '当前',
      docPickerCounts: '未解决 {open} · 共 {notes} 条',
      composeNoNotify: '不通知 — 仅保存',
      addDocProjectFilesTitle: '项目文档（电脑上）',
      addDocProjectFilesHint: '从电脑上这个项目的 docs/ 目录选择 .html 文件。',
      addDocProjectFilesEmpty: 'docs/ 下没有找到 .html 文档。',
      addDocProjectFilesFailed: '列出项目文档失败：{error}',
      addDocProjectFilesLoading: '加载项目文档…',
      addDocProjectFileFailed: '载入项目文档失败：{error}',
      addDocProjectLoad: '载入',
      addDocProjectPathLabel: '或填写项目内文件路径',
      manageDocument: '管理文档',
      manageTitle: '管理 review 文档',
      manageHint: '重命名或删除当前文档，或替换它的 HTML。改动作用于项目 review 目录和 notes JSON。',
      manageRenameTitle: '重命名',
      manageRenameLabel: '新的 slug',
      manageRenameHint: '重命名 HTML 文件，并把 notes JSON 一起迁移到新 slug。',
      manageRenameAction: '重命名文档',
      manageRenaming: '重命名中…',
      manageReplaceTitle: '替换 HTML',
      manageReplaceLabel: '新的 HTML',
      manageReplaceFile: '替换用 HTML 文件',
      manageReplaceHint: '原地替换文档 HTML；已有 notes 保留，但锚点可能变旧。',
      manageReplaceCheck: '检查替换内容',
      manageReplaceAction: '替换文档',
      manageReplacing: '替换中…',
      manageDeleteTitle: '删除文档',
      manageDeleteWarn: '永久删除 HTML 和它的 notes JSON，无法撤销。',
      manageDeleteAction: '删除文档',
      manageDeleteConfirm: '永久删除 “{slug}” 及 {notes} 条批注？',
      manageDeleting: '删除中…',
      manageRenamed: '已重命名文档：{from} → {to}',
      manageReplaced: '已替换文档 HTML',
      manageDeleted: '已删除文档：{slug}',
      manageRenameError: '重命名失败：{error}',
      manageReplaceError: '替换失败：{error}',
      manageDeleteError: '删除失败：{error}',
      managePreflightReady: '可以替换 — “{title}”，正文 {chars} 字。',
      addIssue_doc_not_found: '项目里已经没有这个文档。',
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
      saveShortcutLabel: '⌘/Ctrl + Enter',
      saveShortcutTitle: '按 Command + Enter 保存（Windows/Linux 为 Ctrl + Enter）',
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
      servers: '服务',
      serversCount: '服务 {up}/{total}',
      serversTitle: 'Review 服务器',
      serversHint: '每个项目对应一个独立的 review server 进程。可在此查看状态并启动或停止；由插件启动的服务器在 DSH 重启后会继续运行。',
      serverRunning: '在线',
      serverStopped: '已停止',
      serverError: '不可用',
      serverStart: '启动',
      serverStop: '停止',
      serverStarting: '启动中…',
      serverStopping: '停止中…',
      serverStarted: '服务器已启动：{project}',
      serverStoppedNotice: '服务器已停止：{project}',
      serverStartFailed: '启动失败：{error}',
      serverStopFailed: '停止失败：{error}',
      serverStatusFailed: '无法获取服务器状态：{error}',
      serverStartUnavailable: '无法启动：找不到 review server 脚本或配置无效',
      serverStartBlocked: '服务器当前不是已停止状态，不能启动',
      serverStopUnavailable: '无法停止：没有识别到运行中的 review server 进程',
      noServers: '还没有配置 review 服务器。',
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

    function planKindOf(value) {
      return Object.prototype.hasOwnProperty.call(DEFAULT_PLAN_KIND_COLORS, value) ? value : 'other'
    }

    function normalizePlanKindColor(value) {
      const raw = String(value == null ? '' : value).trim().toLowerCase()
      return /^#[0-9a-f]{6}$/.test(raw) ? raw : ''
    }

    // WCAG relative luminance; choose whichever of black/white has the higher
    // contrast ratio against the fill so custom palette colors stay readable.
    function planKindInk(color) {
      const hex = normalizePlanKindColor(color)
      if (!hex) return '#ffffff'
      const channels = [0, 2, 4].map((offset) => {
        const value = parseInt(hex.slice(1 + offset, 3 + offset), 16) / 255
        return value <= 0.04045 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4)
      })
      const luminance = 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2]
      const contrastWithBlack = (luminance + 0.05) / 0.05
      const contrastWithWhite = 1.05 / (luminance + 0.05)
      return contrastWithBlack >= contrastWithWhite ? '#000000' : '#ffffff'
    }

    function loadPlanKindColors() {
      const colors = { ...DEFAULT_PLAN_KIND_COLORS }
      try {
        if (typeof localStorage === 'undefined') return colors
        const stored = JSON.parse(localStorage.getItem(LS_PLAN_KIND_COLORS) || '{}')
        for (const kind of Object.keys(DEFAULT_PLAN_KIND_COLORS)) {
          const color = normalizePlanKindColor(stored && stored[kind])
          if (color) colors[kind] = color
        }
      } catch { /* private mode or malformed value: use defaults */ }
      return colors
    }

    function savePlanKindColors(colors) {
      try {
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem(LS_PLAN_KIND_COLORS, JSON.stringify(colors))
        }
      } catch { /* private mode: keep the in-memory choice */ }
    }

    function suggestedReviewSlug(fileName) {
      const stem = String(fileName || '').replace(/\.html?$/i, '')
      const slug = stem.endsWith('-review') ? stem.slice(0, -7) : stem
      return slug
        .replace(/\s+/g, '-')
        .replace(/[^A-Za-z0-9._-]/g, '-')
        .replace(/^[^A-Za-z0-9]+/, '')
        .replace(/[^A-Za-z0-9]+$/, '')
        .slice(0, 101)
    }

    function escapePlanHtml(value) {
      return String(value == null ? '' : value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
    }

    function planInlineHtml(text) {
      const raw = String(text == null ? '' : text)
      const re = /\[([^\]]+)\]\(<([^>]+)>?\)|\[([^\]]+)\]\(([^)\s]+)\)|`([^`]+)`|\*\*([^*]+)\*\*/g
      let out = ''
      let last = 0
      let match
      while ((match = re.exec(raw)) !== null) {
        out += escapePlanHtml(raw.slice(last, match.index))
        if (match[1] !== undefined) {
          out += '<a href="' + escapePlanHtml(match[2]) + '" target="_blank" rel="noreferrer noopener">'
            + escapePlanHtml(match[1]) + '</a>'
        } else if (match[3] !== undefined) {
          out += '<a href="' + escapePlanHtml(match[4]) + '" target="_blank" rel="noreferrer noopener">'
            + escapePlanHtml(match[3]) + '</a>'
        } else if (match[5] !== undefined) {
          out += '<code>' + escapePlanHtml(match[5]) + '</code>'
        } else {
          out += '<strong>' + escapePlanHtml(match[6]) + '</strong>'
        }
        last = re.lastIndex
      }
      return out + escapePlanHtml(raw.slice(last))
    }

    function planMarkdownHtml(markdown) {
      const source = String(markdown == null ? '' : markdown)
        .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '')
        .replace(/^\s*# .*?\r?\n/, '')
      const lines = source.split(/\r?\n/)
      const out = []
      const startsBlock = (line) => /^\s*(#{1,4}\s|[-*]\s+|\d+\.\s+|```|\|)/.test(line)
      let i = 0
      while (i < lines.length) {
        const line = lines[i]
        if (/^\s*```/.test(line)) {
          const buf = []
          i += 1
          while (i < lines.length && !/^\s*```/.test(lines[i])) buf.push(lines[i++])
          i += 1
          out.push('<pre class="zyr-plan-code"><code>' + escapePlanHtml(buf.join('\n')) + '</code></pre>')
          continue
        }
        const heading = /^(#{1,4})\s+(.*)$/.exec(line)
        if (heading) {
          const level = Math.min(4, heading[1].length)
          out.push('<h' + level + '>' + planInlineHtml(heading[2]) + '</h' + level + '>')
          i += 1
          continue
        }
        if (/^\s*[-*]\s+/.test(line)) {
          const items = []
          while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
            items.push('<li>' + planInlineHtml(lines[i].replace(/^\s*[-*]\s+/, '')) + '</li>')
            i += 1
          }
          out.push('<ul>' + items.join('') + '</ul>')
          continue
        }
        if (/^\s*\d+\.\s+/.test(line)) {
          const items = []
          while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
            items.push('<li>' + planInlineHtml(lines[i].replace(/^\s*\d+\.\s+/, '')) + '</li>')
            i += 1
          }
          out.push('<ol>' + items.join('') + '</ol>')
          continue
        }
        if (line.trim().startsWith('|') && i + 1 < lines.length
          && /^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(lines[i + 1])) {
          const cells = (row) => row.trim().replace(/^\|/, '').replace(/\|$/, '').split('|')
          const header = cells(line)
          i += 2
          const rows = []
          while (i < lines.length && lines[i].trim().startsWith('|')) {
            rows.push(cells(lines[i]))
            i += 1
          }
          out.push('<div class="zyr-plan-tablewrap"><table><thead><tr>'
            + header.map((cell) => '<th>' + planInlineHtml(cell.trim()) + '</th>').join('')
            + '</tr></thead><tbody>'
            + rows.map((row) => '<tr>' + row.map((cell) => '<td>' + planInlineHtml(cell.trim()) + '</td>').join('') + '</tr>').join('')
            + '</tbody></table></div>')
          continue
        }
        if (line.trim() === '') { i += 1; continue }
        const buf = [line.trim()]
        i += 1
        while (i < lines.length && lines[i].trim() !== '' && !startsBlock(lines[i])) {
          buf.push(lines[i].trim())
          i += 1
        }
        out.push('<p>' + planInlineHtml(buf.join(' ')) + '</p>')
      }
      return out.join('\n')
    }

    function reviewSlugFromPlanHref(href) {
      const clean = String(href || '').split('#')[0].split('?')[0].replace(/^\.?\//, '')
      const match = /(?:^|\/)docs\/architecture\/review\/(.+)\.html$/i.exec(clean)
      if (!match) return ''
      return match[1].endsWith('-review') ? match[1].slice(0, -7) : match[1]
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
.zyr-serverbtn{gap:5px;padding:0 8px;margin-left:6px;vertical-align:middle}
.zyr-serverdot{display:inline-block;flex:none;width:8px;height:8px;border-radius:50%;background:var(--dsw-alias-label-secondary)}
.zyr-serverdot[data-state="running"]{background:var(--dsw-alias-state-success-primary)}
.zyr-serverdot[data-state="stopped"],.zyr-serverdot[data-state="error"]{background:var(--dsw-alias-state-error-primary)}
.zyr-serverdot[data-state="partial"]{background:var(--dsw-alias-brand-primary)}
.zyr-servers-list{display:flex;flex-direction:column;gap:10px}
.zyr-server-card{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 12px;padding:10px 12px;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-1)}
.zyr-server-info{flex:1 1 220px;min-width:0}
.zyr-server-name{font-size:13px;font-weight:600;overflow-wrap:anywhere}
.zyr-server-meta{margin-top:2px;font-size:11px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.zyr-server-detail{margin-top:3px;font-size:11px;line-height:1.45;color:var(--dsw-alias-state-error-primary);overflow-wrap:anywhere;white-space:pre-wrap}
.zyr-server-actions{display:flex;flex:none;align-items:center;gap:8px}
.zyr-serverstate{display:inline-flex;align-items:center;gap:5px;font-size:11px;font-weight:600;color:var(--dsw-alias-label-secondary);white-space:nowrap}
.zyr-notify-badge{font-size:10px;line-height:1.4;color:var(--dsw-alias-label-secondary)}
.zyr-notify-badge[data-ok="false"]{color:var(--dsw-alias-state-warn-primary)}
.zyr-note-actions{display:flex;flex-wrap:wrap;gap:2px;margin:8px 0 0}
.zyr-compose{display:flex;flex-direction:column;gap:8px;flex:none;margin:0 14px 10px;padding:10px 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-base)}
.zyr-compose-label{font-size:11px;color:var(--dsw-alias-label-secondary)}
.zyr-compose-quote{margin:0;padding-left:8px;border-left:2px solid var(--dsw-alias-brand-primary);color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.5;white-space:pre-wrap;overflow-wrap:anywhere;max-height:120px;overflow:auto}
.zyr-textarea{width:100%;min-height:84px;resize:vertical;padding:8px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:1.5}
.zyr-compose-actions{display:flex;justify-content:flex-end;gap:6px}
.zyr-shortcut-hint{margin-right:auto;color:var(--dsw-alias-label-secondary);font-size:11px;white-space:nowrap}
.zyr-selectionbar{position:absolute;left:50%;bottom:16px;z-index:15;transform:translateX(-50%);display:flex;align-items:center;gap:6px;max-width:calc(100% - 32px);padding:6px 8px 6px 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:999px;background:var(--dsw-alias-bg-overlay);box-shadow:var(--dsw-shadow-lv2,0 6px 24px rgba(0,0,0,.18))}
.zyr-selection-quote{max-width:min(46vw,420px);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary);font-size:12px}
.zyr-toast{position:absolute;left:50%;bottom:70px;z-index:30;transform:translateX(-50%);max-width:min(90%,560px);padding:8px 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-overlay);box-shadow:var(--dsw-shadow-lv2,0 6px 24px rgba(0,0,0,.18));color:var(--dsw-alias-label-primary);font-size:12px;line-height:1.45;overflow-wrap:anywhere}
.zyr-toast[data-kind="error"]{border-color:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-state-error-primary)}
.zyr-notes-toggle{display:none;position:absolute;right:16px;bottom:16px;z-index:19;box-shadow:var(--dsw-shadow-lv2,0 4px 18px rgba(0,0,0,.2))}
.zyr-footer-note{flex:none;padding:0 24px 12px;color:var(--dsw-alias-label-secondary);font-size:11px}
.zyr-viewtabs{display:inline-flex;gap:4px;margin-top:10px;vertical-align:middle}
.zyr-viewtab{height:28px;padding:0 10px;border:1px solid transparent;border-radius:7px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;cursor:pointer}
@media (hover:hover){.zyr-viewtab:hover{background:var(--dsw-alias-interactive-bg-hover)}}
.zyr-viewtab[data-on="true"]{border-color:var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-weight:600}
.zyr-viewtab:focus-visible,.zyr-plan-filter:focus-visible,.zyr-plan-search:focus-visible,.zyr-plan-caret:focus-visible,.zyr-plan-tree-item:focus-visible,.zyr-linkbtn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.zyr-plan{display:flex;flex:1 1 auto;flex-direction:column;min-width:0;min-height:0}
.zyr-plan-toolbar{display:flex;flex:0 0 auto;flex-wrap:wrap;align-items:center;gap:8px 10px;padding:10px 24px;border-bottom:1px solid var(--dsw-alias-border-l1)}
.zyr-plan-search{height:32px;flex:1 1 220px;min-width:140px;max-width:380px;padding:0 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px}
.zyr-plan-search::placeholder{color:var(--dsw-alias-label-secondary)}
.zyr-plan-filters{display:flex;flex-wrap:wrap;gap:4px}
.zyr-plan-filter{height:26px;padding:0 8px;border:1px solid transparent;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;cursor:pointer}
@media (hover:hover){.zyr-plan-filter:hover{background:var(--dsw-alias-interactive-bg-hover)}}
.zyr-plan-filter[data-on="true"]{border-color:var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-weight:600}
.zyr-plan-filter[data-kind]{border-color:transparent;background:var(--zyr-kind-color);color:var(--zyr-kind-ink);font-weight:500}
@media (hover:hover){.zyr-plan-filter[data-kind]:hover{background:var(--zyr-kind-color);filter:brightness(1.06)}}
.zyr-plan-filter[data-kind][data-on="true"]{border-color:transparent;background:var(--zyr-kind-color);color:var(--zyr-kind-ink);font-weight:700;box-shadow:inset 0 0 0 2px var(--zyr-kind-ink)}
.zyr-plan-meta{margin-left:auto;color:var(--dsw-alias-label-secondary);font-size:11px;white-space:nowrap}
.zyr-plan-body{display:flex;flex:1 1 auto;min-width:0;min-height:0}
.zyr-plan-tree{flex:0 0 330px;width:330px;min-width:0;overflow:auto;padding:8px 6px 24px;border-right:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1)}
.zyr-plan-tree-row{display:flex;align-items:flex-start;gap:2px;min-width:0}
.zyr-plan-caret{display:inline-flex;flex:none;width:18px;height:26px;align-items:center;justify-content:center;padding:0;border:0;border-radius:5px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;cursor:pointer}
.zyr-plan-tree-item{display:flex;flex:1 1 auto;align-items:baseline;gap:6px;min-width:0;padding:4px 6px;border:0;border-radius:6px;background:transparent;box-shadow:inset 3px 0 0 var(--zyr-kind-color,var(--dsw-alias-border-l2));color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:1.45;text-align:left;cursor:pointer}
@media (hover:hover){.zyr-plan-tree-item:hover{background:var(--dsw-alias-interactive-bg-hover)}}
.zyr-plan-tree-item[data-active="true"]{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-brand-primary);font-weight:600}
.zyr-plan-tree-id{flex:none;color:var(--dsw-alias-brand-primary);font:11px ui-monospace,SFMono-Regular,Menlo,monospace}
.zyr-plan-tree-title{min-width:0;overflow-wrap:anywhere}
.zyr-plan-tree-dot{flex:none;align-self:flex-start;width:8px;height:8px;margin-top:4px;border-radius:50%;background:var(--zyr-kind-color,var(--dsw-alias-label-secondary))}
.zyr-plan-back{display:none}
.zyr-plan-detail{flex:1 1 auto;min-width:0;min-height:0;overflow:auto;padding:18px 24px 60px}
.zyr-plan-detail-head{min-width:0}
.zyr-plan-node-id{color:var(--dsw-alias-brand-primary);font:12px ui-monospace,SFMono-Regular,Menlo,monospace}
.zyr-plan-node-title{margin:4px 0 8px;font-size:22px;line-height:1.3;font-weight:500;overflow-wrap:anywhere}
.zyr-plan-chips{display:flex;flex-wrap:wrap;gap:6px}
.zyr-plan-chip{padding:2px 8px;border:1px solid var(--dsw-alias-border-l1);border-radius:999px;color:var(--dsw-alias-label-secondary);font-size:11px;line-height:1.5}
.zyr-plan-source{margin-top:6px;color:var(--dsw-alias-label-secondary);font-size:11px;overflow-wrap:anywhere}
.zyr-plan-actions{display:flex;flex-wrap:wrap;gap:6px;margin-top:10px}
.zyr-plan-feedback{display:flex;flex-direction:column;gap:8px;margin-top:12px;padding:10px 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-1)}
.zyr-plan-feedback-head{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:6px 10px}
.zyr-plan-feedback-title{margin:0;font-size:12px;font-weight:600;color:var(--dsw-alias-label-secondary)}
.zyr-plan-feedback-filters{display:flex;flex-wrap:wrap;gap:4px}
.zyr-plan-feedback-list{display:flex;flex-direction:column;gap:8px}
.zyr-plan-feedback .zyr-compose{margin:0;background:var(--dsw-alias-bg-base)}
.zyr-plan-edit-field{display:flex;flex-direction:column;gap:5px;min-width:0}
.zyr-plan-edit-label{font-size:12px;color:var(--dsw-alias-label-secondary)}
.zyr-plan-edit .zyr-select,.zyr-plan-edit-input{width:100%;min-width:0}
.zyr-plan-edit-input{height:32px;padding:0 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px}
.zyr-plan-colorsbtn{flex:none}
.zyr-plan-color-list{display:flex;flex-direction:column;gap:6px}
.zyr-plan-color-row{display:flex;align-items:center;gap:10px;min-height:38px}
.zyr-plan-color-name{display:inline-flex;align-items:center;gap:8px;flex:1 1 auto;min-width:0;font-size:13px}
.zyr-plan-color-name .zyr-plan-tree-dot{margin-top:0}
.zyr-plan-color-code{flex:none;color:var(--dsw-alias-label-secondary);font:11px ui-monospace,SFMono-Regular,Menlo,monospace}
.zyr-plan-color-input{flex:none;width:42px;height:30px;padding:0;border:1px solid var(--dsw-alias-border-l2);border-radius:6px;background:transparent;cursor:pointer}
.zyr-plan-md{margin-top:14px;color:var(--dsw-alias-label-primary);font-size:13px;line-height:1.65;overflow-wrap:anywhere}
.zyr-plan-md h1{font-size:22px;line-height:1.3;margin:18px 0 8px}
.zyr-plan-md h2{font-size:18px;line-height:1.35;margin:22px 0 8px}
.zyr-plan-md h3{font-size:15px;margin:18px 0 6px}
.zyr-plan-md h4{font-size:13px;margin:14px 0 6px}
.zyr-plan-md p{margin:8px 0}
.zyr-plan-md ul,.zyr-plan-md ol{margin:6px 0;padding-left:1.4em}
.zyr-plan-md li{margin:3px 0}
.zyr-plan-md a{color:var(--dsw-alias-brand-primary);text-decoration:underline}
.zyr-plan-md code{padding:1px 5px;border-radius:5px;background:var(--dsw-alias-bg-layer-2);font:0.9em ui-monospace,SFMono-Regular,Menlo,monospace;overflow-wrap:anywhere}
.zyr-plan-code{margin:10px 0;padding:10px 12px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-1);overflow:auto}
.zyr-plan-code code{padding:0;background:none;white-space:pre}
.zyr-plan-tablewrap{overflow:auto;margin:10px 0;border:1px solid var(--dsw-alias-border-l1);border-radius:8px}
.zyr-plan-md table{border-collapse:collapse;width:100%;font-size:12px}
.zyr-plan-md th,.zyr-plan-md td{padding:6px 8px;border-top:1px solid var(--dsw-alias-border-l1);text-align:left;vertical-align:top}
.zyr-plan-md th:first-child,.zyr-plan-md td:first-child{border-left:0}
.zyr-plan-md thead th{border-top:0;background:var(--dsw-alias-bg-layer-1);font-weight:600}
.zyr-plan-section{margin-top:18px}
.zyr-plan-section h3{margin:0 0 6px;color:var(--dsw-alias-label-secondary);font-size:12px;font-weight:600}
.zyr-plan-links,.zyr-plan-childlist{display:flex;flex-direction:column;align-items:flex-start;gap:5px;margin:0;padding:0;list-style:none}
.zyr-linkbtn{display:inline;padding:0;border:0;border-radius:4px;background:transparent;color:var(--dsw-alias-brand-primary);font:inherit;font-size:12px;text-align:left;text-decoration:underline;cursor:pointer;overflow-wrap:anywhere}
@media (hover:hover){.zyr-linkbtn:hover{text-decoration-thickness:2px}}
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
  .zyr-plan-toolbar{padding:10px 16px}
  .zyr-plan-meta{margin-left:0}
  .zyr-plan-body{flex-direction:column}
  .zyr-plan-tree{flex:none;width:auto;max-height:38vh;border-right:0;border-bottom:1px solid var(--dsw-alias-border-l1)}
  .zyr-plan-detail{padding:16px 16px 48px}
  .zyr-footer-note{padding-left:16px;padding-right:16px}
}
@media (pointer:coarse){
  .zyr-select,.zyr-textarea,.zyr-plan-edit-input{font-size:16px}
  .zyr-btn-sm{height:32px;padding:0 10px}
  .zyr-tab{height:32px}
  .zyr-iconbtn{width:36px;height:36px}
  .zyr-shortcut-hint{display:none}
}
@media (prefers-reduced-motion:reduce){
  .zyr-notes{transition:none}
}
.zyr-modal-backdrop{position:fixed;inset:0;z-index:80;display:flex;align-items:center;justify-content:center;padding:16px;background:rgba(0,0,0,.45)}
.zyr-modal{display:flex;flex-direction:column;width:min(640px,100%);max-height:min(92vh,860px);max-height:min(92dvh,860px);overflow:hidden;border:1px solid var(--dsw-alias-border-l2);border-radius:14px;background:var(--dsw-alias-bg-overlay);color:var(--dsw-alias-label-primary);box-shadow:var(--dsw-shadow-lv3,0 18px 60px rgba(0,0,0,.3))}
.zyr-modal-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex:none;padding:14px 16px 12px;border-bottom:1px solid var(--dsw-alias-border-l1)}
.zyr-modal-title{margin:0;font-size:16px;line-height:1.4;font-weight:600}
.zyr-modal-body{display:flex;flex:1 1 auto;flex-direction:column;gap:11px;min-height:0;overflow:auto;overscroll-behavior:contain;padding:14px 16px}
.zyr-modal-foot{display:flex;flex:0 0 auto;flex-wrap:wrap;justify-content:flex-end;gap:8px;padding:12px 16px;border-top:1px solid var(--dsw-alias-border-l1)}
.zyr-adddoc-hint{margin:3px 0 0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.5}
.zyr-adddoc-field{display:flex;flex-direction:column;gap:5px;min-width:0}
.zyr-adddoc-label{font-size:12px;font-weight:600;color:var(--dsw-alias-label-primary)}
.zyr-adddoc-input,.zyr-adddoc-select{width:100%;height:36px;max-width:none;padding:0 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px}
.zyr-adddoc-file{width:100%;max-width:100%;min-width:0;font:inherit;font-size:12px;color:var(--dsw-alias-label-secondary)}
.zyr-adddoc-file::file-selector-button{height:32px;margin-right:10px;padding:0 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;cursor:pointer}
.zyr-adddoc-html{min-height:150px;max-height:30dvh;resize:vertical;font:12px ui-monospace,SFMono-Regular,Menlo,monospace}
.zyr-adddoc-small{margin:0;color:var(--dsw-alias-label-secondary);font-size:11px;line-height:1.45;overflow-wrap:anywhere}
.zyr-adddoc-preflight{display:flex;flex-direction:column;gap:6px;padding:10px 12px;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-1);font-size:12px;line-height:1.5}
.zyr-adddoc-preflight[data-valid="false"]{border-color:var(--dsw-alias-state-error-primary)}
.zyr-adddoc-ok{color:var(--dsw-alias-state-success-primary)}
.zyr-adddoc-list{margin:0;padding-left:1.25em}
.zyr-adddoc-list li{overflow-wrap:anywhere}
.zyr-adddoc-input:focus-visible,.zyr-adddoc-file:focus-visible,.zyr-adddoc-html:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.zyr-manage-section{display:flex;flex-direction:column;gap:8px;padding-top:14px;border-top:1px solid var(--dsw-alias-border-l1)}
.zyr-manage-section:first-of-type{padding-top:0;border-top:0}
.zyr-manage-title{margin:0;font-size:13px;line-height:1.4;font-weight:600}
.zyr-manage-actions{display:flex;flex-wrap:wrap;gap:8px}
.zyr-manage-armed{white-space:normal;height:auto;min-height:32px;padding:6px 12px;text-align:left;line-height:1.45}
.zyr-docbutton{display:inline-flex;align-items:center;justify-content:space-between;gap:8px;height:32px;max-width:min(360px,70vw);min-width:0;padding:0 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md,8px);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;cursor:pointer}
@media (hover:hover){.zyr-docbutton:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}}
.zyr-docbutton:disabled{opacity:.4;cursor:not-allowed}
.zyr-docbutton-label{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.zyr-docbutton:focus-visible,.zyr-docpicker-item:focus-visible,.zyr-adddoc-fileitem:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.zyr-docpicker{width:min(560px,100%)}
.zyr-docpicker-body{padding-top:8px}
.zyr-docpicker-list{display:flex;flex-direction:column;gap:6px}
.zyr-docpicker-item{display:flex;align-items:center;justify-content:space-between;gap:10px;width:100%;min-width:0;padding:10px 12px;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;text-align:left;cursor:pointer}
@media (hover:hover){.zyr-docpicker-item:hover{background:var(--dsw-alias-interactive-bg-hover)}}
.zyr-docpicker-item[data-on="true"]{border-color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-interactive-bg-hover)}
.zyr-docpicker-main{display:flex;flex-direction:column;gap:3px;min-width:0}
.zyr-docpicker-title{font-size:13px;font-weight:600;line-height:1.45;overflow-wrap:anywhere}
.zyr-docpicker-meta{font-size:11px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.zyr-docpicker-current{flex:none;color:var(--dsw-alias-brand-primary);font-size:11px;font-weight:600}
.zyr-adddoc-filelist{display:flex;flex-direction:column;gap:4px;max-height:170px;overflow:auto;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;padding:4px;background:var(--dsw-alias-bg-layer-1);overscroll-behavior:contain}
.zyr-adddoc-fileitem{display:flex;align-items:center;justify-content:space-between;gap:10px;width:100%;min-width:0;padding:7px 8px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:11px;line-height:1.4;text-align:left;cursor:pointer}
@media (hover:hover){.zyr-adddoc-fileitem:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}}
.zyr-adddoc-fileitem[data-on="true"]{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-brand-primary);font-weight:600}
.zyr-adddoc-fileitem:disabled{opacity:.5;cursor:not-allowed}
.zyr-adddoc-filepath{min-width:0;overflow-wrap:anywhere}
.zyr-adddoc-filesize{flex:none;color:var(--dsw-alias-label-secondary);font-size:10px}
.zyr-adddoc-pathrow{display:flex;align-items:center;gap:8px}
.zyr-adddoc-pathrow .zyr-adddoc-input{flex:1 1 auto;min-width:0}
.zyr-adddoc-pathrow .zyr-btn{flex:none}
.zyr-compose-notify{display:flex;align-items:center;gap:8px;min-height:30px;color:var(--dsw-alias-label-secondary);font-size:12px;cursor:pointer}
.zyr-compose-notify input{width:16px;height:16px;margin:0;accent-color:var(--dsw-alias-brand-primary)}
.zyr-compose-actions{flex-wrap:wrap}
@container (max-width:1080px){
  .zyr-modal-backdrop{align-items:flex-end;padding:0}
  .zyr-modal{width:100%;max-height:92vh;max-height:92dvh;border-radius:16px 16px 0 0;border-bottom:0}
  .zyr-modal-foot{padding-bottom:calc(12px + env(safe-area-inset-bottom,0px))}
  .zyr-adddoc-select{max-width:none;width:100%}
  .zyr-docbutton{max-width:min(300px,70vw)}
  .zyr-docpicker-item{padding:12px}
  .zyr-notes{overflow:hidden;padding-bottom:calc(env(safe-area-inset-bottom,0px) + 8px)}
  .zyr-notes[data-compose="true"]{max-height:90%}
}
@media (pointer:coarse){
  .zyr-adddoc-input,.zyr-adddoc-select,.zyr-adddoc-file,.zyr-adddoc-html{font-size:16px}
  .zyr-adddoc-file::file-selector-button{height:40px}
  .zyr-docbutton{font-size:16px}
}
@container (max-width:700px){
  .zyr-header{gap:6px;padding-top:10px;padding-bottom:8px}
  html[data-platform] .zyr-header{padding-top:10px}
  .zyr-headline{gap:4px 10px;align-items:center}
  .zyr-heading{display:flex;flex-wrap:wrap;align-items:center;gap:4px 10px}
  .zyr-kicker,.zyr-subtitle{display:none}
  .zyr-title{margin:0;font-size:17px;line-height:24px}
  .zyr-viewtabs{margin-top:0}
  .zyr-serverbtn{height:28px;padding:0 8px;margin-left:0}
  .zyr-controls{gap:6px 8px}
  .zyr-plan-back{align-items:center;flex:none;height:40px;padding:0 16px;border:0;border-bottom:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-brand-primary);font:inherit;font-size:12px;font-weight:600;text-align:left;cursor:pointer}
  .zyr-plan[data-mobile-pane="detail"] .zyr-plan-back{display:inline-flex}
  .zyr-plan[data-mobile-pane="detail"] .zyr-plan-toolbar,.zyr-plan[data-mobile-pane="detail"] .zyr-plan-tree{display:none}
  .zyr-plan[data-mobile-pane="list"] .zyr-plan-detail{display:none}
  .zyr-plan-toolbar{padding:8px 16px;gap:6px 8px}
  .zyr-plan-search{order:1;flex:1 1 120px;min-width:120px;max-width:none}
  .zyr-plan-meta{order:2;flex:none}
  .zyr-plan-colorsbtn{order:3;flex:none}
  .zyr-plan-filters{order:4;flex:1 1 100%;flex-wrap:nowrap;min-width:0;overflow-x:auto;overscroll-behavior-x:contain;scrollbar-width:none}
  .zyr-plan-filters::-webkit-scrollbar{display:none}
  .zyr-plan-filters .zyr-plan-filter{flex:none;white-space:nowrap}
  .zyr-plan-tree{flex:1 1 auto;max-height:none;border-bottom:0;padding-bottom:calc(24px + env(safe-area-inset-bottom,0px))}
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
      const [servers, setServers] = useState([])
      const [serversLoading, setServersLoading] = useState(true)
      const [serversError, setServersError] = useState('')
      const [serversEpoch, setServersEpoch] = useState(0)
      const [serversOpen, setServersOpen] = useState(false)
      const [serversBusy, setServersBusy] = useState({})
      const [serversActionError, setServersActionError] = useState('')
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
      const [view, setView] = useState(() => {
        try { return localStorage.getItem(LS_VIEW) === 'plan' ? 'plan' : 'docs' } catch { return 'docs' }
      })
      const [planTree, setPlanTree] = useState(null)
      const [planPhase, setPlanPhase] = useState('idle')
      const [planError, setPlanError] = useState('')
      const [planEpoch, setPlanEpoch] = useState(0)
      const [planNodeId, setPlanNodeId] = useState('')
      const [planNode, setPlanNode] = useState(null)
      const [planNodePhase, setPlanNodePhase] = useState('idle')
      const [planNodeError, setPlanNodeError] = useState('')
      const [planQuery, setPlanQuery] = useState('')
      const [planFilter, setPlanFilter] = useState('all')
      const [planExpanded, setPlanExpanded] = useState({})
      const [planMobilePane, setPlanMobilePane] = useState('list')
      const [planKindColors, setPlanKindColors] = useState(loadPlanKindColors)
      const [planColorOpen, setPlanColorOpen] = useState(false)
      const [planFeedback, setPlanFeedback] = useState([])
      const [planFeedbackLoading, setPlanFeedbackLoading] = useState(false)
      const [planFeedbackError, setPlanFeedbackError] = useState('')
      const [planFeedbackEpoch, setPlanFeedbackEpoch] = useState(0)
      const [planFeedbackOpen, setPlanFeedbackOpen] = useState(false)
      const [planFeedbackFilter, setPlanFeedbackFilter] = useState('open')
      const [planFeedbackDraft, setPlanFeedbackDraft] = useState('')
      const [planFeedbackBusy, setPlanFeedbackBusy] = useState(false)
      const [planFeedbackMute, setPlanFeedbackMute] = useState(false)
      const [planFeedbackActionError, setPlanFeedbackActionError] = useState('')
      const [busyFeedbackIds, setBusyFeedbackIds] = useState({})
      const [planRegenerating, setPlanRegenerating] = useState(false)
      const [planEditOpen, setPlanEditOpen] = useState(false)
      const [planEditState, setPlanEditState] = useState('open')
      const [planEditStatus, setPlanEditStatus] = useState('')
      const [planEditCleanup, setPlanEditCleanup] = useState('done')
      const [planEditReviewed, setPlanEditReviewed] = useState('')
      const [planEditBusy, setPlanEditBusy] = useState(false)
      const [planEditError, setPlanEditError] = useState('')
      const [addDocOpen, setAddDocOpen] = useState(false)
      const [addDocProjectId, setAddDocProjectId] = useState('')
      const [addDocSlug, setAddDocSlug] = useState('')
      const [addDocHtml, setAddDocHtml] = useState('')
      const [addDocFileName, setAddDocFileName] = useState('')
      const [addDocPhase, setAddDocPhase] = useState('idle')
      const [addDocError, setAddDocError] = useState('')
      const [addDocPreflight, setAddDocPreflight] = useState(null)
      const [addDocProjectFiles, setAddDocProjectFiles] = useState([])
      const [addDocProjectFilesLoading, setAddDocProjectFilesLoading] = useState(false)
      const [addDocProjectFilesError, setAddDocProjectFilesError] = useState('')
      const [addDocProjectFilePath, setAddDocProjectFilePath] = useState('')
      const [addDocProjectFileLoading, setAddDocProjectFileLoading] = useState(false)
      const [docPickerOpen, setDocPickerOpen] = useState(false)
      const [manageOpen, setManageOpen] = useState(false)
      const [manageRenameSlug, setManageRenameSlug] = useState('')
      const [manageHtml, setManageHtml] = useState('')
      const [manageFileName, setManageFileName] = useState('')
      const [managePhase, setManagePhase] = useState('idle')
      const [manageError, setManageError] = useState('')
      const [managePreflight, setManagePreflight] = useState(null)
      const [manageDeleteArmed, setManageDeleteArmed] = useState(false)

      const activeProject = projects.find((project) => project.id === projectId) || null
      const docs = activeProject && Array.isArray(activeProject.docs) ? activeProject.docs : []
      const docsLoading = projectsLoading
      const docsError = projectsError || (activeProject && activeProject.error) || ''
      const serversRunning = servers.filter((server) => server.state === 'running').length
      const serverDotState = servers.length === 0
        ? 'unknown'
        : serversRunning === servers.length ? 'running' : serversRunning === 0 ? 'stopped' : 'partial'
      const serversBusyCount = Object.keys(serversBusy).length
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
      const pendingAddedDocRef = useRef(null)

      // Projects with their per-project document summaries. Refreshing this
      // list never resets the current document if it still exists.
      useEffect(() => {
        let cancelled = false
        setProjectsLoading(true)
        setProjectsError('')
        requestJson('/projects').then((data) => {
          if (cancelled) return
          const rows = Array.isArray(data.projects) ? data.projects : []
          const pending = pendingAddedDocRef.current
          const pendingProject = pending ? rows.find((row) => row.id === pending.projectId) : null
          const pendingReady = !!pendingProject
            && Array.isArray(pendingProject.docs)
            && pendingProject.docs.some((row) => row.slug === pending.slug)
          if (pendingReady) pendingAddedDocRef.current = null
          setProjects(rows)
          setProjectsLoading(false)
          if (pendingReady) {
            setProjectId(pending.projectId)
            setSlug(pending.slug)
          } else {
            setProjectId((previous) => {
              if (previous && rows.some((row) => row.id === previous)) return previous
              return rows.length > 0 ? rows[0].id : ''
            })
          }
        }).catch((error) => {
          if (cancelled) return
          setProjectsError(errorMessage(error))
          setProjectsLoading(false)
        })
        return () => { cancelled = true }
      }, [projectsEpoch])

      // Server processes are owned by the Host plugin, not by this page. Poll
      // their state so the header badge also notices starts/stops performed
      // outside the open dialog, and refresh immediately after an action.
      useEffect(() => {
        let cancelled = false
        async function loadServers() {
          try {
            const data = await requestJson('/servers')
            if (cancelled) return
            setServers(Array.isArray(data.servers) ? data.servers : [])
            setServersError('')
            setServersLoading(false)
          } catch (error) {
            if (cancelled) return
            setServersError(errorMessage(error))
            setServersLoading(false)
          }
        }
        loadServers()
        const timer = setInterval(() => {
          if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
          loadServers()
        }, 8000)
        return () => { cancelled = true; clearInterval(timer) }
      }, [serversEpoch])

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

      useEffect(() => {
        try { localStorage.setItem(LS_VIEW, view) } catch { /* private mode */ }
      }, [view])

      // Task-tree caches belong to the current project.
      useEffect(() => {
        setPlanTree(null)
        setPlanPhase('idle')
        setPlanError('')
        setPlanNodeId('')
        setPlanNode(null)
        setPlanNodePhase('idle')
        setPlanNodeError('')
        setPlanQuery('')
        setPlanFilter('all')
        setPlanExpanded({})
        setPlanMobilePane('list')
        setPlanColorOpen(false)
        setPlanFeedback([])
        setPlanFeedbackOpen(false)
        setPlanFeedbackDraft('')
        setPlanFeedbackActionError('')
        setPlanFeedbackFilter('open')
        setPlanEditOpen(false)
        setPlanEditError('')
      }, [projectId])

      useEffect(() => {
        if (view !== 'plan' || !projectId) return undefined
        let cancelled = false
        setPlanPhase('loading')
        setPlanError('')
        requestJson('/projects/' + encodeURIComponent(projectId) + '/plan/tree').then((data) => {
          if (cancelled) return
          if (!data || data.available === false) {
            setPlanTree(null)
            setPlanPhase('empty')
            setPlanNodeId('')
            return
          }
          setPlanTree(data)
          setPlanPhase('ready')
          setPlanNodeId((previous) => (
            previous && data.nodes && data.nodes[previous]
              ? previous
              : ((data.roots && data.roots[0]) || '')
          ))
          setPlanExpanded((previous) => {
            if (previous && Object.keys(previous).length > 0) return previous
            const next = {}
            for (const root of (data.roots || [])) next[root] = true
            return next
          })
        }).catch((error) => {
          if (cancelled) return
          setPlanTree(null)
          setPlanPhase('error')
          setPlanError(errorMessage(error))
        })
        return () => { cancelled = true }
      }, [view, projectId, planEpoch])

      useEffect(() => {
        if (view !== 'plan' || !projectId || !planNodeId) return undefined
        let cancelled = false
        setPlanNodePhase('loading')
        setPlanNodeError('')
        requestJson('/projects/' + encodeURIComponent(projectId) + '/plan/node/' + encodeURIComponent(planNodeId)).then((data) => {
          if (cancelled) return
          setPlanNode(data)
          setPlanNodePhase('ready')
        }).catch((error) => {
          if (cancelled) return
          setPlanNode(null)
          setPlanNodePhase('error')
          setPlanNodeError(errorMessage(error))
        })
        return () => { cancelled = true }
      }, [view, projectId, planNodeId, planEpoch])

      useEffect(() => {
        if (view !== 'plan' || !projectId || !planNodeId) {
          setPlanFeedback([])
          return undefined
        }
        let cancelled = false
        setPlanFeedbackLoading(true)
        setPlanFeedbackError('')
        requestJson(
          '/projects/' + encodeURIComponent(projectId) + '/plan/node/' + encodeURIComponent(planNodeId) + '/feedback?status=all',
        ).then((data) => {
          if (cancelled) return
          setPlanFeedback(Array.isArray(data.notes) ? data.notes : [])
          setPlanFeedbackLoading(false)
        }).catch((error) => {
          if (cancelled) return
          setPlanFeedback([])
          setPlanFeedbackError(errorMessage(error))
          setPlanFeedbackLoading(false)
        })
        return () => { cancelled = true }
      }, [view, projectId, planNodeId, planFeedbackEpoch])

      useEffect(() => {
        if (!addDocOpen || !addDocProjectId) return undefined
        let cancelled = false
        setAddDocProjectFilesLoading(true)
        setAddDocProjectFilesError('')
        requestJson('/projects/' + encodeURIComponent(addDocProjectId) + '/docs/_project-files')
          .then((data) => {
            if (cancelled) return
            setAddDocProjectFiles(Array.isArray(data.files) ? data.files : [])
            setAddDocProjectFilesLoading(false)
          })
          .catch((error) => {
            if (cancelled) return
            setAddDocProjectFiles([])
            setAddDocProjectFilesLoading(false)
            setAddDocProjectFilesError(errorMessage(error))
          })
        return () => { cancelled = true }
      }, [addDocOpen, addDocProjectId, projectsEpoch])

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
          if (docPickerOpen) {
            setDocPickerOpen(false)
          } else if (addDocOpen) {
            if (addDocPhase !== 'checking' && addDocPhase !== 'saving') closeAddDocument()
          } else if (manageOpen) {
            if (managePhase === 'idle') closeManageDocument()
          } else if (notifyOpen) {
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
      }, [docPickerOpen, addDocOpen, addDocPhase, manageOpen, managePhase, notifyOpen, compose, selection, showNotes])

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
        setPlanTree(null)
        setPlanPhase('idle')
        setPlanNodeId('')
        setPlanNode(null)
        setPlanNodeError('')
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

      function switchView(next) {
        if (next === view) return
        clearTimeout(captureTimer.current)
        setView(next)
        if (next === 'plan') setPlanMobilePane('list')
        setSelection(null)
        setCompose(null)
        setComposeError('')
        setDraft('')
        setShowNotes(false)
        setNotifyOpen(false)
        setPlanFeedbackOpen(false)
        setPlanFeedbackDraft('')
        setPlanFeedbackActionError('')
        setPlanEditOpen(false)
        setPlanEditError('')
      }

      function choosePlanNode(id) {
        setPlanMobilePane('detail')
        setPlanFeedbackOpen(false)
        setPlanFeedbackDraft('')
        setPlanFeedbackActionError('')
        setPlanEditOpen(false)
        setPlanEditError('')
        if (id === planNodeId) return
        setPlanNodeId(id)
        setPlanNode(null)
        setPlanNodeError('')
      }

      function updatePlanKindColor(kind, value) {
        const color = normalizePlanKindColor(value)
        if (!color) return
        setPlanKindColors((previous) => {
          const next = { ...previous, [kind]: color }
          savePlanKindColors(next)
          return next
        })
      }

      function resetPlanKindColors() {
        const defaults = { ...DEFAULT_PLAN_KIND_COLORS }
        setPlanKindColors(defaults)
        savePlanKindColors(defaults)
      }

      function openPlanEdit() {
        const record = planNode && planNode.node ? planNode.node : null
        if (!record) return
        const fm = (planNode && planNode.frontmatter) || {}
        setPlanEditState(fm.state || record.kind || 'open')
        setPlanEditStatus(fm.status || record.status || '')
        setPlanEditCleanup(fm.cleanup === 'pending' ? 'pending' : 'done')
        setPlanEditReviewed(fm.reviewed || '')
        setPlanEditError('')
        setPlanEditOpen(true)
      }

      function closePlanEdit() {
        if (planEditBusy) return
        setPlanEditOpen(false)
        setPlanEditError('')
      }

      async function savePlanEdit() {
        if (planEditBusy || !planNodeId || !planNode || !planNode.etag) return
        setPlanEditBusy(true)
        setPlanEditError('')
        try {
          const data = await requestJson(
            '/projects/' + encodeURIComponent(projectId) + '/plan/node/' + encodeURIComponent(planNodeId),
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                etag: planNode.etag,
                state: planEditState,
                status: planEditStatus,
                cleanup: planEditCleanup,
                reviewed: planEditReviewed,
              }),
            },
          )
          setPlanEditOpen(false)
          setPlanNode((previous) => previous ? {
            ...previous,
            node: data.node || previous.node,
            frontmatter: data.frontmatter || previous.frontmatter,
            etag: data.etag || previous.etag,
          } : previous)
          setNotice({ kind: 'ok', text: t('planUpdated', { id: planNodeId }) })
          setPlanEpoch((value) => value + 1)
        } catch (error) {
          setPlanEditError(errorMessage(error))
          if (error && error.status === 409) setPlanEpoch((value) => value + 1)
        } finally {
          setPlanEditBusy(false)
        }
      }

      async function runPlanRegenerate() {
        if (planRegenerating || view !== 'plan') return
        setPlanRegenerating(true)
        try {
          const data = await requestJson(
            '/projects/' + encodeURIComponent(projectId) + '/plan/regenerate',
            { method: 'POST' },
          )
          const generated = Array.isArray(data.generated) ? data.generated : []
          setNotice({
            kind: 'ok',
            text: generated.length > 0
              ? t('planRegenerated', { files: generated.join(', ') })
              : t('planRegeneratedNoChange'),
          })
          setPlanEpoch((value) => value + 1)
          setPlanFeedbackEpoch((value) => value + 1)
        } catch (error) {
          setNotice({ kind: 'error', text: t('planRegenerateError', { error: errorMessage(error) }) })
        } finally {
          setPlanRegenerating(false)
        }
      }

      async function submitPlanFeedback(event) {
        if (event && typeof event.preventDefault === 'function') event.preventDefault()
        if (planFeedbackBusy || !planNodeId) return
        const text = planFeedbackDraft.trim()
        if (!text) { setPlanFeedbackActionError(t('textRequired')); return }
        setPlanFeedbackBusy(true)
        setPlanFeedbackActionError('')
        try {
          const body = { text }
          if (!planFeedbackMute && effectiveNotifySessionId) body.sessionId = effectiveNotifySessionId
          const data = await requestJson(
            '/projects/' + encodeURIComponent(projectId) + '/plan/node/' + encodeURIComponent(planNodeId) + '/feedback',
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(body),
            },
          )
          setPlanFeedbackDraft('')
          setPlanFeedbackOpen(true)
          setPlanFeedbackFilter('open')
          setPlanFeedbackEpoch((value) => value + 1)
          const notification = data && data.notify
          if (!notification || !notification.attempted) {
            setNotice({ kind: 'neutral', text: t('planFeedbackSavedOnly') })
          } else if (notification.ok) {
            setNotice({
              kind: 'ok',
              text: t('planFeedbackSavedNotified', { title: effectiveNotifyTitle || effectiveNotifySessionId || '' }),
            })
          } else if (notification.reason === 'session-not-live') {
            setNotice({ kind: 'neutral', text: t('planFeedbackSavedNotLive') })
          } else {
            setNotice({
              kind: 'error',
              text: t('planFeedbackSavedNotifyFailed', { reason: notification.error || notification.reason || '?' }),
            })
          }
        } catch (error) {
          setPlanFeedbackActionError(t('planFeedbackSaveError', { error: errorMessage(error) }))
        } finally {
          setPlanFeedbackBusy(false)
        }
      }

      async function updatePlanFeedbackStatus(note, status) {
        if (!note || !note.id || busyFeedbackIds[note.id]) return
        const nodeId = note.node || planNodeId
        setBusyFeedbackIds((previous) => ({ ...previous, [note.id]: true }))
        setPlanFeedbackActionError('')
        try {
          await requestJson(
            '/projects/' + encodeURIComponent(projectId) + '/plan/node/' + encodeURIComponent(nodeId)
              + '/feedback/' + encodeURIComponent(note.id) + '/status',
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ status }),
            },
          )
          setPlanFeedbackEpoch((value) => value + 1)
          setNotice({ kind: 'ok', text: t('planFeedbackStatusChanged') })
        } catch (error) {
          setPlanFeedbackActionError(t('planFeedbackStatusError', { error: errorMessage(error) }))
        } finally {
          setBusyFeedbackIds((previous) => {
            const next = { ...previous }
            delete next[note.id]
            return next
          })
        }
      }

      async function deletePlanFeedback(note) {
        if (!note || !note.id || busyFeedbackIds[note.id]) return
        if (typeof window.confirm === 'function') {
          let confirmed = false
          try { confirmed = window.confirm(t('planFeedbackConfirmDelete')) } catch { confirmed = false }
          if (!confirmed) return
        }
        const nodeId = note.node || planNodeId
        setBusyFeedbackIds((previous) => ({ ...previous, [note.id]: true }))
        setPlanFeedbackActionError('')
        try {
          await requestJson(
            '/projects/' + encodeURIComponent(projectId) + '/plan/node/' + encodeURIComponent(nodeId)
              + '/feedback/' + encodeURIComponent(note.id),
            { method: 'DELETE' },
          )
          setPlanFeedbackEpoch((value) => value + 1)
          setNotice({ kind: 'ok', text: t('planFeedbackDeleted') })
        } catch (error) {
          setPlanFeedbackActionError(t('planFeedbackDeleteError', { error: errorMessage(error) }))
        } finally {
          setBusyFeedbackIds((previous) => {
            const next = { ...previous }
            delete next[note.id]
            return next
          })
        }
      }

      function togglePlanNode(id) {
        setPlanExpanded((previous) => ({ ...previous, [id]: !previous[id] }))
      }

      function refreshAll() {
        setProjectsEpoch((value) => value + 1)
        setServersEpoch((value) => value + 1)
        setDocsEpoch((value) => value + 1)
        setReviewEpoch((value) => value + 1)
        setPlanEpoch((value) => value + 1)
      }

      function openServers() {
        setServersOpen(true)
        setServersActionError('')
        setServersEpoch((value) => value + 1)
      }

      function closeServers() {
        if (Object.keys(serversBusy).length > 0) return
        setServersOpen(false)
        setServersActionError('')
      }

      async function runServerAction(projectIdToAct, action) {
        const row = servers.find((server) => server.projectId === projectIdToAct)
        const label = (row && row.label) || projectIdToAct
        setServersBusy((previous) => ({ ...previous, [projectIdToAct]: action }))
        setServersActionError('')
        try {
          const data = await requestJson(
            '/projects/' + encodeURIComponent(projectIdToAct) + '/server/' + action,
            { method: 'POST' },
          )
          if (data.server) {
            setServers((previous) => previous.map((server) => (
              server.projectId === projectIdToAct ? data.server : server
            )))
          }
          setNotice({
            kind: 'ok',
            text: t(action === 'start' ? 'serverStarted' : 'serverStoppedNotice', { project: label }),
          })
          setServersEpoch((value) => value + 1)
          setProjectsEpoch((value) => value + 1)
          setDocsEpoch((value) => value + 1)
          setReviewEpoch((value) => value + 1)
        } catch (error) {
          setServersActionError(t(action === 'start' ? 'serverStartFailed' : 'serverStopFailed', {
            error: errorMessage(error),
          }))
          setServersEpoch((value) => value + 1)
          setProjectsEpoch((value) => value + 1)
        } finally {
          setServersBusy((previous) => {
            const next = { ...previous }
            delete next[projectIdToAct]
            return next
          })
        }
      }

      function openAddDocument() {
        if (projects.length === 0) return
        const chosen = projects.some((project) => project.id === projectId) ? projectId : projects[0].id
        setAddDocOpen(true)
        setAddDocProjectId(chosen)
        setAddDocSlug('')
        setAddDocHtml('')
        setAddDocFileName('')
        setAddDocPhase('idle')
        setAddDocError('')
        setAddDocPreflight(null)
        setAddDocProjectFiles([])
        setAddDocProjectFilesLoading(false)
        setAddDocProjectFilesError('')
        setAddDocProjectFilePath('')
        setAddDocProjectFileLoading(false)
      }

      function closeAddDocument() {
        if (addDocPhase === 'checking' || addDocPhase === 'saving') return
        setAddDocOpen(false)
        setAddDocPhase('idle')
        setAddDocError('')
        setAddDocPreflight(null)
      }

      function resetAddDocumentCheck() {
        setAddDocPreflight(null)
        setAddDocError('')
        if (addDocPhase !== 'saving') setAddDocPhase('idle')
      }

      async function loadAddDocumentFile(event) {
        const file = event.target.files && event.target.files[0]
        if (!file) return
        if (file.size > 2 * 1024 * 1024) {
          setAddDocError(t('addDocTooLarge'))
          return
        }
        try {
          const text = await file.text()
          setAddDocHtml(text)
          setAddDocFileName(file.name)
          setAddDocProjectFilePath('')
          setAddDocSlug(suggestedReviewSlug(file.name))
          resetAddDocumentCheck()
        } catch (error) {
          setAddDocError(t('addDocFileReadFailed', { error: errorMessage(error) }))
        }
      }

      async function loadAddDocProjectFile(candidatePath) {
        const chosen = String(candidatePath || '').trim()
        if (!chosen || !addDocProjectId || addDocProjectFileLoading) return
        setAddDocProjectFileLoading(true)
        setAddDocError('')
        try {
          const data = await requestJson(
            '/projects/' + encodeURIComponent(addDocProjectId) + '/docs/_project-file',
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ path: chosen }),
            },
          )
          const loadedPath = data.path || chosen
          const baseName = loadedPath.split('/').pop() || loadedPath
          setAddDocHtml(data.html || '')
          setAddDocFileName(loadedPath)
          setAddDocProjectFilePath(loadedPath)
          setAddDocSlug(suggestedReviewSlug(baseName))
          setAddDocPreflight(null)
          setAddDocPhase('idle')
        } catch (error) {
          setAddDocError(t('addDocProjectFileFailed', { error: errorMessage(error) }))
        } finally {
          setAddDocProjectFileLoading(false)
        }
      }

      async function preflightAddDocument() {
        if (!addDocProjectId) { setAddDocError(t('addDocProjectUnavailable')); return }
        setAddDocPhase('checking')
        setAddDocError('')
        try {
          const result = await requestJson(
            '/projects/' + encodeURIComponent(addDocProjectId) + '/docs/_preflight',
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ slug: addDocSlug, html: addDocHtml }),
            },
          )
          setAddDocPreflight(result)
          setAddDocPhase('idle')
        } catch (error) {
          setAddDocPhase('idle')
          setAddDocError(t('addDocPreflightFailed', { error: errorMessage(error) }))
        }
      }

      async function confirmAddDocument() {
        if (!addDocPreflight || addDocPreflight.valid !== true) return
        setAddDocPhase('saving')
        setAddDocError('')
        try {
          const result = await requestJson(
            '/projects/' + encodeURIComponent(addDocProjectId) + '/docs/_add',
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ slug: addDocSlug, html: addDocHtml }),
            },
          )
          const added = result.document || {}
          pendingAddedDocRef.current = { projectId: addDocProjectId, slug: added.slug || addDocSlug }
          setAddDocOpen(false)
          setAddDocPhase('idle')
          setAddDocError('')
          setAddDocPreflight(null)
          setAddDocHtml('')
          setAddDocSlug('')
          setAddDocFileName('')
          setNotice({
            kind: 'ok',
            text: t('addDocSuccess', { title: added.title || addDocSlug, slug: added.slug || addDocSlug }),
          })
          setProjectsEpoch((value) => value + 1)
        } catch (error) {
          setAddDocPhase('idle')
          setAddDocError(t('addDocFailed', { error: errorMessage(error) }))
        }
      }

      function openManageDocument() {
        if (!slug) return
        setManageOpen(true)
        setManageRenameSlug(slug)
        setManageHtml('')
        setManageFileName('')
        setManagePhase('idle')
        setManageError('')
        setManagePreflight(null)
        setManageDeleteArmed(false)
      }

      function closeManageDocument() {
        if (managePhase !== 'idle') return
        setManageOpen(false)
        setManageError('')
        setManagePreflight(null)
        setManageDeleteArmed(false)
      }

      function resetManageCheck() {
        setManagePreflight(null)
        setManageError('')
        setManageDeleteArmed(false)
        if (managePhase !== 'idle') setManagePhase('idle')
      }

      async function loadManageFile(event) {
        const file = event.target.files && event.target.files[0]
        if (!file) return
        if (file.size > 2 * 1024 * 1024) {
          setManageError(t('addDocTooLarge'))
          return
        }
        try {
          const text = await file.text()
          setManageHtml(text)
          setManageFileName(file.name)
          resetManageCheck()
        } catch (error) {
          setManageError(t('addDocFileReadFailed', { error: errorMessage(error) }))
        }
      }

      async function preflightManageReplace() {
        if (!projectId || !slug) return
        setManagePhase('checking')
        setManageError('')
        try {
          const result = await requestJson(
            '/projects/' + encodeURIComponent(projectId) + '/docs/_preflight',
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ slug, html: manageHtml, replace: true }),
            },
          )
          setManagePreflight(result)
          setManagePhase('idle')
        } catch (error) {
          setManagePhase('idle')
          setManageError(t('addDocPreflightFailed', { error: errorMessage(error) }))
        }
      }

      async function renameManagedDocument() {
        if (managePhase !== 'idle' || !slug) return
        const nextSlug = manageRenameSlug.trim()
        if (!nextSlug || nextSlug === slug) return
        setManagePhase('renaming')
        setManageError('')
        const previousSlug = slug
        try {
          const result = await requestJson(
            '/projects/' + encodeURIComponent(projectId) + '/docs/' + encodeURIComponent(previousSlug) + '/_rename',
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ slug: nextSlug }),
            },
          )
          const newSlug = result.slug || nextSlug
          pendingAddedDocRef.current = { projectId, slug: newSlug }
          setManageOpen(false)
          setManagePhase('idle')
          setManageError('')
          setManagePreflight(null)
          setManageHtml('')
          setManageFileName('')
          setManageDeleteArmed(false)
          setNotice({ kind: 'ok', text: t('manageRenamed', { from: previousSlug, to: newSlug }) })
          setProjectsEpoch((value) => value + 1)
        } catch (error) {
          setManagePhase('idle')
          setManageError(t('manageRenameError', { error: errorMessage(error) }))
        }
      }

      async function replaceManagedDocument() {
        if (managePhase !== 'idle' || !managePreflight || managePreflight.valid !== true) return
        setManagePhase('replacing')
        setManageError('')
        try {
          await requestJson(
            '/projects/' + encodeURIComponent(projectId) + '/docs/' + encodeURIComponent(slug) + '/_replace',
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ html: manageHtml }),
            },
          )
          setManageOpen(false)
          setManagePhase('idle')
          setManageError('')
          setManagePreflight(null)
          setManageHtml('')
          setManageFileName('')
          setManageDeleteArmed(false)
          setNotice({ kind: 'ok', text: t('manageReplaced') })
          setProjectsEpoch((value) => value + 1)
          setDocsEpoch((value) => value + 1)
          setReviewEpoch((value) => value + 1)
        } catch (error) {
          setManagePhase('idle')
          setManageError(t('manageReplaceError', { error: errorMessage(error) }))
        }
      }

      async function deleteManagedDocument() {
        if (managePhase !== 'idle' || !slug) return
        if (!manageDeleteArmed) {
          setManageDeleteArmed(true)
          return
        }
        setManagePhase('deleting')
        setManageError('')
        try {
          await requestJson(
            '/projects/' + encodeURIComponent(projectId) + '/docs/' + encodeURIComponent(slug),
            { method: 'DELETE' },
          )
          setManageOpen(false)
          setManagePhase('idle')
          setManageError('')
          setManagePreflight(null)
          setManageHtml('')
          setManageFileName('')
          setManageDeleteArmed(false)
          setNotice({ kind: 'ok', text: t('manageDeleted', { slug }) })
          setProjectsEpoch((value) => value + 1)
        } catch (error) {
          setManagePhase('idle')
          setManageError(t('manageDeleteError', { error: errorMessage(error) }))
        }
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

      function onModEnter(event, submit) {
        if (!event || event.key !== 'Enter') return
        if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return
        if (event.isComposing || event.keyCode === 229 || (event.nativeEvent && event.nativeEvent.isComposing)) return
        event.preventDefault()
        submit(event)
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
            onKeyDown: (event) => onModEnter(event, saveCompose),
          }),
          h('label', { className: 'zyr-compose-notify' },
            h('input', {
              type: 'checkbox',
              checked: notifyTarget === NOTIFY_NONE,
              disabled: saving,
              onChange: (event) => chooseNotifyTarget(event.target.checked ? NOTIFY_NONE : ''),
            }),
            h('span', null, t('composeNoNotify')),
          ),
          composeError ? h('div', { className: 'zyr-error' }, composeError) : null,
          h('div', { className: 'zyr-compose-actions' },
            h('span', { className: 'zyr-shortcut-hint', title: t('saveShortcutTitle') }, t('saveShortcutLabel')),
            h('button', { type: 'button', className: 'zyr-btn', disabled: saving, onClick: cancelCompose }, t('cancel')),
            h('button', {
              type: 'submit',
              className: 'zyr-btn zyr-btn-primary',
              disabled: saving || !draft.trim(),
              title: t('saveShortcutTitle'),
              'aria-keyshortcuts': 'Meta+Enter Control+Enter',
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
        'data-compose': compose ? 'true' : 'false',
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

      const planNodes = planTree && planTree.nodes && typeof planTree.nodes === 'object' ? planTree.nodes : {}
      const planRoots = planTree && Array.isArray(planTree.roots) ? planTree.roots : []
      const planQueryLower = planQuery.trim().toLowerCase()
      const planFiltering = planFilter !== 'all' || planQueryLower !== ''
      const planDirectIds = new Set()
      if (planTree) {
        for (const id of Object.keys(planNodes)) {
          const node = planNodes[id]
          if (!node) continue
          if (planFilter !== 'all' && node.kind !== planFilter) continue
          if (planQueryLower) {
            const haystack = [node.id, node.title, node.status, node.summary].join(' ').toLowerCase()
            if (!haystack.includes(planQueryLower)) continue
          }
          planDirectIds.add(id)
        }
      }
      const planForcedIds = new Set()
      if (planFiltering) {
        for (const id of planDirectIds) {
          let parent = planNodes[id] && planNodes[id].parent
          while (parent && planNodes[parent] && !planForcedIds.has(parent)) {
            planForcedIds.add(parent)
            parent = planNodes[parent].parent
          }
        }
      }
      const planShownIds = planFiltering ? new Set([...planDirectIds, ...planForcedIds]) : null
      const planItems = []
      const addPlanBranch = (id, depth) => {
        const node = planNodes[id]
        if (!node) return
        if (planShownIds && !planShownIds.has(id)) return
        const children = Array.isArray(node.children) ? node.children : []
        const open = !!(planExpanded[id] || (planFiltering && planForcedIds.has(id)))
        planItems.push({ id, node, depth, hasChildren: children.length > 0, open })
        if (open) for (const child of children) addPlanBranch(child, depth + 1)
      }
      for (const root of planRoots) addPlanBranch(root, 0)

      const planKindOptions = ['all', ...PLAN_KIND_ORDER.filter((kind) => (
        Object.values(planNodes).some((node) => node.kind === kind)
      ))]
      const planNodeRecord = planNode && planNode.node ? planNode.node : null
      const planLinks = planNodeRecord && Array.isArray(planNodeRecord.links) ? planNodeRecord.links : []
      const planChildrenIds = planNodeRecord && Array.isArray(planNodeRecord.children) ? planNodeRecord.children : []
      const planFeedbackOpenCount = planFeedback.filter((note) => note.status === 'open').length
      const planFeedbackShown = planFeedback
        .filter((note) => planFeedbackFilter === 'all' || note.status === planFeedbackFilter)
        .slice()
        .sort((left, right) => String(right.updated_at || right.created_at || '')
          .localeCompare(String(left.updated_at || left.created_at || '')))

      const planFeedbackPanel = h('div', { className: 'zyr-plan-feedback' },
        h('div', { className: 'zyr-plan-feedback-head' },
          h('h3', { className: 'zyr-plan-feedback-title' }, t('planFeedbackTitle')),
          h('div', { className: 'zyr-plan-feedback-filters', role: 'group', 'aria-label': t('planFeedbackTitle') },
            ['open', 'resolved', 'all'].map((value) => h('button', {
              key: value,
              type: 'button',
              className: 'zyr-plan-filter',
              'data-on': planFeedbackFilter === value ? 'true' : 'false',
              'aria-pressed': planFeedbackFilter === value ? 'true' : 'false',
              onClick: () => setPlanFeedbackFilter(value),
            }, value === 'open' ? t('filterOpen') : value === 'resolved' ? t('filterResolved') : t('filterAll'))),
          ),
        ),
        h('div', { className: 'zyr-adddoc-small' }, t('planFeedbackHint')),
        planFeedbackError
          ? h('div', { className: 'zyr-error', role: 'alert' }, t('planFeedbackLoadError', { error: planFeedbackError }))
          : null,
        planFeedbackLoading ? h('div', { className: 'zyr-adddoc-small' }, t('loading')) : null,
        !planFeedbackLoading && !planFeedbackError && planFeedbackShown.length === 0
          ? h('div', { className: 'zyr-empty' },
            planFeedback.length === 0 ? t('planFeedbackEmpty') : t('planFeedbackNoMatch'))
          : null,
        planFeedbackShown.length > 0
          ? h('div', { className: 'zyr-plan-feedback-list' }, planFeedbackShown.map((note) => h('article', {
            key: note.id,
            className: 'zyr-note',
            'data-resolved': note.status === 'resolved' ? 'true' : 'false',
          },
            h('p', { className: 'zyr-note-text' }, note.text),
            h('div', { className: 'zyr-note-meta' },
              h('span', { className: 'zyr-status', 'data-status': note.status === 'resolved' ? 'resolved' : 'open' },
                note.status === 'resolved' ? t('filterResolved') : t('filterOpen')),
              note.created_at ? h('time', { dateTime: note.created_at }, formatTime(note.created_at)) : null,
            ),
            h('div', { className: 'zyr-note-actions' },
              h('button', {
                type: 'button',
                className: 'zyr-btn zyr-btn-sm',
                disabled: !!busyFeedbackIds[note.id],
                onClick: () => updatePlanFeedbackStatus(note, note.status === 'resolved' ? 'open' : 'resolved'),
              }, note.status === 'resolved' ? t('reopen') : t('markResolved')),
              h('button', {
                type: 'button',
                className: 'zyr-btn zyr-btn-sm zyr-btn-danger',
                disabled: !!busyFeedbackIds[note.id],
                onClick: () => deletePlanFeedback(note),
              }, t('delete')),
            ),
          )))
          : null,
        h('div', { className: 'zyr-compose zyr-plan-feedback-compose' },
          h('span', { className: 'zyr-compose-label' }, t('planFeedbackComposeLabel')),
          h('textarea', {
            className: 'zyr-textarea',
            rows: 3,
            value: planFeedbackDraft,
            placeholder: t('planFeedbackPlaceholder'),
            'aria-label': t('planFeedbackPlaceholder'),
            disabled: planFeedbackBusy,
            onChange: (event) => setPlanFeedbackDraft(event.target.value),
            onKeyDown: (event) => onModEnter(event, submitPlanFeedback),
          }),
          h('div', { className: 'zyr-adddoc-small' },
            planFeedbackMute || !effectiveNotifySessionId
              ? t('planFeedbackNotifyOff')
              : t('planFeedbackNotifyOn', { title: effectiveNotifyTitle || effectiveNotifySessionId })),
          h('label', { className: 'zyr-compose-notify' },
            h('input', {
              type: 'checkbox',
              checked: planFeedbackMute,
              onChange: (event) => setPlanFeedbackMute(event.target.checked),
            }),
            t('planFeedbackMute')),
          planFeedbackActionError
            ? h('div', { className: 'zyr-error', role: 'alert' }, planFeedbackActionError)
            : null,
          h('div', { className: 'zyr-compose-actions' },
            h('span', { className: 'zyr-shortcut-hint', title: t('saveShortcutTitle') }, t('saveShortcutLabel')),
            h('button', {
              type: 'button',
              className: 'zyr-btn zyr-btn-primary',
              disabled: planFeedbackBusy || planFeedbackDraft.trim() === '',
              title: t('saveShortcutTitle'),
              'aria-keyshortcuts': 'Meta+Enter Control+Enter',
              onClick: submitPlanFeedback,
            }, planFeedbackBusy ? t('saving') : t('planFeedbackSave')),
          ),
        ),
      )

      const planDetail = !planNodeId
        ? h('div', { className: 'zyr-state zyr-plan-detail' }, t('planSelectNode'))
        : planNodePhase === 'error'
          ? retryBox(t, t('planNodeFailed', { error: planNodeError }), () => setPlanEpoch((value) => value + 1))
          : planNodePhase !== 'ready' || !planNodeRecord
            ? h('div', { className: 'zyr-state zyr-plan-detail' }, t('planNodeLoading'))
            : h('section', { className: 'zyr-plan-detail' },
              h('div', { className: 'zyr-plan-detail-head' },
                h('div', { className: 'zyr-plan-node-id' }, planNodeRecord.id),
                h('h2', { className: 'zyr-plan-node-title' }, planNodeRecord.title),
                h('div', { className: 'zyr-plan-chips' },
                  h('span', { className: 'zyr-plan-chip' },
                    t(PLAN_KIND_KEYS[planNodeRecord.kind] || 'planKindOther')),
                  planNodeRecord.status ? h('span', { className: 'zyr-plan-chip' }, planNodeRecord.status) : null,
                  planNodeRecord.updated ? h('span', { className: 'zyr-plan-chip' }, planNodeRecord.updated) : null,
                ),
                planNodeRecord.source
                  ? h('div', { className: 'zyr-plan-source' },
                    t('planSource', { path: planNodeRecord.source }))
                  : null,
              ),
              h('div', { className: 'zyr-plan-actions' },
                h('button', {
                  type: 'button',
                  className: 'zyr-btn zyr-btn-sm zyr-btn-outline',
                  disabled: !planNode || !planNode.etag,
                  onClick: openPlanEdit,
                }, t('planEdit')),
                h('button', {
                  type: 'button',
                  className: 'zyr-btn zyr-btn-sm zyr-btn-outline',
                  'aria-expanded': planFeedbackOpen ? 'true' : 'false',
                  onClick: () => {
                    setPlanFeedbackOpen((open) => !open)
                    setPlanFeedbackActionError('')
                  },
                }, t('planFeedback') + (planFeedback.length > 0
                  ? ' ' + planFeedbackOpenCount + '/' + planFeedback.length
                  : '')),
                h('button', {
                  type: 'button',
                  className: 'zyr-btn zyr-btn-sm zyr-btn-outline',
                  disabled: planRegenerating,
                  onClick: runPlanRegenerate,
                }, planRegenerating ? t('planRegenerating') : t('planRegenerate')),
              ),
              planFeedbackOpen ? planFeedbackPanel : null,
              h('div', {
                className: 'zyr-plan-md',
                dangerouslySetInnerHTML: { __html: planMarkdownHtml(planNode.markdown) },
              }),
              planLinks.length > 0
                ? h('div', { className: 'zyr-plan-section' },
                  h('h3', null, t('planLinks')),
                  h('ul', { className: 'zyr-plan-links' }, planLinks.map((link, index) => {
                    const linkSlug = reviewSlugFromPlanHref(link.href)
                    const canOpen = !!(linkSlug && docs.some((row) => row.slug === linkSlug))
                    return h('li', { key: String(link.href || '') + ':' + index },
                      canOpen
                        ? h('button', {
                          type: 'button',
                          className: 'zyr-linkbtn',
                          onClick: () => { chooseSlug(linkSlug); switchView('docs') },
                        }, t('planOpenInDocs') + ' · ' + (link.label || linkSlug))
                        : h('a', {
                          href: link.href,
                          target: '_blank',
                          rel: 'noreferrer noopener',
                        }, link.label || link.href))
                  })),
                )
                : null,
              planChildrenIds.length > 0
                ? h('div', { className: 'zyr-plan-section' },
                  h('h3', null, t('planChildren')),
                  h('div', { className: 'zyr-plan-childlist' }, planChildrenIds.map((childId) => h('button', {
                    key: childId,
                    type: 'button',
                    className: 'zyr-linkbtn',
                    onClick: () => choosePlanNode(childId),
                  }, childId + '｜' + (planNodes[childId] ? planNodes[childId].title : childId)))),
                )
                : null,
            )

      const planTreeRows = planItems.map((item) => {
        const kind = planKindOf(item.node.kind)
        return h('div', {
          key: item.id,
          className: 'zyr-plan-tree-row',
          style: {
            paddingLeft: (6 + item.depth * 14) + 'px',
            '--zyr-kind-color': planKindColors[kind] || DEFAULT_PLAN_KIND_COLORS.other,
          },
        },
          item.hasChildren
            ? h('button', {
              type: 'button',
              className: 'zyr-plan-caret',
              'aria-label': t('planToggleChildren') + ': ' + item.id,
              'aria-expanded': item.open ? 'true' : 'false',
              onClick: () => togglePlanNode(item.id),
            }, item.open ? '▾' : '▸')
            : h('span', { className: 'zyr-plan-caret', 'aria-hidden': true }),
          h('button', {
            type: 'button',
            className: 'zyr-plan-tree-item',
            'data-active': planNodeId === item.id ? 'true' : 'false',
            'data-kind': kind,
            title: t(PLAN_KIND_KEYS[kind] || 'planKindOther'),
            onClick: () => choosePlanNode(item.id),
          },
            h('span', { className: 'zyr-plan-tree-dot', 'aria-hidden': true }),
            h('span', { className: 'zyr-plan-tree-id' }, item.node.id),
            h('span', { className: 'zyr-plan-tree-title' }, item.node.title || item.node.id),
          ),
        )
      })

      const planView = view !== 'plan' ? null
        : (planPhase === 'loading' || planPhase === 'idle')
          ? h('div', { className: 'zyr-state' }, t('planLoading'))
          : planPhase === 'error'
            ? retryBox(t, t('planFailed', { error: planError }), refreshAll)
            : planPhase === 'empty'
              ? h('div', { className: 'zyr-state' }, t('planEmpty'))
              : h('div', { className: 'zyr-plan', 'data-mobile-pane': planMobilePane },
                h('div', { className: 'zyr-plan-toolbar' },
                  h('input', {
                    type: 'search',
                    className: 'zyr-plan-search',
                    value: planQuery,
                    placeholder: t('planSearch'),
                    'aria-label': t('planSearch'),
                    onChange: (event) => setPlanQuery(event.target.value),
                  }),
                  h('div', {
                    className: 'zyr-plan-filters',
                    role: 'group',
                    'aria-label': t('planFilter'),
                  }, planKindOptions.map((kind) => {
                    const label = kind === 'all'
                      ? t('planFilterAll')
                      : t(PLAN_KIND_KEYS[kind] || 'planKindOther')
                    const kindKey = kind === 'all' ? null : planKindOf(kind)
                    const color = kindKey ? (planKindColors[kindKey] || DEFAULT_PLAN_KIND_COLORS[kindKey]) : ''
                    return h('button', {
                      key: kind,
                      type: 'button',
                      className: 'zyr-plan-filter',
                      'data-on': planFilter === kind ? 'true' : 'false',
                      'data-kind': kindKey || undefined,
                      'aria-pressed': planFilter === kind ? 'true' : 'false',
                      style: kindKey ? {
                        '--zyr-kind-color': color,
                        '--zyr-kind-ink': planKindInk(color),
                      } : undefined,
                      title: kindKey ? label + ' · ' + color : undefined,
                      onClick: () => setPlanFilter(kind),
                    }, label)
                  })),
                  h('span', { className: 'zyr-plan-meta' }, t('planMeta', {
                    nodes: Object.keys(planNodes).length,
                    logs: (planTree && planTree.logCount) || 0,
                  })),
                  h('button', {
                    type: 'button',
                    className: 'zyr-btn zyr-btn-sm zyr-btn-outline zyr-plan-colorsbtn',
                    title: t('planColorsTitle'),
                    'aria-haspopup': 'dialog',
                    'aria-expanded': planColorOpen ? 'true' : 'false',
                    onClick: () => setPlanColorOpen(true),
                  }, t('planColors')),
                ),
                h('div', { className: 'zyr-plan-body' },
                  h('div', { className: 'zyr-plan-tree' },
                    planItems.length === 0
                      ? h('div', { className: 'zyr-empty' }, t('planNoMatches'))
                      : null,
                    planTreeRows,
                  ),
                  h('button', {
                    type: 'button',
                    className: 'zyr-plan-back',
                    onClick: () => setPlanMobilePane('list'),
                  }, '← ' + t('planBackToTree')),
                  planDetail,
                ),
              )

      const shownState = centerView || (view === 'plan' ? planView : docState)

      const notifyButtonLabel = notifyTarget === NOTIFY_NONE
        ? t('notifyNone')
        : notifyTarget
          ? (selectedNotifyRow ? selectedNotifyRow.title : notifyTarget)
          : currentSessionId
            ? t('notifyAuto', { title: currentSessionTitle || currentSessionId })
            : t('notifyAutoNone')

      const addDocIssues = addDocPreflight && Array.isArray(addDocPreflight.errors) ? addDocPreflight.errors : []
      const addDocWarnings = addDocPreflight && Array.isArray(addDocPreflight.warnings) ? addDocPreflight.warnings : []
      const manageIssues = managePreflight && Array.isArray(managePreflight.errors) ? managePreflight.errors : []
      const manageWarnings = managePreflight && Array.isArray(managePreflight.warnings) ? managePreflight.warnings : []
      const manageBusy = managePhase !== 'idle'
      const addIssueText = (code) => t('addIssue_' + String(code).replace(/-/g, '_'))
      const addWarningText = (preflight, code) => t('addWarn_' + String(code).replace(/-/g, '_'), {
        count: code === 'scripts-ignored' ? preflight.scriptCount : preflight.inlineHandlerCount,
      })
      const addDocDialog = addDocOpen ? h('div', {
        className: 'zyr-modal-backdrop',
        onClick: (event) => { if (event.target === event.currentTarget) closeAddDocument() },
      },
        h('div', {
          className: 'zyr-modal',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': t('addDocumentTitle'),
          'aria-busy': addDocPhase === 'checking' || addDocPhase === 'saving' ? 'true' : 'false',
        },
          h('div', { className: 'zyr-modal-head' },
            h('div', null,
              h('h2', { className: 'zyr-modal-title' }, t('addDocumentTitle')),
              h('p', { className: 'zyr-adddoc-hint' }, t('addDocumentHint')),
            ),
            h('button', {
              type: 'button',
              className: 'zyr-iconbtn',
              'aria-label': t('close'),
              title: t('close'),
              disabled: addDocPhase === 'checking' || addDocPhase === 'saving',
              onClick: closeAddDocument,
            }, '×'),
          ),
          h('div', { className: 'zyr-modal-body' },
            h('label', { className: 'zyr-adddoc-field' },
              h('span', { className: 'zyr-adddoc-label' }, t('addDocProject')),
              h('select', {
                className: 'zyr-select zyr-adddoc-select',
                value: addDocProjectId,
                disabled: addDocPhase === 'checking' || addDocPhase === 'saving',
                'aria-label': t('addDocProject'),
                onChange: (event) => { setAddDocProjectId(event.target.value); resetAddDocumentCheck() },
              }, projects.map((project) => h('option', { key: project.id, value: project.id },
                (project.label || project.id) + ' · ' + (project.docs || []).length + ' docs'))),
            ),
            h('div', { className: 'zyr-adddoc-field' },
              h('span', { className: 'zyr-adddoc-label' }, t('addDocProjectFilesTitle')),
              h('p', { className: 'zyr-adddoc-small' }, t('addDocProjectFilesHint')),
              addDocProjectFilesError
                ? h('div', { className: 'zyr-error' },
                  t('addDocProjectFilesFailed', { error: addDocProjectFilesError }))
                : null,
              addDocProjectFilesLoading
                ? h('p', { className: 'zyr-adddoc-small' }, t('addDocProjectFilesLoading'))
                : addDocProjectFiles.length === 0
                  ? h('p', { className: 'zyr-adddoc-small' }, t('addDocProjectFilesEmpty'))
                  : h('div', { className: 'zyr-adddoc-filelist' },
                    addDocProjectFiles.map((file) => h('button', {
                      key: file.path,
                      type: 'button',
                      className: 'zyr-adddoc-fileitem',
                      'data-on': addDocProjectFilePath === file.path ? 'true' : 'false',
                      'aria-pressed': addDocProjectFilePath === file.path ? 'true' : 'false',
                      disabled: addDocPhase === 'checking' || addDocPhase === 'saving' || addDocProjectFileLoading,
                      onClick: () => loadAddDocProjectFile(file.path),
                    },
                      h('span', { className: 'zyr-adddoc-filepath' }, file.path),
                      h('span', { className: 'zyr-adddoc-filesize' },
                        Math.max(1, Math.round((Number(file.bytes) || 0) / 1024)) + ' KiB'),
                    )),
                  ),
              h('div', { className: 'zyr-adddoc-pathrow' },
                h('input', {
                  type: 'text',
                  className: 'zyr-adddoc-input',
                  value: addDocProjectFilePath,
                  placeholder: 'docs/…html',
                  'aria-label': t('addDocProjectPathLabel'),
                  disabled: addDocPhase === 'checking' || addDocPhase === 'saving' || addDocProjectFileLoading,
                  onChange: (event) => {
                    setAddDocProjectFilePath(event.target.value)
                    setAddDocProjectFilesError('')
                    setAddDocError('')
                  },
                }),
                h('button', {
                  type: 'button',
                  className: 'zyr-btn zyr-btn-outline',
                  disabled: addDocPhase === 'checking' || addDocPhase === 'saving'
                    || addDocProjectFileLoading || !addDocProjectFilePath.trim(),
                  onClick: () => loadAddDocProjectFile(addDocProjectFilePath),
                }, addDocProjectFileLoading ? t('loading') : t('addDocProjectLoad')),
              ),
            ),
            h('label', { className: 'zyr-adddoc-field' },
              h('span', { className: 'zyr-adddoc-label' }, t('addDocFile')),
              h('input', {
                type: 'file',
                className: 'zyr-adddoc-file',
                accept: '.html,.htm,text/html',
                disabled: addDocPhase === 'checking' || addDocPhase === 'saving',
                onChange: loadAddDocumentFile,
              }),
            ),
            h('p', { className: 'zyr-adddoc-small' },
              addDocFileName ? t('addDocLoaded', { name: addDocFileName }) : t('addDocFileHint')),
            h('label', { className: 'zyr-adddoc-field' },
              h('span', { className: 'zyr-adddoc-label' }, t('addDocSlug')),
              h('input', {
                type: 'text',
                className: 'zyr-adddoc-input',
                value: addDocSlug,
                disabled: addDocPhase === 'checking' || addDocPhase === 'saving',
                autoCapitalize: 'none',
                spellCheck: false,
                placeholder: 'ui-data-foundation',
                onChange: (event) => { setAddDocSlug(event.target.value); resetAddDocumentCheck() },
              }),
            ),
            h('p', { className: 'zyr-adddoc-small' }, t('addDocSlugHint')),
            h('label', { className: 'zyr-adddoc-field' },
              h('span', { className: 'zyr-adddoc-label' }, t('addDocHtml')),
              h('textarea', {
                className: 'zyr-textarea zyr-adddoc-html',
                value: addDocHtml,
                disabled: addDocPhase === 'checking' || addDocPhase === 'saving',
                placeholder: t('addDocHtmlPlaceholder'),
                spellCheck: false,
                onChange: (event) => { setAddDocHtml(event.target.value); resetAddDocumentCheck() },
              }),
            ),
            h('p', { className: 'zyr-adddoc-small' }, t('addDocHtmlHint')),
            addDocError ? h('div', { className: 'zyr-error', role: 'alert' }, addDocError) : null,
            addDocPreflight ? h('div', {
              className: 'zyr-adddoc-preflight',
              'data-valid': addDocPreflight.valid === true ? 'true' : 'false',
            },
              h('strong', null, t('addDocPreflightTitle')),
              addDocPreflight.valid === true
                ? h('div', { className: 'zyr-adddoc-ok' }, t('addDocReady', {
                  title: addDocPreflight.title,
                  chars: addDocPreflight.textChars,
                }))
                : h('div', { className: 'zyr-error' }, t('addDocFixFirst')),
              addDocIssues.length > 0
                ? h('ul', { className: 'zyr-adddoc-list' },
                  addDocIssues.map((code) => h('li', { key: code }, addIssueText(code))))
                : null,
              addDocWarnings.length > 0
                ? h('div', null,
                  h('strong', null, t('addDocWarnings')),
                  h('ul', { className: 'zyr-adddoc-list' },
                    addDocWarnings.map((code) => h('li', { key: code }, addWarningText(addDocPreflight, code)))),
                )
                : null,
              h('p', { className: 'zyr-adddoc-small' }, t('addDocCounts', {
                scripts: addDocPreflight.scriptCount,
                handlers: addDocPreflight.inlineHandlerCount,
              })),
            ) : null,
          ),
          h('div', { className: 'zyr-modal-foot' },
            h('button', {
              type: 'button',
              className: 'zyr-btn zyr-btn-outline',
              disabled: addDocPhase === 'checking' || addDocPhase === 'saving',
              onClick: closeAddDocument,
            }, t('cancel')),
            h('button', {
              type: 'button',
              className: 'zyr-btn zyr-btn-outline',
              disabled: addDocPhase === 'checking' || addDocPhase === 'saving'
                || !addDocProjectId || !addDocSlug.trim() || !addDocHtml.trim(),
              onClick: preflightAddDocument,
            }, addDocPhase === 'checking' ? t('addDocChecking') : t('addDocCheck')),
            h('button', {
              type: 'button',
              className: 'zyr-btn zyr-btn-primary',
              disabled: addDocPhase === 'checking' || addDocPhase === 'saving'
                || !addDocPreflight || addDocPreflight.valid !== true,
              onClick: confirmAddDocument,
            }, addDocPhase === 'saving' ? t('addDocSaving') : t('addDocSave')),
          ),
        ),
      ) : null

      const manageDialog = manageOpen ? h('div', {
        className: 'zyr-modal-backdrop',
        onClick: (event) => { if (event.target === event.currentTarget) closeManageDocument() },
      },
        h('div', {
          className: 'zyr-modal',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': t('manageTitle'),
          'aria-busy': manageBusy ? 'true' : 'false',
        },
          h('div', { className: 'zyr-modal-head' },
            h('div', null,
              h('h2', { className: 'zyr-modal-title' }, t('manageTitle')),
              h('p', { className: 'zyr-adddoc-hint' }, t('manageHint')),
              h('p', { className: 'zyr-adddoc-small' }, slug),
            ),
            h('button', {
              type: 'button',
              className: 'zyr-iconbtn',
              'aria-label': t('close'),
              title: t('close'),
              disabled: manageBusy,
              onClick: closeManageDocument,
            }, '×'),
          ),
          h('div', { className: 'zyr-modal-body' },
            manageError ? h('div', { className: 'zyr-error', role: 'alert' }, manageError) : null,
            h('div', { className: 'zyr-manage-section' },
              h('h3', { className: 'zyr-manage-title' }, t('manageRenameTitle')),
              h('label', { className: 'zyr-adddoc-field' },
                h('span', { className: 'zyr-adddoc-label' }, t('manageRenameLabel')),
                h('input', {
                  type: 'text',
                  className: 'zyr-adddoc-input',
                  value: manageRenameSlug,
                  disabled: manageBusy,
                  autoCapitalize: 'none',
                  spellCheck: false,
                  onChange: (event) => {
                    setManageRenameSlug(event.target.value)
                    setManageDeleteArmed(false)
                  },
                }),
              ),
              h('p', { className: 'zyr-adddoc-small' }, t('manageRenameHint')),
              h('div', { className: 'zyr-manage-actions' },
                h('button', {
                  type: 'button',
                  className: 'zyr-btn zyr-btn-outline',
                  disabled: manageBusy || !manageRenameSlug.trim() || manageRenameSlug.trim() === slug,
                  onClick: renameManagedDocument,
                }, managePhase === 'renaming' ? t('manageRenaming') : t('manageRenameAction')),
              ),
            ),
            h('div', { className: 'zyr-manage-section' },
              h('h3', { className: 'zyr-manage-title' }, t('manageReplaceTitle')),
              h('label', { className: 'zyr-adddoc-field' },
                h('span', { className: 'zyr-adddoc-label' }, t('manageReplaceFile')),
                h('input', {
                  type: 'file',
                  className: 'zyr-adddoc-file',
                  accept: '.html,.htm,text/html',
                  disabled: manageBusy,
                  onChange: loadManageFile,
                }),
              ),
              manageFileName ? h('p', { className: 'zyr-adddoc-small' }, t('addDocLoaded', { name: manageFileName })) : null,
              h('label', { className: 'zyr-adddoc-field' },
                h('span', { className: 'zyr-adddoc-label' }, t('manageReplaceLabel')),
                h('textarea', {
                  className: 'zyr-textarea zyr-adddoc-html',
                  value: manageHtml,
                  disabled: manageBusy,
                  placeholder: t('addDocHtmlPlaceholder'),
                  spellCheck: false,
                  onChange: (event) => { setManageHtml(event.target.value); resetManageCheck() },
                }),
              ),
              h('p', { className: 'zyr-adddoc-small' }, t('manageReplaceHint')),
              managePreflight ? h('div', {
                className: 'zyr-adddoc-preflight',
                'data-valid': managePreflight.valid === true ? 'true' : 'false',
              },
                h('strong', null, t('addDocPreflightTitle')),
                managePreflight.valid === true
                  ? h('div', { className: 'zyr-adddoc-ok' }, t('managePreflightReady', {
                    title: managePreflight.title,
                    chars: managePreflight.textChars,
                  }))
                  : h('div', { className: 'zyr-error' }, t('addDocFixFirst')),
                manageIssues.length > 0
                  ? h('ul', { className: 'zyr-adddoc-list' },
                    manageIssues.map((code) => h('li', { key: code }, addIssueText(code))))
                  : null,
                manageWarnings.length > 0
                  ? h('div', null,
                    h('strong', null, t('addDocWarnings')),
                    h('ul', { className: 'zyr-adddoc-list' },
                      manageWarnings.map((code) => h('li', { key: code }, addWarningText(managePreflight, code)))),
                  )
                  : null,
                h('p', { className: 'zyr-adddoc-small' }, t('addDocCounts', {
                  scripts: managePreflight.scriptCount,
                  handlers: managePreflight.inlineHandlerCount,
                })),
              ) : null,
              h('div', { className: 'zyr-manage-actions' },
                h('button', {
                  type: 'button',
                  className: 'zyr-btn zyr-btn-outline',
                  disabled: manageBusy || !manageHtml.trim(),
                  onClick: preflightManageReplace,
                }, managePhase === 'checking' ? t('addDocChecking') : t('manageReplaceCheck')),
                h('button', {
                  type: 'button',
                  className: 'zyr-btn zyr-btn-primary',
                  disabled: manageBusy || !managePreflight || managePreflight.valid !== true,
                  onClick: replaceManagedDocument,
                }, managePhase === 'replacing' ? t('manageReplacing') : t('manageReplaceAction')),
              ),
            ),
            h('div', { className: 'zyr-manage-section' },
              h('h3', { className: 'zyr-manage-title' }, t('manageDeleteTitle')),
              h('p', { className: 'zyr-adddoc-small' }, t('manageDeleteWarn')),
              h('div', { className: 'zyr-manage-actions' },
                h('button', {
                  type: 'button',
                  className: 'zyr-btn zyr-btn-danger zyr-btn-outline' + (manageDeleteArmed ? ' zyr-manage-armed' : ''),
                  disabled: manageBusy,
                  onClick: deleteManagedDocument,
                }, managePhase === 'deleting'
                  ? t('manageDeleting')
                  : manageDeleteArmed
                    ? t('manageDeleteConfirm', { slug, notes: notes.length })
                    : t('manageDeleteAction')),
              ),
            ),
          ),
          h('div', { className: 'zyr-modal-foot' },
            h('button', {
              type: 'button',
              className: 'zyr-btn zyr-btn-outline',
              disabled: manageBusy,
              onClick: closeManageDocument,
            }, t('cancel')),
          ),
        ),
      ) : null

      const docPickerDialog = docPickerOpen ? h('div', {
        className: 'zyr-modal-backdrop',
        onClick: (event) => { if (event.target === event.currentTarget) setDocPickerOpen(false) },
      },
        h('div', {
          className: 'zyr-modal zyr-docpicker',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': t('docPickerTitle'),
        },
          h('div', { className: 'zyr-modal-head' },
            h('div', null,
              h('h2', { className: 'zyr-modal-title' }, t('docPickerTitle')),
              h('p', { className: 'zyr-adddoc-hint' }, t('docPickerHint', {
                project: activeProject ? (activeProject.label || activeProject.id) : '',
              })),
            ),
            h('button', {
              type: 'button',
              className: 'zyr-iconbtn',
              'aria-label': t('close'),
              title: t('close'),
              onClick: () => setDocPickerOpen(false),
            }, '×'),
          ),
          h('div', { className: 'zyr-modal-body zyr-docpicker-body' },
            docs.length === 0
              ? h('div', { className: 'zyr-empty' }, t('noDocs'))
              : h('div', { className: 'zyr-docpicker-list' }, docs.map((row) => h('button', {
                key: row.slug,
                type: 'button',
                className: 'zyr-docpicker-item',
                'data-on': row.slug === slug ? 'true' : 'false',
                'aria-current': row.slug === slug ? 'true' : undefined,
                onClick: () => { chooseSlug(row.slug); setDocPickerOpen(false) },
              },
                h('span', { className: 'zyr-docpicker-main' },
                  h('span', { className: 'zyr-docpicker-title' }, row.title || row.slug),
                  h('span', { className: 'zyr-docpicker-meta' },
                    row.slug + ' · ' + t('docPickerCounts', {
                      open: Number(row.open) || 0,
                      notes: Number(row.notes) || 0,
                    })),
                ),
                row.slug === slug
                  ? h('span', { className: 'zyr-docpicker-current' }, t('docPickerCurrent'))
                  : null,
              ))),
          ),
        ),
      ) : null

      const planColorDialog = planColorOpen ? h('div', {
        className: 'zyr-modal-backdrop',
        onClick: (event) => { if (event.target === event.currentTarget) setPlanColorOpen(false) },
      },
        h('div', {
          className: 'zyr-modal zyr-plan-colors',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': t('planColorsTitle'),
        },
          h('div', { className: 'zyr-modal-head' },
            h('div', null,
              h('h2', { className: 'zyr-modal-title' }, t('planColorsTitle')),
              h('p', { className: 'zyr-adddoc-hint' }, t('planColorsHint')),
            ),
            h('button', {
              type: 'button',
              className: 'zyr-iconbtn',
              'aria-label': t('close'),
              title: t('close'),
              onClick: () => setPlanColorOpen(false),
            }, '×'),
          ),
          h('div', { className: 'zyr-modal-body' },
            h('div', { className: 'zyr-plan-color-list' }, PLAN_KIND_ORDER.map((kind) => {
              const color = planKindColors[kind] || DEFAULT_PLAN_KIND_COLORS[kind]
              const label = t(PLAN_KIND_KEYS[kind] || 'planKindOther')
              return h('label', { key: kind, className: 'zyr-plan-color-row' },
                h('span', { className: 'zyr-plan-color-name' },
                  h('span', { className: 'zyr-plan-tree-dot', style: { background: color }, 'aria-hidden': true }),
                  label,
                ),
                h('code', { className: 'zyr-plan-color-code' }, color),
                h('input', {
                  type: 'color',
                  className: 'zyr-plan-color-input',
                  value: color,
                  'aria-label': t('planColorAria', { kind: label }),
                  onChange: (event) => updatePlanKindColor(kind, event.target.value),
                }),
              )
            })),
          ),
          h('div', { className: 'zyr-modal-foot' },
            h('button', {
              type: 'button',
              className: 'zyr-btn zyr-btn-outline',
              onClick: resetPlanKindColors,
            }, t('planColorsReset')),
            h('button', {
              type: 'button',
              className: 'zyr-btn zyr-btn-outline',
              onClick: () => setPlanColorOpen(false),
            }, t('close')),
          ),
        ),
      ) : null

      const planEditDialog = planEditOpen ? h('div', {
        className: 'zyr-modal-backdrop',
        onClick: (event) => { if (event.target === event.currentTarget) closePlanEdit() },
      },
        h('div', {
          className: 'zyr-modal zyr-plan-edit',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': t('planEditTitle'),
          'aria-busy': planEditBusy ? 'true' : 'false',
        },
          h('div', { className: 'zyr-modal-head' },
            h('div', null,
              h('h2', { className: 'zyr-modal-title' }, t('planEditTitle')),
              h('p', { className: 'zyr-adddoc-hint' }, t('planEditHint')),
              h('p', { className: 'zyr-adddoc-small' }, planNodeId),
            ),
            h('button', {
              type: 'button',
              className: 'zyr-iconbtn',
              'aria-label': t('close'),
              title: t('close'),
              disabled: planEditBusy,
              onClick: closePlanEdit,
            }, '×'),
          ),
          h('div', { className: 'zyr-modal-body' },
            planEditError
              ? h('div', { className: 'zyr-error', role: 'alert' }, planEditError)
              : null,
            h('label', { className: 'zyr-plan-edit-field' },
              h('span', { className: 'zyr-plan-edit-label' }, t('planEditState')),
              h('select', {
                className: 'zyr-select',
                value: planEditState,
                disabled: planEditBusy,
                onChange: (event) => setPlanEditState(event.target.value),
              }, PLAN_KIND_ORDER.map((kind) => h('option', { key: kind, value: kind },
                t(PLAN_KIND_KEYS[kind] || 'planKindOther')))),
            ),
            h('label', { className: 'zyr-plan-edit-field' },
              h('span', { className: 'zyr-plan-edit-label' }, t('planEditStatus')),
              h('input', {
                type: 'text',
                className: 'zyr-plan-edit-input',
                value: planEditStatus,
                maxLength: 500,
                disabled: planEditBusy,
                onChange: (event) => setPlanEditStatus(event.target.value),
              }),
            ),
            h('label', { className: 'zyr-plan-edit-field' },
              h('span', { className: 'zyr-plan-edit-label' }, t('planEditCleanup')),
              h('select', {
                className: 'zyr-select',
                value: planEditCleanup,
                disabled: planEditBusy,
                onChange: (event) => setPlanEditCleanup(event.target.value),
              },
                h('option', { value: 'done' }, t('planCleanupDone')),
                h('option', { value: 'pending' }, t('planCleanupPending')),
              ),
            ),
            h('label', { className: 'zyr-plan-edit-field' },
              h('span', { className: 'zyr-plan-edit-label' }, t('planEditReviewed')),
              h('input', {
                type: 'date',
                className: 'zyr-plan-edit-input',
                value: planEditReviewed,
                disabled: planEditBusy,
                onChange: (event) => setPlanEditReviewed(event.target.value),
              }),
            ),
          ),
          h('div', { className: 'zyr-modal-foot' },
            h('button', {
              type: 'button',
              className: 'zyr-btn zyr-btn-outline',
              disabled: planEditBusy,
              onClick: closePlanEdit,
            }, t('cancel')),
            h('button', {
              type: 'button',
              className: 'zyr-btn zyr-btn-primary',
              disabled: planEditBusy || !planEditState || planEditStatus.trim() === '' || !planEditReviewed,
              onClick: savePlanEdit,
            }, planEditBusy ? t('planSaving') : t('planSave')),
          ),
        ),
      ) : null

      const serversDialog = serversOpen ? h('div', {
        className: 'zyr-modal-backdrop',
        onClick: (event) => { if (event.target === event.currentTarget) closeServers() },
      },
        h('div', {
          className: 'zyr-modal zyr-servers-dialog',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': t('serversTitle'),
          'aria-busy': serversLoading || serversBusyCount > 0 ? 'true' : 'false',
        },
          h('div', { className: 'zyr-modal-head' },
            h('div', null,
              h('h2', { className: 'zyr-modal-title' }, t('serversTitle')),
              h('p', { className: 'zyr-adddoc-hint' }, t('serversHint')),
            ),
            h('button', {
              type: 'button',
              className: 'zyr-iconbtn',
              'aria-label': t('close'),
              title: t('close'),
              disabled: serversBusyCount > 0,
              onClick: closeServers,
            }, '×'),
          ),
          h('div', { className: 'zyr-modal-body' },
            serversActionError
              ? h('div', { className: 'zyr-error', role: 'alert' }, serversActionError)
              : null,
            serversError
              ? h('div', { className: 'zyr-error', role: 'alert' }, t('serverStatusFailed', { error: serversError }))
              : null,
            serversLoading && servers.length === 0
              ? h('div', { className: 'zyr-empty' }, t('loading'))
              : null,
            !serversLoading && servers.length === 0 && !serversError
              ? h('div', { className: 'zyr-empty' }, t('noServers'))
              : null,
            servers.length > 0
              ? h('div', { className: 'zyr-servers-list' }, servers.map((server) => {
                const busy = serversBusy[server.projectId] || ''
                const label = server.label || server.projectId
                const running = server.state === 'running'
                const showStop = running || (server.state === 'error' && server.stoppable)
                const stateLabel = running
                  ? t('serverRunning')
                  : server.state === 'stopped' ? t('serverStopped') : t('serverError')
                const stopTitle = !server.stoppable ? t('serverStopUnavailable') : t('serverStop')
                const startTitle = server.startable
                  ? t('serverStart')
                  : (server.startError === 'server-script-not-found' || server.startError === 'server-config-invalid')
                    ? t('serverStartUnavailable')
                    : t('serverStartBlocked')
                return h('div', { key: server.projectId, className: 'zyr-server-card' },
                  h('div', { className: 'zyr-server-info' },
                    h('div', { className: 'zyr-server-name' }, label),
                    h('div', { className: 'zyr-server-meta' },
                      server.url + (server.pid ? ' · PID ' + server.pid : '')),
                    server.detail
                      ? h('div', { className: 'zyr-server-detail' }, server.detail)
                      : null,
                    !server.startable && server.startError
                      ? h('div', { className: 'zyr-server-detail' }, t('serverStartUnavailable'))
                      : null,
                  ),
                  h('div', { className: 'zyr-server-actions' },
                    h('span', { className: 'zyr-serverstate', 'data-state': server.state },
                      h('span', { className: 'zyr-serverdot', 'data-state': server.state, 'aria-hidden': true }),
                      stateLabel,
                    ),
                    showStop
                      ? h('button', {
                        type: 'button',
                        className: 'zyr-btn zyr-btn-outline zyr-btn-sm',
                        disabled: busy !== '' || !server.stoppable,
                        title: stopTitle,
                        'aria-label': t('serverStop') + ' ' + label,
                        onClick: () => runServerAction(server.projectId, 'stop'),
                      }, busy === 'stop' ? t('serverStopping') : t('serverStop'))
                      : h('button', {
                        type: 'button',
                        className: 'zyr-btn zyr-btn-outline zyr-btn-sm',
                        disabled: busy !== '' || !server.startable,
                        title: startTitle,
                        'aria-label': t('serverStart') + ' ' + label,
                        onClick: () => runServerAction(server.projectId, 'start'),
                      }, busy === 'start' ? t('serverStarting') : t('serverStart')),
                  ),
                )
              }))
              : null,
          ),
          h('div', { className: 'zyr-modal-foot' },
            h('button', {
              type: 'button',
              className: 'zyr-btn zyr-btn-outline',
              disabled: serversLoading,
              onClick: () => {
                setServersEpoch((value) => value + 1)
                setProjectsEpoch((value) => value + 1)
              },
            }, t('refresh')),
            h('button', {
              type: 'button',
              className: 'zyr-btn zyr-btn-outline',
              disabled: serversBusyCount > 0,
              onClick: closeServers,
            }, t('close')),
          ),
        ),
      ) : null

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
                activeProject ? (activeProject.label || activeProject.id) + ' · review' : 'review · all projects'),
              h('h1', { className: 'zyr-title' }, t('title')),
              h('p', { className: 'zyr-subtitle' }, view === 'plan' ? t('planSubtitle') : t('subtitle')),
              h('div', { className: 'zyr-viewtabs', role: 'group', 'aria-label': t('viewSwitch') },
                h('button', {
                  type: 'button',
                  className: 'zyr-viewtab',
                  'data-on': view === 'docs' ? 'true' : 'false',
                  'aria-pressed': view === 'docs' ? 'true' : 'false',
                  onClick: () => switchView('docs'),
                }, t('viewDocs')),
                h('button', {
                  type: 'button',
                  className: 'zyr-viewtab',
                  'data-on': view === 'plan' ? 'true' : 'false',
                  'aria-pressed': view === 'plan' ? 'true' : 'false',
                  onClick: () => {
                    if (view === 'plan') setPlanMobilePane('list')
                    else switchView('plan')
                  },
                }, t('viewPlan')),
              ),
              h('button', {
                type: 'button',
                className: 'zyr-btn zyr-btn-sm zyr-serverbtn',
                'aria-haspopup': 'dialog',
                'aria-expanded': serversOpen ? 'true' : 'false',
                'aria-label': t('serversTitle'),
                title: t('serversTitle'),
                onClick: openServers,
              },
                h('span', { className: 'zyr-serverdot', 'data-state': serverDotState, 'aria-hidden': true }),
                servers.length > 0
                  ? t('serversCount', { up: serversRunning, total: servers.length })
                  : t('servers'),
              ),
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
              view === 'docs' ? h(React.Fragment, null,
              h('div', { className: 'zyr-field' },
                h('span', { className: 'zyr-field-label' }, t('docSelect')),
                h('button', {
                  type: 'button',
                  className: 'zyr-docbutton',
                  'aria-haspopup': 'dialog',
                  'aria-expanded': docPickerOpen ? 'true' : 'false',
                  'aria-label': t('docSelect'),
                  title: currentRow ? (currentRow.title || currentRow.slug) + ' · ' + currentRow.slug : t('docSelect'),
                  disabled: docs.length === 0,
                  onClick: () => setDocPickerOpen(true),
                },
                  h('span', { className: 'zyr-docbutton-label' },
                    currentRow
                      ? (currentRow.title || currentRow.slug) + ' · ' + currentRow.slug
                      : (docsLoading ? t('loading') : (slug || t('docSelect')))),
                  h('span', { className: 'zyr-notify-chevron', 'aria-hidden': true }, '▾'),
                ),
              ),
              h('button', {
                type: 'button',
                className: 'zyr-btn zyr-btn-outline',
                disabled: docsLoading,
                onClick: refreshAll,
              }, t('refresh')),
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
              ) : null,
              view === 'docs' ? h('button', {
                type: 'button',
                className: 'zyr-btn zyr-btn-outline',
                disabled: projectsLoading || projects.length === 0,
                onClick: openAddDocument,
              }, t('addDocument')) : null,
              view === 'docs' ? h('button', {
                type: 'button',
                className: 'zyr-btn zyr-btn-outline',
                disabled: !slug || docsLoading,
                onClick: openManageDocument,
              }, t('manageDocument')) : null,
            ),
          ),
        ),
        shownState,
        docPickerDialog,
        addDocDialog,
        manageDialog,
        planColorDialog,
        planEditDialog,
        serversDialog,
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
