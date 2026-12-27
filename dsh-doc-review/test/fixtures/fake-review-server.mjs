// Minimal standalone review server used by the process-control tests. It
// accepts the same --host/--port/--root flags as tools/doc_review/server.py and
// answers the one endpoint the Host probes for readiness.
import { createServer } from 'node:http'

const argv = process.argv.slice(2)
function flag(name) {
  const index = argv.indexOf(name)
  return index >= 0 && index + 1 < argv.length ? argv[index + 1] : ''
}
const host = flag('--host') || '127.0.0.1'
const port = Number(flag('--port') || 0)
const root = flag('--root')

const server = createServer((request, response) => {
  if (request.method === 'GET' && request.url === '/api/reviews') {
    const body = JSON.stringify({ ok: true, docs: [], root: root || null })
    response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
    response.end(body)
    return
  }
  response.writeHead(404, { 'content-type': 'application/json' })
  response.end(JSON.stringify({ ok: false, error: 'not-found' }))
})
server.listen(port, host, () => {
  console.log('fake review server listening on http://' + host + ':' + port)
})
