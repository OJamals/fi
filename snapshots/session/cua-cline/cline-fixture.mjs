/** Exercise Cline subscription aliases through the complete screenshot request. */
import { inflateSync } from 'node:zlib'
import { code, png } from '../cua-screenshot-fixture.mjs'

// Read the first scanline of the probe's unfiltered RGB PNG.
function colors(image) {
  const data = Buffer.from(image.image_url.url.split(',')[1], 'base64')
  const idat = data.indexOf('IDAT')
  const row = inflateSync(data.subarray(idat + 4, idat + 4 + data.readUInt32BE(idat - 4)))
  const width = data.readUInt32BE(16)
  const names = { ff0000: 'red', '00ff00': 'green', '0000ff': 'blue', ffff00: 'yellow', '000000': 'black', ffffff: 'white' }
  return Array.from({ length: 5 }, (_, index) => {
    const offset = 1 + Math.floor((index + 0.5) * width / 5) * 3
    return names[row.toString('hex', offset, offset + 3)]
  }).join(' ')
}

export const name = 'cua-cline-fixture'
export const inject = ['credentials']

/** Keep the account, public catalog and chat endpoint local to the snapshot. */
export async function apply(ctx) {
  await ctx.credentials.modifyRecord('fi-subscriptions/cline', async () => ({ kind: 'grant', payload: {
    provider: 'cline', accessToken: 'snapshot-key', refreshToken: '', expiresAt: '2099-01-01T00:00:00.000Z',
  } }))
  ctx.effect(() => {
    const original = globalThis.fetch
    const model = 'cline-pass/fixture-2027'
    let first = true
    let probes = 0
    const fixtureFetch = async (input, init) => {
      const request = new Request(input, init)
      const url = new URL(request.url)
      if (url.hostname !== 'api.cline.bot') return original(input, init)
      if (url.pathname.endsWith('/cline/models')) {
        if (request.headers.has('authorization')) throw new Error('Public catalog received credentials')
        return Response.json({ data: [] })
      }
      if (request.headers.get('authorization') !== 'Bearer snapshot-key') throw new Error('Missing fixture grant')
      if (url.pathname.endsWith('/recommended-models')) return Response.json({ free: [], clinePass: [{ id: model }] })
      const body = await request.json()
      if (!url.pathname.endsWith('/chat/completions') || body.model !== model) throw new Error('Unexpected Cline request')
      const images = body.messages.flatMap(message => message.content).filter(part => part?.type === 'image_url')
      const probe = body.messages.length === 1 && images.length === 1
      if (probe) {
        if (first || ++probes !== 1 || body.tools?.length || body.messages[0].role !== 'user') throw new Error('Unexpected image probe')
      } else if (!first && (probes !== 1 || images.length !== 1 || images[0].image_url.url !== 'data:image/png;base64,' + png)) {
        return new Response('Expected one inline Chrome PNG', { status: 400 })
      }
      const args = { code, description: 'Check browser access and capture Chrome' }
      const tool = { index: 0, id: 'cua-route', type: 'function', function: { name: 'run_code', arguments: JSON.stringify(args) } }
      const delta = probe ? { content: colors(images[0]) } : first ? { tool_calls: [tool] } : { content: 'Both browsers support screenshots. Chrome was captured.' }
      const events = [
        { id: 'fixture', choices: [{ index: 0, delta, finish_reason: null }] },
        { id: 'fixture', choices: [{ index: 0, delta: {}, finish_reason: first ? 'tool_calls' : 'stop' }],
          usage: { prompt_tokens: 5, completion_tokens: 1 } },
      ]
      first = false
      return new Response(events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join('') + 'data: [DONE]\n\n',
        { headers: { 'content-type': 'text/event-stream' } })
    }
    globalThis.fetch = fixtureFetch
    return () => { if (globalThis.fetch === fixtureFetch) globalThis.fetch = original }
  })
}
