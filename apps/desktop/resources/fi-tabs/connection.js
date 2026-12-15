/* global chrome */
const encoder = new TextEncoder()
async function proof(secret, label) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const bytes = await crypto.subtle.sign('HMAC', key, encoder.encode(label))
  return [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

/** Authenticate both directions before trusting a local process or sending page content. */
export function desktop(receive, closed) {
  let current
  let paired = false
  function connect({ port, key }) {
    if (!Number.isInteger(port) || port < 1 || port > 65535 || !/^[0-9a-f]{64}$/u.test(key)) throw Error()
    current?.close()
    paired = false
    const ws = current = new WebSocket(`ws://127.0.0.1:${port}/fi-chrome-v1`)
    let challenge
    const deadline = setTimeout(() => ws.close(), 9000)
    ws.onclose = () => {
      clearTimeout(deadline)
      if (ws !== current) return
      current = undefined
      const previous = paired
      paired = false
      closed(previous)
    }
    let tail = Promise.resolve()
    ws.onmessage = (event) => {
      tail = tail.then(async () => {
        if (ws !== current || ws.readyState !== WebSocket.OPEN) return
        const data = JSON.parse(event.data)
        if (paired) { receive(data); return }
        if (!challenge && data.type === 'challenge' && /^[a-f0-9]{64}$/u.test(data.challenge)) {
          challenge = data.challenge
          ws.send(await proof(key, `panel:${location.origin}:${challenge}`))
          return
        }
        if (!challenge || data.type !== 'ready' || data.proof !== await proof(key, `desktop:${location.origin}:${challenge}`)) throw Error()
        if (ws !== current) return
        clearTimeout(deadline)
        if (data.first) await chrome.storage.session.set({ desktop: { port, key: await proof(key, `session:${challenge}`) } })
        paired = true
        receive({ type: 'connected' })
      }).catch(() => ws.close())
    }
  }
  return {
    connect,
    get paired() { return paired },
    send(value) {
      if (!paired || current?.readyState !== WebSocket.OPEN) throw Error()
      current.send(JSON.stringify(value))
    },
  }
}
