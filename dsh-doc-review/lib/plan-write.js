/**
 * Host bridge to the guarded Python plan writer.
 *
 * The writer lives in each project's `tools/plan-tree/write.py` next to
 * `gen.py`; it owns the front-matter validation, the filesystem lock, the etag
 * check, atomic node writes and generator rollback. This module only forwards
 * one JSON request and maps the JSON response to a Host error.
 */

import { spawn } from 'node:child_process'
import { access } from 'node:fs/promises'
import path from 'node:path'

export const PLAN_EDIT_FIELDS = ['state', 'status', 'cleanup', 'reviewed']
const PLAN_WRITE_TIMEOUT_MS = 30000
const OUTPUT_LIMIT = 64 * 1024

function planWriteError(code, httpStatus, detail, extra = {}) {
  const error = new Error(detail || code)
  error.code = code
  error.httpStatus = httpStatus
  error.detail = detail || code
  Object.assign(error, extra)
  return error
}

export function sanitizePlanPatch(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw planWriteError('invalid-plan-patch', 400, 'patch must be an object')
  }
  const patch = {}
  for (const [key, value] of Object.entries(raw)) {
    if (!PLAN_EDIT_FIELDS.includes(key)) {
      throw planWriteError(
        'invalid-plan-patch',
        400,
        'only ' + PLAN_EDIT_FIELDS.join(', ') + ' may be changed; got: ' + key,
      )
    }
    if (typeof value !== 'string') {
      throw planWriteError('invalid-plan-patch', 400, key + ' must be a string')
    }
    patch[key] = value.trim()
  }
  if (Object.keys(patch).length === 0) {
    throw planWriteError('invalid-plan-patch', 400, 'patch must contain at least one field')
  }
  return patch
}

function writerScript(project) {
  return path.join(project.repoRoot, 'tools', 'plan-tree', 'write.py')
}

function pythonFor(project) {
  return project.server && typeof project.server.python === 'string' && project.server.python.trim() !== ''
    ? project.server.python.trim()
    : 'python3'
}

/**
 * @param {{id: string, repoRoot: string, server?: {python?: string}}} project
 * @param {{action: 'update'|'regenerate', nodeId?: string, etag?: string, patch?: Record<string, string>}} request
 * @param {{script?: string, python?: string, timeoutMs?: number}} [options]
 */
export function runPlanWriter(project, request, options = {}) {
  return new Promise((resolve, reject) => {
    const script = options.script || writerScript(project)
    const python = options.python || pythonFor(project)
    const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : PLAN_WRITE_TIMEOUT_MS
    let settled = false
    let stdout = ''
    let stderr = ''
    let child = null
    const fail = (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(error)
    }
    const timer = setTimeout(() => {
      if (child) {
        try { child.kill('SIGKILL') } catch { /* already gone */ }
      }
      fail(planWriteError('plan-write-timeout', 504, 'plan writer did not finish within ' + timeoutMs + 'ms'))
    }, timeoutMs)

    access(script).then(() => {
      try {
        child = spawn(python, ['-B', script], {
          cwd: project.repoRoot,
          env: { ...process.env, PYTHONUNBUFFERED: '1' },
          stdio: ['pipe', 'pipe', 'pipe'],
        })
      } catch (error) {
        fail(planWriteError('plan-write-failed', 502, String((error && error.message) || error)))
        return
      }
      child.stdout.on('data', (chunk) => {
        if (stdout.length < OUTPUT_LIMIT) stdout += String(chunk)
      })
      child.stderr.on('data', (chunk) => {
        if (stderr.length < OUTPUT_LIMIT) stderr += String(chunk)
      })
      child.on('error', (error) => {
        fail(planWriteError('plan-write-failed', 502, 'could not start plan writer: ' + String((error && error.message) || error)))
      })
      child.on('close', (code) => {
        if (settled) return
        let data
        try { data = JSON.parse(stdout.trim()) } catch { data = undefined }
        if (!data || typeof data !== 'object') {
          fail(planWriteError(
            'plan-write-failed',
            502,
            'plan writer returned no JSON (exit ' + code + ')'
              + (stderr.trim() ? ': ' + stderr.trim().slice(-1200) : ''),
          ))
          return
        }
        if (data.ok !== true) {
          const error = planWriteError(
            String(data.error || 'plan-write-failed'),
            Number.isInteger(data.httpStatus) ? data.httpStatus : 500,
            String(data.detail || stderr.trim() || data.error || 'plan write failed'),
          )
          if (typeof data.currentEtag === 'string') error.currentEtag = data.currentEtag
          fail(error)
          return
        }
        settled = true
        clearTimeout(timer)
        resolve(data)
      })
      try {
        child.stdin.on('error', () => {
          // The close/error handlers report a writer that exited before reading.
        })
        child.stdin.end(JSON.stringify(request))
      } catch {
        // The error/close handlers report a writer that exited before reading.
      }
    }).catch((error) => {
      fail(planWriteError(
        'plan-write-unavailable',
        409,
        'plan writer not found: ' + script + ' (' + String((error && error.message) || error) + ')',
      ))
    })
  })
}
