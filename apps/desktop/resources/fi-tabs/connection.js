/* global chrome */
/** Chrome supplies this Desktop launch's secret through its extension-only native host. */
const encoder = new TextEncoder()
const hex = bytes => [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, '0')).join('')
async function proof(key, label) {
  return hex(await crypto.subtle.sign('HMAC', key, encoder.encode(label)))
}

/** Keep the connection independent of the toolbar popup and discard replies from prior sockets. */
export function desktop(receive, closed) {
  let socket
  let connecting = false
  let connected = false
  let paused = false
  let retry
  let delay = 1500

  function schedule() {
    clearTimeout(retry)
    if (paused) return
    retry = setTimeout(connect, delay)
    delay = Math.min(delay * 2, 30000)
  }
  async function connect() {
    if (paused || socket || connecting) return
    connecting = true
    clearTimeout(retry)
    try {
      const { port, key } = await chrome.runtime.sendNativeMessage('com.fi.connector', { type: 'discover' })
      if (!Number.isInteger(port) || port < 1 || port > 65535 || !/^[a-f0-9]{64}$/u.test(key)) throw Error()
      const credential = await crypto.subtle.importKey('raw', encoder.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
      if (paused) return
      const ws = socket = new WebSocket('ws://127.0.0.1:' + port + '/fi-chrome-v2')
      let token
      let timer = setTimeout(() => ws.close(), 9000)
      const active = () => socket === ws && ws.readyState === WebSocket.OPEN && !paused
      const send = data => { if (active()) ws.send(JSON.stringify(data)) }
      ws.onclose = () => {
        clearTimeout(timer)
        if (ws !== socket) return
        socket = undefined
        if (connected) closed()
        connected = false
        schedule()
      }
      let tail = Promise.resolve()
      ws.onmessage = event => {
        tail = tail.then(async () => {
          if (!active()) return
          const data = JSON.parse(event.data)
          if (!connected) {
            if (!token && data.type === 'challenge' && /^[a-f0-9]{64}$/u.test(data.challenge)) {
              const nonce = hex(crypto.getRandomValues(new Uint8Array(32)))
              token = data.challenge + ':' + nonce
              send({ nonce, proof: await proof(credential, 'chrome:' + token) })
              return
            }
            if (!token || data.type !== 'ready' || data.proof !== await proof(credential, 'desktop:' + token)) throw Error()
            if (!active()) return
            delay = 1500
            connected = true
          } else if (data.type === 'ping') send({ type: 'pong' })
          else { receive(data, send); return }
          clearTimeout(timer)
          timer = setTimeout(() => ws.close(), 45000)
        }).catch(() => ws.close())
      }
    } catch {
      // Desktop may be closed. Retry on a timer while awake and on the next Chrome alarm after suspension.
      schedule()
    } finally {
      connecting = false
    }
  }
  return {
    connect,
    get connected() { return connected && !paused },
    get paused() { return paused },
    pause(value) {
      paused = value
      clearTimeout(retry)
      if (value) socket?.close()
      else void connect()
    },
  }
}
