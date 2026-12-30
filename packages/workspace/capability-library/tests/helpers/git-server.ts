/** Serves local git repositories over HTTP through git's own `http-backend`, so tests fetch as from a public host. */
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'

/** A running server. */
export interface GitServer {
  /** Origin that serves `<root>/<path>` as `<url>/<path>`. */
  readonly url: string
  /** Requests received so far, as `<method> <path>`. */
  readonly requests: string[]
  close(): Promise<void>
}

/**
 * Serve every repository below a folder for reading.
 * @param root - the folder.
 * @returns the server, listening on a free local port.
 */
export async function serveRepositories(root: string): Promise<GitServer> {
  const requests: string[] = []
  const server = createServer((request, response) => {
    const { pathname, search } = new URL(request.url ?? '/', 'http://localhost')
    requests.push(`${request.method ?? ''} ${pathname}`)
    const backend = spawn('git', ['-c', 'uploadpack.allowFilter=true', '-c', 'uploadpack.allowAnySHA1InWant=true', 'http-backend'], {
      stdio: ['pipe', 'pipe', 'ignore'],
      env: {
        PATH: process.env.PATH, GIT_PROJECT_ROOT: root, GIT_HTTP_EXPORT_ALL: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
        REQUEST_METHOD: request.method, PATH_INFO: pathname, QUERY_STRING: search.slice(1),
        CONTENT_TYPE: request.headers['content-type'], HTTP_CONTENT_ENCODING: request.headers['content-encoding'],
        GIT_PROTOCOL: String(request.headers['git-protocol'] ?? ''),
      },
    })
    request.pipe(backend.stdin)
    const chunks: Buffer[] = []
    backend.stdout.on('data', (chunk: Buffer) => { chunks.push(chunk) })
    backend.on('close', () => {
      const output = Buffer.concat(chunks)
      const end = output.indexOf('\r\n\r\n')
      const headers = output.subarray(0, end).toString('utf8').split('\r\n').map(line => line.split(/:\s*/, 2) as [string, string])
      const status = headers.find(([name]) => name.toLowerCase() === 'status')?.[1]
      response.writeHead(status === undefined ? 200 : Number.parseInt(status, 10), Object.fromEntries(headers.filter(([name]) => name.toLowerCase() !== 'status')))
      response.end(output.subarray(end + 4))
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('Expected a TCP address')
  return {
    url: `http://127.0.0.1:${String(address.port)}`, requests,
    close: async () => { server.closeAllConnections(); server.close(); await once(server, 'close') },
  }
}
