/**
 * Small stdio language server. It answers every definition request with the line given as its first argument. When a
 * directory follows, it records there which arguments and PROJECT variable it was started with.
 */
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

const [line, directory, ...rest] = [Number(process.argv[2] ?? 0), ...process.argv.slice(3)]
if (directory !== undefined) writeFileSync(join(directory, 'launch.json'), JSON.stringify({ rest, project: process.env.PROJECT }))
let buffered = Buffer.alloc(0)

function reply(id, result) {
  const body = JSON.stringify({ jsonrpc: '2.0', id, result })
  process.stdout.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`)
}

function handle({ id, method, params }) {
  if (method === 'initialize') {
    reply(id, { capabilities: { positionEncoding: 'utf-16', textDocumentSync: 1, definitionProvider: true } })
  } else if (method === 'textDocument/definition') {
    reply(id, [{ uri: params.textDocument.uri, range: { start: { line, character: 0 }, end: { line, character: 1 } } }])
  } else if (method === 'shutdown') reply(id, null)
  else if (method === 'exit') process.exit(0)
}

process.stdin.on('data', (chunk) => {
  buffered = Buffer.concat([buffered, chunk])
  for (;;) {
    const end = buffered.indexOf('\r\n\r\n')
    if (end < 0) return
    const length = Number(/Content-Length: (\d+)/i.exec(buffered.toString('ascii', 0, end))[1])
    if (buffered.length < end + 4 + length) return
    const message = JSON.parse(buffered.toString('utf8', end + 4, end + 4 + length))
    buffered = buffered.subarray(end + 4 + length)
    handle(message)
  }
})
