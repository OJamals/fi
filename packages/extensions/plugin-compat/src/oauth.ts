/** Interactive MCP OAuth with a one-use, state-checked loopback callback and SDK-managed PKCE. */
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { once } from 'node:events'
import {
  auth, type OAuthClientProvider, type OAuthDiscoveryState, type StoredOAuthClientInformation,
} from '@modelcontextprotocol/client'

/** One pending authorization. Only the public sign-in URL leaves the host. */
export interface Login {
  url: string
  token: Promise<string>
}

/**
 * Obtain a URL and wait for the matching browser callback. Server changes cancel the attempt.
 * @param serverUrl - reviewed MCP endpoint.
 * @param clientId - pre-registered public client id, otherwise use dynamic registration.
 * @param signal - registry revision, timeout and service lifetime.
 * @param resourceMetadataUrl - resource metadata advertised by the endpoint.
 * @returns the browser link and the eventual access token.
 */
export async function signIn(
  serverUrl: string, clientId: string | undefined, signal: AbortSignal, resourceMetadataUrl?: URL,
): Promise<Login> {
  const endpoint = new URL(serverUrl)
  const safe = (url: URL): boolean => !url.username && !url.password && (url.protocol === 'https:'
    || (url.protocol === 'http:' && url.hostname === '127.0.0.1' && endpoint.hostname === '127.0.0.1'))
  if (!safe(endpoint)) throw new Error('MCP sign-in requires HTTPS or a loopback server.')
  const state = randomBytes(32).toString('hex')
  const reply = Promise.withResolvers<URL>()
  const server = createServer((req, res) => {
    const url = URL.parse(req.url ?? '/', 'http://127.0.0.1')
    if (req.method !== 'GET' || url?.pathname !== '/callback' || url.searchParams.get('state') !== state) {
      res.writeHead(400).end()
      return
    }
    res.writeHead(200, { 'content-type': 'text/plain', 'cache-control': 'no-store' }).end('Return to fi to finish signing in.')
    reply.resolve(url)
  })
  const cancel = (): void => { reply.resolve(new URL('http://127.0.0.1/')) }
  const close = async (): Promise<void> => {
    signal.removeEventListener('abort', cancel)
    if (server.listening) await new Promise<void>((resolve) => { server.close(() => { resolve() }); server.closeAllConnections() })
  }
  try {
    signal.throwIfAborted()
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    signal.throwIfAborted()
    signal.addEventListener('abort', cancel, { once: true })
    const addr = server.address()
    if (!addr || typeof addr === 'string') throw new Error('No callback address')
    const redirectUrl = `http://127.0.0.1:${addr.port}/callback`
    let client: StoredOAuthClientInformation | undefined
    let discovery: OAuthDiscoveryState | undefined
    let verifier = ''
    let link = ''
    let token = ''
    const provider: OAuthClientProvider = {
      redirectUrl, state: () => state,
      clientMetadata: { client_name: 'fi', redirect_uris: [redirectUrl], token_endpoint_auth_method: 'none' },
      clientInformation: context => client ?? (clientId ? { client_id: clientId, ...context } : undefined),
      saveClientInformation(value) { client = value },
      discoveryState: () => discovery,
      saveDiscoveryState(value) { discovery = value },
      tokens: () => undefined,
      saveTokens(value) { token = value.access_token },
      redirectToAuthorization(url) { if (safe(url)) link = url.href },
      saveCodeVerifier(value) { verifier = value },
      codeVerifier: () => verifier,
    }
    const options = {
      serverUrl, ...resourceMetadataUrl && { resourceMetadataUrl },
      fetchFn: async (input: string | URL, init?: RequestInit) => {
        if (!safe(new URL(input))) throw new Error('Invalid sign-in endpoint')
        return fetch(input, { ...init, signal, redirect: 'error' })
      },
    }
    await auth(provider, options)
    if (!link || !verifier) throw new Error('Missing sign-in link')
    const completion = reply.promise.then(async (url) => {
      try {
        const code = url.searchParams.get('code')
        const iss = url.searchParams.get('iss')
        if (!code || signal.aborted) throw new Error('No authorization code')
        await auth(provider, { ...options, authorizationCode: code, ...iss && { iss } })
        if (!token || /[\r\n]/.test(token)) throw new Error('Missing token')
        return token
      } finally {
        await close()
      }
    })
    // The user may close the panel without asking for the result.
    void completion.catch(() => {})
    return { url: link, token: completion }
  } catch (_error) {
    await close()
    throw new Error('Could not start OAuth. Check the server and the public client ID.')
  }
}
