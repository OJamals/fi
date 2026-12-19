const encoder = new TextEncoder()
function signingKey(secret) {
  return crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
}
async function proof(key, label) {
  const bytes = await crypto.subtle.sign('HMAC', key, encoder.encode(label))
  return [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

// IndexedDB preserves a non-extractable CryptoKey across Chrome restarts.
function pairing(update) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('fi-pairing', 1)
    open.onupgradeneeded = () => open.result.createObjectStore('desktop')
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const db = open.result
      const tx = db.transaction('desktop', update ? 'readwrite' : 'readonly')
      db.close()
      const store = tx.objectStore('desktop')
      const request = store.get('current')
      if (update) request.onsuccess = () => update(store, request.result)
      tx.oncomplete = () => resolve(request.result)
      tx.onabort = () => reject(tx.error)
    }
  })
}

/** Authenticate both directions before trusting a local process or sending page content. */
export function desktop(receive, closed, changed, storage = pairing) {
  let current
  let saved
  let paired = false
  let retry
  const firstRetry = 500
  let delay = firstRetry
  let version = 0

  async function restore() {
    const revision = ++version
    const record = await storage()
    if (version !== revision || (record && record.id === saved?.id && current)) return
    if (!record) {
      if (saved) reset()
      return
    }
    connect(record)
  }
  function reset() {
    version++
    clearTimeout(retry)
    saved = undefined
    const ws = current
    current = undefined
    ws?.close()
    paired = false
    closed('disconnected')
  }
  async function forget() {
    const id = saved?.id
    reset()
    if (!id) return
    // A late close from an old panel cannot delete a replacement pairing.
    await storage((store, record) => { if (record?.id === id) store.delete('current') })
    changed()
  }
  function connect(record) {
    const { port, key } = record
    const automatic = key instanceof CryptoKey
    let failure = automatic ? 'lost' : 'badCode'
    if (!Number.isInteger(port) || port < 1 || port > 65535 || (!automatic && !/^[0-9a-f]{64}$/u.test(key))) throw Error()
    version++
    clearTimeout(retry)
    saved = automatic ? record : undefined
    const previous = current
    const ws = current = new WebSocket(`ws://127.0.0.1:${port}/fi-chrome-v1`)
    previous?.close()
    paired = false
    const active = () => ws === current && ws.readyState === WebSocket.OPEN
    let challenge
    const credential = automatic ? key : signingKey(key)
    const deadline = setTimeout(() => ws.close(), 9000)
    ws.onclose = event => {
      clearTimeout(deadline)
      if (ws !== current) return
      if (paired && event.code === 4001) {
        void forget().catch(() => closed('pairStorage'))
        return
      }
      current = undefined
      const notify = paired || !automatic || delay === firstRetry
      paired = false
      if (saved) {
        retry = setTimeout(() => connect(saved), delay)
        delay = Math.min(delay * 2, 15000)
      }
      if (notify) closed(event?.code === 4002 ? 'pairStorage' : failure)
    }
    let tail = Promise.resolve()
    ws.onmessage = (event) => {
      tail = tail.then(async () => {
        if (!active()) return
        const data = JSON.parse(event.data)
        if (paired) { receive(data); return }
        if (!challenge && data.type === 'challenge' && /^[a-f0-9]{64}$/u.test(data.challenge)) {
          challenge = data.challenge
          const response = await proof(await credential, `panel:${location.origin}:${challenge}`)
          if (active()) ws.send(response)
          return
        }
        if (!challenge || data.type !== 'ready' || data.proof !== await proof(await credential, `desktop:${location.origin}:${challenge}`)) throw Error()
        if (data.first) {
          const session = await signingKey(await proof(await credential, `session:${challenge}`))
          if (!active()) return
          const record = { port, key: session, id: crypto.randomUUID() }
          failure = 'pairStorage'
          await storage(store => store.put(record, 'current'))
          if (!active()) return
          saved = record
          changed()
        }
        if (!active()) return
        clearTimeout(deadline)
        delay = firstRetry
        failure = 'lost'
        paired = true
        receive({ type: 'connected', models: data.models === true })
      }).catch(() => ws.close())
    }
  }
  return {
    connect, restore, forget,
    get remembered() { return !!saved },
    get paired() { return paired },
    send(value) {
      if (!paired || current?.readyState !== WebSocket.OPEN) throw Error()
      current.send(JSON.stringify(value))
    },
  }
}
