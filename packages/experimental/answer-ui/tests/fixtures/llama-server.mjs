#!/usr/bin/env node
// Stand-in for llama.cpp's server: the flags, environment, health check, and streaming endpoint this package uses.
import { appendFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'

const args = process.argv.slice(2)
const cache = process.env.LLAMA_CACHE
appendFileSync(join(cache, 'starts.log'), `${JSON.stringify(args)}\n`)
if (args.includes('owner/broken:Q4')) {
  console.error('error: unsupported model architecture')
  process.exit(1)
}
const ready = args.includes('owner/slow:Q4') ? Number.POSITIVE_INFINITY : Date.now() + 200
createServer(async (request, response) => {
  if (request.url === '/health') {
    response.writeHead(Date.now() < ready ? 503 : 200).end()
    return
  }
  if (request.headers.authorization !== `Bearer ${process.env.LLAMA_API_KEY}`) {
    response.writeHead(401).end()
    return
  }
  let body = ''
  for await (const chunk of request) body += chunk
  appendFileSync(join(cache, 'requests.log'), `${body}\n`)
  response.writeHead(200, { 'content-type': 'text/event-stream' })
  for (const content of ['```jsx\n<Stat label="Total"', ' value={3} />\n```']) {
    response.write(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`)
  }
  response.end('data: [DONE]\n\n')
}).listen(Number(args[args.indexOf('--port') + 1]), '127.0.0.1')
