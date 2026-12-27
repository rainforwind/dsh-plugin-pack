/**
 * Process control for the standalone review servers the Host proxies to.
 *
 * Each project's review server is an independent Python process. The Host
 * starts it detached so it keeps serving if DSH restarts, and records the PID,
 * log file and endpoint in a per-project state file under the plugin state
 * directory. A later Host (or a manual start outside the plugin) is still
 * recognised: the listener PID is discovered from the port and its command
 * line is checked for the configured server script before it is stopped.
 */

import { spawn } from 'node:child_process'
import { appendFile, mkdir, open, readFile, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const DEFAULT_STATE_DIR = path.join(os.homedir(), '.dsh', 'doc-review-servers')
const PROBE_TIMEOUT_MS = 1500
const START_TIMEOUT_MS = 8000
const STOP_TIMEOUT_MS = 3000
const KILL_TIMEOUT_MS = 1500
const POLL_INTERVAL_MS = 120
const LOG_TAIL_CHARS = 1200

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function controlError(code, httpStatus, detail) {
  const error = new Error(detail || code)
  error.code = code
  error.httpStatus = httpStatus
  error.detail = detail || code
  return error
}

/**
 * Normalize a project's `server` config. `script` defaults to
 * `<repoRoot>/tools/doc_review/server.py`; a relative script resolves against
 * the project root. The review server's `--host`/`--port` always come from the
 * project's `reviewServerUrl`, and `--root` is always the project's repoRoot.
 * @param {unknown} raw
 * @param {string} repoRoot
 * @returns {{script: string, python: string, args: string[]}}
 */
export function normalizeServerSpec(raw, repoRoot) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const root = typeof repoRoot === 'string' && repoRoot.trim() !== '' ? repoRoot.trim() : process.cwd()
  const scriptRaw = typeof source.script === 'string' && source.script.trim() !== ''
    ? source.script.trim()
    : 'tools/doc_review/server.py'
  const script = path.isAbsolute(scriptRaw) ? path.normalize(scriptRaw) : path.resolve(root, scriptRaw)
  const python = typeof source.python === 'string' && source.python.trim() !== ''
    ? source.python.trim()
    : 'python3'
  const args = Array.isArray(source.args)
    ? source.args.filter((arg) => typeof arg === 'string')
    : []
  return { script, python, args }
}

function serverEndpoint(reviewServerUrl) {
  try {
    const parsed = new URL(reviewServerUrl)
    const host = parsed.hostname.replace(/^\[|\]$/g, '')
    if (!host) return { host: null, port: null }
    const port = parsed.port ? Number(parsed.port) : (parsed.protocol === 'https:' ? 443 : 80)
    return { host, port: Number.isInteger(port) && port > 0 ? port : null }
  } catch {
    return { host: null, port: null }
  }
}

function isConnectionRefused(error) {
  const seen = new Set()
  const queue = [error]
  while (queue.length > 0) {
    const current = queue.shift()
    if (!current || typeof current !== 'object' || seen.has(current)) continue
    seen.add(current)
    if (current.code === 'ECONNREFUSED') return true
    if (/ECONNREFUSED/.test(String(current.message || ''))) return true
    if (current.cause) queue.push(current.cause)
    if (Array.isArray(current.errors)) queue.push(...current.errors)
  }
  return false
}

/**
 * Ask the review server's own docs endpoint. `stopped` is returned only for a
 * refused connection; any other failure (timeout, DNS, non-JSON, HTTP error) is
 * `error` so the panel does not present an unreachable host as simply stopped.
 */
async function probeServer(reviewServerUrl) {
  const base = reviewServerUrl.endsWith('/') ? reviewServerUrl : reviewServerUrl + '/'
  let response
  try {
    response = await fetch(new URL('api/reviews', base), {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    })
  } catch (error) {
    if (isConnectionRefused(error)) return { state: 'stopped', detail: '' }
    return { state: 'error', detail: String((error && (error.message || error.code)) || error) }
  }
  let data
  try { data = await response.json() } catch { data = undefined }
  if (response.ok && data && Array.isArray(data.docs)) return { state: 'running', detail: '' }
  const reason = data && (data.error || data.detail)
  return {
    state: 'error',
    detail: 'HTTP ' + response.status + (reason ? ': ' + String(reason) : ''),
  }
}

async function pathExists(file) {
  try { await stat(file); return true } catch { return false }
}

function processAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return !!(error && error.code === 'EPERM')
  }
}

function runCapture(command, args, timeoutMs = 1500) {
  return new Promise((resolve) => {
    let child
    try {
      child = spawn(command, args, { stdio: ['ignore', 'pipe', 'ignore'] })
    } catch {
      resolve({ code: null, stdout: '' })
      return
    }
    let stdout = ''
    let settled = false
    const finish = (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ code, stdout })
    }
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL') } catch { /* already gone */ }
      finish(null)
    }, timeoutMs)
    child.stdout.on('data', (chunk) => {
      if (stdout.length < 64 * 1024) stdout += String(chunk)
    })
    child.on('error', () => finish(null))
    child.on('close', (code) => finish(code))
  })
}

async function processCommand(pid) {
  const result = await runCapture('ps', ['-p', String(pid), '-o', 'command='])
  return result.stdout.trim()
}

/**
 * A discovered process is ours only when its command line names the review
 * server script and the configured port. This keeps Stop from killing an
 * unrelated program that happens to have claimed the port.
 */
function commandMatches(command, spec, port) {
  if (!command) return false
  const portPattern = new RegExp('--port(?:=|\\s+)' + port + '(?:\\s|$)')
  if (!portPattern.test(command)) return false
  if (command.includes('doc_review/server.py')) return true
  if (command.includes(spec.script)) return true
  const scriptDir = path.dirname(spec.script)
  return scriptDir !== '.' && command.includes(path.join(scriptDir, path.basename(spec.script)))
}

function pidFile(stateDir, projectId) {
  return path.join(stateDir, projectId + '.json')
}

function logFile(stateDir, projectId) {
  return path.join(stateDir, 'logs', projectId + '.log')
}

async function readLogTail(file) {
  try {
    const text = await readFile(file, 'utf8')
    return text.slice(-LOG_TAIL_CHARS).trim()
  } catch {
    return ''
  }
}

async function readManagedPid(stateDir, project, endpoint) {
  const file = pidFile(stateDir, project.id)
  let metadata
  try {
    metadata = JSON.parse(await readFile(file, 'utf8'))
  } catch {
    return { file, pid: null }
  }
  const pid = Number(metadata && metadata.pid)
  const valid = Number.isInteger(pid) && pid > 0
    && processAlive(pid)
    && metadata.projectId === project.id
    && metadata.port === endpoint.port
    && metadata.host === endpoint.host
  if (!valid) {
    await rm(file, { force: true })
    return { file, pid: null }
  }
  const command = await processCommand(pid)
  if (command && !commandMatches(command, project.server, endpoint.port)) {
    await rm(file, { force: true })
    return { file, pid: null }
  }
  return { file, pid, metadata }
}

async function discoverListenerPid(project, endpoint) {
  if (!endpoint.port) return null
  const candidates = new Set()
  const lsof = await runCapture('lsof', ['-nP', '-iTCP:' + endpoint.port, '-sTCP:LISTEN', '-t'])
  for (const line of lsof.stdout.split(/\r?\n/)) {
    if (/^\d+$/.test(line.trim())) candidates.add(Number(line.trim()))
  }
  if (candidates.size === 0) {
    const ss = await runCapture('ss', ['-ltnp'])
    for (const line of ss.stdout.split(/\r?\n/)) {
      if (!line.includes(':' + endpoint.port + ' ')) continue
      for (const match of line.matchAll(/pid=(\d+)/g)) candidates.add(Number(match[1]))
    }
  }
  for (const pid of candidates) {
    const command = await processCommand(pid)
    if (commandMatches(command, project.server, endpoint.port)) return pid
  }
  return null
}

async function waitForExit(pid, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (!processAlive(pid)) return true
    await sleep(POLL_INTERVAL_MS)
  }
  return !processAlive(pid)
}

/**
 * @param {{
 *   projects: Array<{id: string, label: string, reviewServerUrl: string, repoRoot: string, server?: {script: string, python: string, args: string[]}}>,
 *   stateDir?: string,
 * }} options
 */
export function createServerController(options) {
  const stateDir = typeof options.stateDir === 'string' && options.stateDir.trim() !== ''
    ? options.stateDir.trim()
    : DEFAULT_STATE_DIR
  const projects = (Array.isArray(options.projects) ? options.projects : []).map((project) => ({
    ...project,
    server: project.server || normalizeServerSpec(undefined, project.repoRoot),
  }))
  const locks = new Map()

  function withLock(projectId, task) {
    const previous = locks.get(projectId) || Promise.resolve()
    const next = previous.catch(() => {}).then(task)
    locks.set(projectId, next)
    return next.finally(() => {
      if (locks.get(projectId) === next) locks.delete(projectId)
    })
  }

  function findProject(projectId) {
    const project = projects.find((entry) => entry.id === projectId)
    if (!project) throw controlError('unknown-project', 404, 'unknown project: ' + projectId)
    return project
  }

  async function computeStatus(project, { discover = false } = {}) {
    const endpoint = serverEndpoint(project.reviewServerUrl)
    const probe = await probeServer(project.reviewServerUrl)
    const managed = await readManagedPid(stateDir, project, endpoint)
    let pid = managed.pid
    const managedFlag = pid !== null
    let state = probe.state
    let detail = probe.state === 'error' ? probe.detail : ''

    if (managedFlag && state !== 'running') {
      state = 'error'
      detail = detail || 'process-alive-not-serving'
    }
    if (state === 'running' && !managedFlag && discover) {
      pid = await discoverListenerPid(project, endpoint)
    }

    const configOk = !!(endpoint.host && endpoint.port)
    const scriptExists = await pathExists(project.server.script)
    const startError = !configOk
      ? 'server-config-invalid'
      : !scriptExists ? 'server-script-not-found' : null
    return {
      projectId: project.id,
      label: project.label,
      url: project.reviewServerUrl,
      host: endpoint.host,
      port: endpoint.port,
      state,
      detail,
      pid,
      managed: managedFlag,
      startable: startError === null && state === 'stopped',
      stoppable: pid !== null,
      startError,
      script: project.server.script,
      log: logFile(stateDir, project.id),
    }
  }

  async function status(projectId) {
    return computeStatus(findProject(projectId), { discover: true })
  }

  async function statusAll() {
    return Promise.all(projects.map((project) => computeStatus(project, { discover: true })))
  }

  async function start(projectId) {
    const project = findProject(projectId)
    return withLock(projectId, async () => {
      const current = await computeStatus(project, { discover: false })
      if (current.state === 'running') return current
      if (current.pid !== null) {
        throw controlError(
          'server-process-exists',
          409,
          'review server process ' + current.pid + ' is already present but not answering; stop it first',
        )
      }
      if (current.startError === 'server-config-invalid') {
        throw controlError('server-config-invalid', 409, 'reviewServerUrl must include a host and port')
      }
      if (current.startError === 'server-script-not-found') {
        throw controlError('server-script-not-found', 409, 'review server script not found: ' + project.server.script)
      }
      if (current.state !== 'stopped') {
        throw controlError('server-start-blocked', 409, 'review server is not in a startable state: ' + current.state)
      }

      const endpoint = serverEndpoint(project.reviewServerUrl)
      const log = logFile(stateDir, project.id)
      await mkdir(path.dirname(log), { recursive: true })
      await appendFile(log, '\n=== start ' + new Date().toISOString() + ' (' + project.id + ') ===\n')
      const env = { ...process.env, PYTHONUNBUFFERED: '1' }
      // The standalone server's fixed-env notify path wakes one hard-coded
      // session; the Host already sets notify:false explicitly when saving.
      delete env.DOC_REVIEW_NOTIFY_URL
      delete env.DOC_REVIEW_SESSION_ID

      const logHandle = await open(log, 'a')
      let child
      try {
        child = spawn(
          project.server.python,
          [
            project.server.script,
            ...project.server.args,
            '--host', endpoint.host,
            '--port', String(endpoint.port),
            '--root', project.repoRoot,
          ],
          {
            cwd: project.repoRoot,
            env,
            detached: true,
            stdio: ['ignore', logHandle.fd, logHandle.fd],
          },
        )
        await new Promise((resolve, reject) => {
          child.once('spawn', resolve)
          child.once('error', reject)
        })
      } catch (error) {
        await logHandle.close().catch(() => {})
        throw controlError('server-spawn-failed', 502, String((error && error.message) || error))
      }
      await logHandle.close().catch(() => {})
      const pid = child.pid
      let exitInfo = null
      child.once('exit', (code, signal) => { exitInfo = { code, signal } })
      child.unref()

      const stateFile = pidFile(stateDir, project.id)
      await mkdir(stateDir, { recursive: true })
      await writeFile(stateFile, JSON.stringify({
        projectId: project.id,
        pid,
        host: endpoint.host,
        port: endpoint.port,
        script: project.server.script,
        root: project.repoRoot,
        startedAt: new Date().toISOString(),
        log,
      }, null, 2) + '\n', { mode: 0o600 })

      const deadline = Date.now() + START_TIMEOUT_MS
      let lastProbe = null
      while (Date.now() < deadline && !exitInfo) {
        lastProbe = await probeServer(project.reviewServerUrl)
        if (lastProbe.state === 'running') {
          return computeStatus(project, { discover: false })
        }
        await sleep(POLL_INTERVAL_MS)
      }

      const tail = await readLogTail(log)
      if (exitInfo || !processAlive(pid)) {
        await rm(stateFile, { force: true })
        const how = exitInfo
          ? 'code ' + exitInfo.code + ', signal ' + exitInfo.signal
          : 'process exited'
        throw controlError(
          'server-exited-during-start',
          502,
          'review server exited during startup (' + how + ')' + (tail ? ': ' + tail : ''),
        )
      }
      // Still alive after the timeout: keep the PID record so the panel can
      // show the unhealthy process and let the user stop it.
      throw controlError(
        'server-start-timeout',
        504,
        'review server did not become ready in ' + (START_TIMEOUT_MS / 1000) + 's'
          + (lastProbe && lastProbe.detail ? ': ' + lastProbe.detail : '')
          + (tail ? '\n' + tail : ''),
      )
    })
  }

  async function stop(projectId) {
    const project = findProject(projectId)
    return withLock(projectId, async () => {
      const current = await computeStatus(project, { discover: true })
      if (current.pid === null) {
        if (current.state === 'stopped') return current
        throw controlError(
          'server-stop-unavailable',
          409,
          'could not identify the review server process listening on port ' + current.port,
        )
      }
      const pid = current.pid
      try {
        process.kill(pid, 'SIGTERM')
      } catch (error) {
        if (!error || error.code !== 'ESRCH') {
          throw controlError('server-stop-failed', 500, 'could not signal process ' + pid + ': ' + String((error && error.message) || error))
        }
      }
      let exited = await waitForExit(pid, STOP_TIMEOUT_MS)
      if (!exited) {
        try { process.kill(pid, 'SIGKILL') } catch { /* already gone */ }
        exited = await waitForExit(pid, KILL_TIMEOUT_MS)
      }
      if (!exited) {
        throw controlError('server-stop-failed', 500, 'process ' + pid + ' did not exit after SIGTERM/SIGKILL')
      }
      await rm(pidFile(stateDir, project.id), { force: true })
      const final = await computeStatus(project, { discover: false })
      if (final.state === 'running') {
        throw controlError('server-stop-failed', 500, 'review server is still answering after process ' + pid + ' exited')
      }
      return final
    })
  }

  return { status, statusAll, start, stop, stateDir }
}
